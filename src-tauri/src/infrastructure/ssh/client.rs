use super::{handler::Handler, session::Session};
use crate::domain::ssh::*;
use russh::{
    client,
    keys::{load_secret_key, PrivateKeyWithHashAlg},
};
use std::sync::Arc;
use tokio::net::TcpStream;
use tokio::io::{duplex, split, AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

async fn proxy_command_stream(command: &str, options: &SshConnectionOptions, cancel: CancellationToken) -> Result<tokio::io::DuplexStream> {
    let command = command.replace("%h", &options.host).replace("%p", &options.port.to_string()).replace("%r", &options.username).replace("%n", &options.host).replace("%%", "%");
    let mut child = if cfg!(windows) {
        let mut command_builder = Command::new("cmd.exe");
        command_builder.args(["/D", "/S", "/C", &command]);
        command_builder
    } else {
        let mut command_builder = Command::new("sh");
        command_builder.args(["-c", &command]);
        command_builder
    }.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().map_err(|_| SshError::ProxyCommandError)?;
    let mut stdin = child.stdin.take().ok_or(SshError::ProxyCommandError)?;
    let mut stdout = child.stdout.take().ok_or(SshError::ProxyCommandError)?;
    let (app_stream, proxy_stream) = duplex(64 * 1024);
    let (mut proxy_read, mut proxy_write) = split(proxy_stream);
    tokio::spawn(async move { let _ = tokio::io::copy(&mut stdout, &mut proxy_write).await; let _ = proxy_write.shutdown().await; });
    tokio::spawn(async move { let _ = tokio::io::copy(&mut proxy_read, &mut stdin).await; let _ = stdin.shutdown().await; });
    tokio::spawn(async move { tokio::select! { _ = cancel.cancelled() => { let _ = child.kill().await; }, _ = child.wait() => {} } });
    Ok(app_stream)
}

async fn tcp_stream_adapter(stream: TcpStream, cancel: CancellationToken) -> tokio::io::DuplexStream {
    let (app_stream, proxy_stream) = duplex(64 * 1024);
    let (mut tcp_read, mut tcp_write) = stream.into_split();
    let (mut proxy_read, mut proxy_write) = split(proxy_stream);
    tokio::spawn(async move { let _ = tokio::io::copy(&mut tcp_read, &mut proxy_write).await; let _ = proxy_write.shutdown().await; });
    tokio::spawn(async move { let _ = tokio::io::copy(&mut proxy_read, &mut tcp_write).await; let _ = tcp_write.shutdown().await; });
    tokio::spawn(async move { cancel.cancelled().await; });
    app_stream
}

async fn channel_stream_adapter<S>(stream: S) -> tokio::io::DuplexStream
where S: AsyncRead + AsyncWrite + Unpin + Send + 'static {
    let (app_stream, proxy_stream) = duplex(64 * 1024);
    let (mut stream_read, mut stream_write) = split(stream);
    let (mut proxy_read, mut proxy_write) = split(proxy_stream);
    tokio::spawn(async move { let _ = tokio::io::copy(&mut stream_read, &mut proxy_write).await; let _ = proxy_write.shutdown().await; });
    tokio::spawn(async move { let _ = tokio::io::copy(&mut proxy_read, &mut stream_write).await; let _ = stream_write.shutdown().await; });
    app_stream
}

