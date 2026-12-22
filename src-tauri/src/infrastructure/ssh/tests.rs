//! Protocol-independent security/lifecycle checks. These are not Linux SSH integration tests.
use super::{host_key, session_manager::SessionManager};
use crate::domain::ssh::*;
use async_trait::async_trait;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

mod monitor_protocol_tests;
mod protocol_tests;
mod terminal_protocol_tests;

#[derive(Default)]
struct Hosts(Mutex<Option<HostKey>>);
#[async_trait]
impl HostKeyRepository for Hosts {
    async fn forget(&self, key: &HostKey) -> Result<()> {
        let mut saved = self.0.lock().unwrap();
        if saved.as_ref() == Some(key) {
            *saved = None;
        }
        Ok(())
    }
    async fn get_host_key(&self, _: &str, _: u16) -> Result<Option<HostKey>> {
        Ok(self.0.lock().unwrap().clone())
    }
    async fn trust(&self, key: &HostKey) -> Result<()> {
        let mut saved = self.0.lock().unwrap();
        if let Some(existing) = &*saved {
            if existing != key {
                return Err(SshError::HostKeyMismatch);
            }
        }
        *saved = Some(key.clone());
        Ok(())
    }
}
#[derive(Default)]
struct Events(Mutex<Vec<(String, SshSession)>>);
impl SshEvents for Events {
    fn emit(&self, event: &str, session: &SshSession) {
        self.0.lock().unwrap().push((event.into(), session.clone()));
    }
}
fn manager() -> Arc<SessionManager> {
    Arc::new(SessionManager::new(
        Arc::new(Hosts::default()),
        Arc::new(Events::default()),
    ))
}
fn secrets() -> SshSecrets {
    SshSecrets {
        password: Some(zeroize::Zeroizing::new("test-only".into())),
        passphrase: None,
    }
}
fn options(port: u16) -> SshConnectionOptions {
    SshConnectionOptions {
        host: "127.0.0.1".into(),
        port,
        username: "test".into(),
        auth_type: AuthType::Password,
        credential_ref: Some("test-ref".into()),
        private_key_path: None,
        passphrase_ref: None,
        connect_timeout: Duration::from_millis(100),
        ssh_options: SshAdvancedOptions::default(),
        proxy_jump: None,
    }
}

#[test]
fn unknown_and_changed_host_keys_fail_closed() {
    let key = HostKey {
        host: "example.com".into(),
        port: 22,
        algorithm: "ssh-ed25519".into(),
        fingerprint: "SHA256:test".into(),
        public_key: "key-a".into(),
    };
    assert!(!host_key::verify(None, &key).unwrap());
    assert!(host_key::verify(Some(&key), &key).unwrap());
    for field in 0..4 {
        let mut changed = key.clone();
        match field {
            0 => changed.fingerprint = "SHA256:changed".into(),
            1 => changed.algorithm = "ssh-rsa".into(),
            2 => changed.public_key = "key-b".into(),
            _ => changed.port = 2222,
        }
        assert!(matches!(
            host_key::verify(Some(&key), &changed),
            Err(SshError::HostKeyMismatch)
        ));
    }
}

#[tokio::test]
async fn sessions_are_independent_and_shutdown_cancels_every_entry() {
    let manager = manager();
    manager.reserve("first", "same-server").await.unwrap();
    manager.reserve("second", "same-server").await.unwrap();
    manager.reserve("third", "other-server").await.unwrap();
    assert!(manager.reserve("first", "other-server").await.is_err());
    manager.disconnect("first").await.unwrap();
    assert_eq!(
        manager.get("first").await.unwrap().status,
        SshConnectionStatus::Disconnected
    );
    assert_eq!(
        manager.get("second").await.unwrap().status,
        SshConnectionStatus::Connecting
    );
    manager.shutdown().await;
    assert!(manager
        .list()
        .await
        .iter()
        .all(|s| s.status == SshConnectionStatus::Disconnected));
    assert!(matches!(
        manager.reserve("late", "server").await,
        Err(SshError::SessionClosed)
    ));
}

#[tokio::test]
async fn handshake_timeout_drops_tcp_stream() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let manager = manager();
    manager.reserve("timeout", "test-server").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = {
        let manager = manager.clone();
        tokio::spawn(async move { manager.establish("timeout", options(port), secrets()).await })
    };
    let (mut peer, _) = listener.accept().await.unwrap();
    peer.write_all(b"SSH-2.0-stalled-test\r\n").await.unwrap();
    assert!(matches!(
        task.await.unwrap(),
        Err(SshError::ConnectionTimeout)
    ));
    // The peer sends no SSH banner; the real client must time out and close the socket.
    let mut bytes = Vec::new();
    tokio::time::timeout(Duration::from_secs(2), peer.read_to_end(&mut bytes))
        .await
        .unwrap()
        .unwrap();
    manager.shutdown().await;
}

#[tokio::test]
async fn shutdown_cancels_in_progress_handshake() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let manager = manager();
    manager.reserve("pending", "server").await.unwrap();
    let mut config = options(listener.local_addr().unwrap().port());
    config.connect_timeout = Duration::from_secs(30);
    let task = {
        let manager = manager.clone();
        tokio::spawn(async move { manager.establish("pending", config, secrets()).await })
    };
    let (mut peer, _) = listener.accept().await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), manager.shutdown())
        .await
        .unwrap();
    assert!(matches!(task.await.unwrap(), Err(SshError::SessionClosed)));
    let mut bytes = Vec::new();
    tokio::time::timeout(Duration::from_secs(2), peer.read_to_end(&mut bytes))
        .await
        .unwrap()
        .unwrap();
}
