use super::{handler::Handler, session::Session};
use crate::domain::ssh::*;
use russh::{
    client,
    keys::{load_secret_key, PrivateKeyWithHashAlg},
};
use std::sync::Arc;
use tokio::net::TcpStream;

pub async fn connect(
    options: SshConnectionOptions,
    secrets: SshSecrets,
    session: Arc<Session>,
    hosts: Arc<dyn HostKeyRepository>,
    events: Arc<dyn SshEvents>,
) -> Result<Option<client::Handle<Handler>>> {
    let timeout = options.connect_timeout;
    let transport_cancel = session.cancel.child_token();
    let transport_guard = transport_cancel.clone().drop_guard();
    let work = async {
        let stream = TcpStream::connect((options.host.as_str(), options.port))
            .await
            .map_err(|_| SshError::NetworkError)?;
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