pub async fn connect(
    mut options: SshConnectionOptions,
    secrets: SshSecrets,
    session: Arc<Session>,
    hosts: Arc<dyn HostKeyRepository>,
    events: Arc<dyn SshEvents>,
) -> Result<Option<client::Handle<Handler>>> {
    let timeout = options.connect_timeout;
    let transport_cancel = session.cancel.child_token();
    let transport_guard = transport_cancel.clone().drop_guard();
    let work = async {
        let proxy_jump = options.proxy_jump.take();
        let stream = match options.ssh_options.proxy_mode {
            ProxyMode::Direct => tcp_stream_adapter(TcpStream::connect((options.host.as_str(), options.port)).await.map_err(|_| SshError::NetworkError)?, transport_cancel.clone()).await,
            ProxyMode::Command => {
                let command = options.ssh_options.proxy_command.as_deref().filter(|value| !value.trim().is_empty()).ok_or(SshError::ProxyCommandError)?;
                proxy_command_stream(command, &options, transport_cancel.clone()).await?
            }
            ProxyMode::Jump => {
                let jump = proxy_jump.ok_or(SshError::ProxyJumpInvalid)?;
                let jump_session = Arc::new(Session::new("proxy-jump", "proxy-jump", session.cancel.child_token()));
                let jump_handle = Box::pin(connect(jump.options, jump.secrets, jump_session.clone(), hosts.clone(), events.clone())).await?.ok_or_else(|| {
                    jump_session.inner.try_lock().ok().and_then(|inner| inner.info.error.clone()).unwrap_or(SshError::ProxyJumpInvalid)
                })?;
                channel_stream_adapter(jump_handle.channel_open_direct_tcpip(options.host.clone(), u32::from(options.port), "127.0.0.1", 0).await.map_err(|_| SshError::ProxyJumpInvalid)?.into_stream()).await
            }
        };
        let config = Arc::new(client::Config {
            keepalive_interval: Some(std::time::Duration::from_secs(15)),
            keepalive_max: 3,
            ..Default::default()
        });
        let handler = Handler {
            host: options.host.clone(),
            port: options.port,
            session: session.clone(),
            hosts,
        };
        let stream = super::transport::Transport::new(stream, transport_cancel);
        let mut handle = match client::connect_stream(config, stream, handler).await {
            Ok(h) => h,
            Err(_) => {
                let inner = session.inner.lock().await;
                if let Some(error) = &inner.info.error {
                    return Err(error.clone());
                }
                if inner.info.host_key.is_some() {
                    return Ok(None);
                }
                return Err(SshError::NetworkError);
            }
        };
        session
            .publish(SshConnectionStatus::Authenticating, events.as_ref())
            .await;
        let authenticated = match options.auth_type {
            AuthType::Password => handle
                .authenticate_password(
                    &options.username,
                    secrets
                        .password
                        .as_deref()
                        .ok_or(SshError::CredentialMissing)?
                        .as_str(),
                )
                .await
                .map_err(|_| SshError::AuthenticationFailed)?
                .success(),
            AuthType::PrivateKey => {
                let path = options
                    .private_key_path
                    .ok_or(SshError::InvalidPrivateKey)?;
                let passphrase = secrets.passphrase;
                let key = tokio::task::spawn_blocking(move || {
                    load_secret_key(path, passphrase.as_deref().map(|s| s.as_str()))
                })
                .await
                .map_err(|_| SshError::InternalError)?
                .map_err(|_| SshError::InvalidPrivateKey)?;
                let hash = handle
                    .best_supported_rsa_hash()
                    .await
                    .map_err(|_| SshError::AuthenticationFailed)?
                    .flatten();
                handle
                    .authenticate_publickey(
                        &options.username,
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await
                    .map_err(|_| SshError::AuthenticationFailed)?
                    .success()
            }
        };
        if !authenticated {
            let _ = handle
                .disconnect(
                    russh::Disconnect::ByApplication,
                    "Authentication failed",
                    "",
                )
                .await;
            return Err(SshError::AuthenticationFailed);
        }
        Ok(Some(handle))
    };
    let result = tokio::select! {
        biased;
        _ = session.cancel.cancelled() => Err(SshError::SessionClosed),
        result = tokio::time::timeout(timeout, work) => result.map_err(|_| SshError::ConnectionTimeout)?,
    };
    if matches!(result, Ok(Some(_))) {
        transport_guard.disarm();
    }
    result
}
