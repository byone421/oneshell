//! Loopback russh fixture: real SSH wire protocol, not a Linux/OpenSSH interoperability test.
use super::*;
use russh::{
    keys::{ssh_key::LineEnding, Algorithm, PrivateKey, PublicKey},
    server::{Auth, VerifiedPublicKey},
};
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct TestHandler {
    accepted_key: PublicKey,
    attempts: Arc<AtomicUsize>,
    terminal_mode: Arc<AtomicUsize>,
    closed: Arc<AtomicUsize>,
}
impl russh::server::Handler for TestHandler {
    type Error = russh::Error;
    async fn channel_open_session(
        &mut self,
        _: russh::Channel<russh::server::Msg>,
        reply: russh::server::ChannelOpenHandle,
        _: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        if self.terminal_mode.load(Ordering::SeqCst) == 3 {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        reply.accept().await;
        Ok(())
    }
    async fn pty_request(
        &mut self,
        channel: russh::ChannelId,
        term: &str,
        _: u32,
        _: u32,
        _: u32,
        _: u32,
        _: &[(russh::Pty, u32)],
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        assert_eq!(term, "xterm-256color");
        if self.terminal_mode.load(Ordering::SeqCst) == 1 {
            session.channel_failure(channel)?;
        } else {
            session.channel_success(channel)?;
        }
        Ok(())
    }
    async fn shell_request(
        &mut self,
        channel: russh::ChannelId,
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        if self.terminal_mode.load(Ordering::SeqCst) == 2 {
            session.channel_failure(channel)?;
        } else {
            session.channel_success(channel)?;
        }
        Ok(())
    }
    async fn data(
        &mut self,
        channel: russh::ChannelId,
        data: &[u8],
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        if data == b"exit" {
            session.eof(channel)?;
            session.exit_status_request(channel, 7)?;
            session.close(channel)?;
        } else {
            session.data(channel, data.to_vec())?;
        }
        Ok(())
    }
    async fn window_change_request(
        &mut self,
        channel: russh::ChannelId,
        cols: u32,
        rows: u32,
        _: u32,
        _: u32,
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        session.data(channel, format!("size:{cols}:{rows}"))?;
        Ok(())
    }
    async fn channel_close(
        &mut self,
        _: russh::ChannelId,
        _: &mut russh::server::Session,
    ) -> std::result::Result<(), Self::Error> {
        self.closed.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> std::result::Result<Auth, Self::Error> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "test" && password == "test-only" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
    async fn auth_publickey(
        &mut self,
        user: &str,
        key: VerifiedPublicKey<'_>,
    ) -> std::result::Result<Auth, Self::Error> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "test" && key.public_key == &self.accepted_key {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
}
pub(super) struct TestServer {
    port: u16,
    key: Arc<Mutex<PrivateKey>>,
    attempts: Arc<AtomicUsize>,
    pub(super) terminal_mode: Arc<AtomicUsize>,
    pub(super) closed: Arc<AtomicUsize>,
    cancel: CancellationToken,
    task: tokio::task::JoinHandle<()>,
}
pub(super) fn new_key() -> PrivateKey {
    PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()
}
impl TestServer {
    pub(super) async fn start(accepted_key: PublicKey) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = Arc::new(Mutex::new(new_key()));
        let attempts = Arc::new(AtomicUsize::new(0));
        let terminal_mode = Arc::new(AtomicUsize::new(0));
        let closed = Arc::new(AtomicUsize::new(0));
        let cancel = CancellationToken::new();
        let task = {
            let key = key.clone();
            let attempts = attempts.clone();
            let terminal_mode = terminal_mode.clone();
            let closed = closed.clone();
            let cancel = cancel.clone();
            tokio::spawn(async move {
                let mut tasks = tokio::task::JoinSet::new();
                loop {
                    tokio::select! {
                        _ = cancel.cancelled() => break,
                        accepted = listener.accept() => {
                            let (stream, _) = accepted.unwrap();
                            let config = Arc::new(russh::server::Config { keys: vec![key.lock().unwrap().clone()],
                                auth_rejection_time: Duration::ZERO, auth_rejection_time_initial: Some(Duration::ZERO), ..Default::default() });
                            let handler = TestHandler { accepted_key: accepted_key.clone(), attempts: attempts.clone(), terminal_mode: terminal_mode.clone(), closed: closed.clone() };
                            let cancel = cancel.clone();
                            tasks.spawn(async move {
                                let running = tokio::select! { _ = cancel.cancelled() => return, result = russh::server::run_stream(config, stream, handler) => result };
                                if let Ok(mut running) = running {
                                    let handle = running.handle();
                                    tokio::select! {
                                        _ = &mut running => (),
                                        _ = cancel.cancelled() => { let _ = handle.disconnect(russh::Disconnect::ByApplication, "Test ended".into(), "".into()).await; }
                                    }
                                }
                            });
                        },
                        _ = tasks.join_next(), if !tasks.is_empty() => (),
                    }
                }
                while tasks.join_next().await.is_some() {}
            })
        };
        Self {
            port,
            key,
            attempts,
            terminal_mode,
            closed,
            cancel,
            task,
        }
    }
    pub(super) async fn stop(self) {
        self.cancel.cancel();
        tokio::time::timeout(Duration::from_secs(3), self.task)
            .await
            .unwrap()
            .unwrap();
    }
    pub(super) fn host_key(&self) -> HostKey {
        host_key::from_public_key(
            "127.0.0.1",
            self.port,
            self.key.lock().unwrap().public_key(),
        )
        .unwrap()
    }
    pub(super) fn options(&self) -> SshConnectionOptions {
        let mut config = options(self.port);
        config.connect_timeout = Duration::from_secs(10);
        config
    }
}

#[tokio::test]
async fn passwords_explicit_host_trust_key_changes_and_independent_connections() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    let hosts = Arc::new(Hosts::default());
    let manager = SessionManager::new(hosts.clone(), Arc::new(Events::default()));
    manager.reserve("unknown", "server").await.unwrap();
    let pending = manager
        .establish("unknown", fixture.options(), secrets())
        .await
        .unwrap();
    assert_eq!(pending.status, SshConnectionStatus::VerifyingHost);
    assert_eq!(fixture.attempts.load(Ordering::SeqCst), 0);
    let key = manager.take_pending_host("unknown").await.unwrap();
    hosts.trust(&key).await.unwrap();
    assert_eq!(
        manager
            .establish("unknown", fixture.options(), secrets())
            .await
            .unwrap()
            .status,
        SshConnectionStatus::Connected
    );
    manager.reserve("second", "server").await.unwrap();
    assert_eq!(
        manager
            .establish("second", fixture.options(), secrets())
            .await
            .unwrap()
            .status,
        SshConnectionStatus::Connected
    );
    manager.disconnect("unknown").await.unwrap();
    assert_eq!(
        manager.get("second").await.unwrap().status,
        SshConnectionStatus::Connected
    );
    manager.reserve("wrong", "server").await.unwrap();
    let mut wrong = secrets();
    wrong.password = Some(zeroize::Zeroizing::new("wrong-password".into()));
    assert!(matches!(
        manager.establish("wrong", fixture.options(), wrong).await,
        Err(SshError::AuthenticationFailed)
    ));
    let attempts_before = fixture.attempts.load(Ordering::SeqCst);
    *fixture.key.lock().unwrap() = new_key();
    manager.reserve("changed", "server").await.unwrap();
    assert!(matches!(
        manager
            .establish("changed", fixture.options(), secrets())
            .await,
        Err(SshError::HostKeyMismatch)
    ));
    assert_eq!(fixture.attempts.load(Ordering::SeqCst), attempts_before);
    manager.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn encrypted_private_key_wrong_key_and_wrong_passphrase() {
    let key = new_key();
    let fixture = TestServer::start(key.public_key().clone()).await;
    let hosts = Arc::new(Hosts::default());
    hosts.trust(&fixture.host_key()).await.unwrap();
    let manager = SessionManager::new(hosts, Arc::new(Events::default()));
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("encrypted_key");
    key.encrypt(&mut rand::rng(), "test-passphrase")
        .unwrap()
        .write_openssh_file(&path, LineEnding::LF)
        .unwrap();
    let mut config = fixture.options();
    config.auth_type = AuthType::PrivateKey;
    config.private_key_path = Some(path.to_string_lossy().into());
    let key_secrets = |pass: &str| SshSecrets {
        password: None,
        passphrase: Some(zeroize::Zeroizing::new(pass.into())),
    };
    manager.reserve("correct-key", "server").await.unwrap();
    assert_eq!(
        manager
            .establish(
                "correct-key",
                config.clone(),
                key_secrets("test-passphrase")
            )
            .await
            .unwrap()
            .status,
        SshConnectionStatus::Connected
    );
    manager.reserve("wrong-passphrase", "server").await.unwrap();
    assert!(matches!(
        manager
            .establish(
                "wrong-passphrase",
                config.clone(),
                key_secrets("wrong-passphrase")
            )
            .await,
        Err(SshError::InvalidPrivateKey)
    ));
    new_key().write_openssh_file(&path, LineEnding::LF).unwrap();
    manager.reserve("wrong-key", "server").await.unwrap();
    assert!(matches!(
        manager
            .establish(
                "wrong-key",
                config,
                SshSecrets {
                    password: None,
                    passphrase: None
                }
            )
            .await,
        Err(SshError::AuthenticationFailed)
    ));
    manager.shutdown().await;
    fixture.stop().await;
}
