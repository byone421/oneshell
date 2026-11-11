use crate::domain::connection_history::{ConnectionHistory, ConnectionRecord};
use crate::domain::ssh::*;
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use zeroize::Zeroizing;

pub struct SshApplication {
    pub servers: Arc<dyn ServerRepository>,
    pub credentials: Arc<dyn CredentialStore>,
    pub hosts: Arc<dyn HostKeyRepository>,
    pub sessions: Arc<dyn SshSessions>,
    history: Arc<dyn ConnectionHistory>,
    configuration: tokio::sync::Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveServer {
    pub server: Server,
    pub password: Option<String>,
    pub passphrase: Option<String>,
    #[serde(default)]
    pub delete_password: bool,
    #[serde(default)]
    pub delete_passphrase: bool,
}

impl SshApplication {
    pub fn new(
        servers: Arc<dyn ServerRepository>,
        credentials: Arc<dyn CredentialStore>,
        hosts: Arc<dyn HostKeyRepository>,
        sessions: Arc<dyn SshSessions>,
        history: Arc<dyn ConnectionHistory>,
    ) -> Self {
        Self {
            servers,
            credentials,
            hosts,
            sessions,
            history,
            configuration: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    pub async fn save_server(&self, input: SaveServer) -> Result<Server> {
        let _configuration = self.server_lock(&input.server.id).await;
        self.retry_credential_cleanup(Some(&input.server.id))
            .await?;
        let mut server = input.server;
        server.validate()?;
        uuid::Uuid::parse_str(&server.id)
            .map_err(|_| SshError::InvalidInput("服务器 ID 无效".into()))?;
        let existing = match self.servers.get(&server.id).await {
            Ok(s) => Some(s),
            Err(SshError::ServerNotFound) => None,
            Err(e) => return Err(e),
        };
        // Never accept arbitrary keyring references from IPC.
        server.credential_ref = existing.as_ref().and_then(|s| s.credential_ref.clone());
        server.passphrase_ref = existing.as_ref().and_then(|s| s.passphrase_ref.clone());
        if let Some(s) = &existing {
            server.created_at = s.created_at.clone();
        }
        server.pending_credential_deletions = existing
            .as_ref()
            .map(|s| s.pending_credential_deletions.clone())
            .unwrap_or_default();
        let mut created: Vec<String> = Vec::new();
        for (value, delete, target) in [
            (
                input.password,
                input.delete_password,
                &mut server.credential_ref,
            ),
            (
                input.passphrase,
                input.delete_passphrase,
                &mut server.passphrase_ref,
            ),
        ] {
            if delete {
                if let Some(old) = target.take() {
                    server.pending_credential_deletions.push(old);
                }
            } else if let Some(secret) = value {
                let reference = format!("server:{}:{}", server.id, uuid::Uuid::new_v4());
                if let Err(error) = self.servers.queue_credential_cleanup(&reference).await {
                    self.rollback_credentials(created).await;
                    return Err(error);
                }
                if let Err(error) = self
                    .credentials
                    .write(&reference, Zeroizing::new(secret))
                    .await
                {
                    created.push(reference);
                    self.rollback_credentials(created).await;
                    return Err(error);
                }
                created.push(reference.clone());
                if let Some(old) = target.take() {
                    server.pending_credential_deletions.push(old);
                }
                *target = Some(reference);
            }
        }
        if let Err(error) = self.servers.save(&server).await {
            self.rollback_credentials(created).await;
            return Err(error);
        }
        for reference in &server.pending_credential_deletions {
            self.credentials
                .delete(reference)
                .await
                .map_err(|_| SshError::CredentialCleanupPending)?;
            self.servers.finish_credential_cleanup(reference).await?;
        }
        if !server.pending_credential_deletions.is_empty() {
            server.pending_credential_deletions.clear();
            self.servers.save(&server).await?;
        }
        Ok(server)
    }

    pub async fn delete_server(&self, id: &str) -> Result<()> {
        let _configuration = self.server_lock(id).await;
        self.retry_credential_cleanup(Some(id)).await?;
        let server = self.servers.get(id).await?;
        for session in self
            .sessions
            .list()
            .await
            .into_iter()
            .filter(|s| s.server_id == id)
        {
            self.sessions.disconnect(&session.session_id).await?;
        }
        for reference in [server.credential_ref, server.passphrase_ref]
            .into_iter()
            .flatten()
            .chain(server.pending_credential_deletions)
        {
            self.credentials.delete(&reference).await?;
        }
        self.servers.delete(id).await
    }

    async fn establish(&self, id: &str, server_id: &str) -> Result<SshSession> {
        let prepare = async {
            let _configuration = self.server_lock(server_id).await;
            let server = self.servers.get(server_id).await?;
            let options = SshConnectionOptions::from(server.clone());
            let password = if options.auth_type == AuthType::Password {
                Some(
                    self.credentials
                        .read(
                            options
                                .credential_ref
                                .as_deref()
                                .ok_or(SshError::CredentialMissing)?,
                        )
                        .await?,
                )
            } else {
                None
            };
            let passphrase = if options.auth_type == AuthType::PrivateKey {
                match &options.passphrase_ref {
                    Some(r) => Some(self.credentials.read(r).await?),
                    None => None,
                }
            } else {
                None
            };
            Ok::<_, SshError>((
                options,
                SshSecrets {
                    password,
                    passphrase,
                },
                server,
            ))
        };
        let mut connected_server = None;
        let result = match tokio::time::timeout(Duration::from_secs(10), prepare).await {
            Ok(Ok((options, secrets, server))) => {
                connected_server = Some(server);
                self.sessions.establish(id, options, secrets).await
            }
            Ok(Err(e)) => Err(e),
            Err(_) => Err(SshError::CredentialUnavailable),
        };
        if let Err(e) = &result {
            self.sessions.fail(id, e.clone()).await;
        }
        if let (Ok(session), Some(server)) = (&result, connected_server) {
            if let Some(connected_at) = session.connected_at {
                let record = ConnectionRecord {
                    id: session.session_id.clone(),
                    server_id: server.id,
                    server_name: server.name,
                    host: server.host,
                    port: server.port,
                    username: server.username,
                    connected_at,
                };
                if let Err(error) = self.history.record(&record).await {
                    tracing::error!(%error, "Failed to save connection history");
                }
            }
        }
        result
    }

    pub async fn list_connection_history(&self) -> Result<Vec<ConnectionRecord>> {
        self.history.list().await
    }

    pub async fn clear_connection_history(&self) -> Result<()> {
        self.history.clear().await
    }

    pub async fn forget_host_key(&self, key: &HostKey) -> Result<()> {
        self.hosts.forget(key).await
    }

    pub async fn server_host_key(&self, server_id: &str) -> Result<Option<HostKey>> {
        let server = self.servers.get(server_id).await?;
        self.hosts.get_host_key(&server.host, server.port).await
    }

    async fn server_lock(&self, id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let mut locks = self.configuration.lock().await;
        locks.retain(|_, lock| lock.strong_count() > 0);
        let lock = locks.get(id).and_then(Weak::upgrade).unwrap_or_else(|| {
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            locks.insert(id.into(), Arc::downgrade(&lock));
            lock
        });
        drop(locks);
        lock.lock_owned().await
    }

    async fn rollback_credentials(&self, references: Vec<String>) {
        for reference in references {
            if self.credentials.delete(&reference).await.is_ok() {
                let _ = self.servers.finish_credential_cleanup(&reference).await;
            }
            // A durable journal was inserted before keyring write, so any failure is retryable.
        }
    }

    /// Called at startup (before commands) or under the matching server's configuration lock.
    pub async fn retry_credential_cleanup(&self, server_id: Option<&str>) -> Result<()> {
        let prefix = server_id.map(|id| format!("server:{id}:"));
        for reference in self.servers.pending_credential_cleanup().await? {
            if prefix.as_ref().is_some_and(|p| !reference.starts_with(p)) {
                continue;
            }
            self.credentials
                .delete(&reference)
                .await
                .map_err(|_| SshError::CredentialCleanupPending)?;
            self.servers.finish_credential_cleanup(&reference).await?;
        }
        Ok(())
    }

    pub async fn confirm_host_key(&self, id: &str, accept: bool) -> Result<SshSession> {
        if !accept {
            self.sessions.disconnect(id).await?;
            return self.sessions.get(id).await;
        }
        let key = self.sessions.take_pending_host(id).await?;
        if let Err(e) = self.hosts.trust(&key).await {
            self.sessions.fail(id, e.clone()).await;
            return Err(e);
        }
        let session = self.sessions.get(id).await?;
        self.establish(id, &session.server_id).await
    }
}

pub struct ConnectServerUseCase;
impl ConnectServerUseCase {
    pub async fn execute(
        app: &SshApplication,
        server_id: &str,
        session_id: &str,
    ) -> Result<SshSession> {
        uuid::Uuid::parse_str(session_id)
            .map_err(|_| SshError::InvalidInput("会话 ID 无效".into()))?;
        app.sessions.reserve(session_id, server_id).await?;
        app.establish(session_id, server_id).await
    }
}
pub struct DisconnectServerUseCase;
impl DisconnectServerUseCase {
    pub async fn execute(app: &SshApplication, id: &str) -> Result<()> {
        app.sessions.disconnect(id).await
    }
}
pub struct GetSessionStatusUseCase;
impl GetSessionStatusUseCase {
    pub async fn execute(app: &SshApplication, id: &str) -> Result<SshSession> {
        app.sessions.get(id).await
    }
}
pub struct ListActiveSessionsUseCase;
impl ListActiveSessionsUseCase {
    pub async fn execute(app: &SshApplication) -> Vec<SshSession> {
        app.sessions
            .list()
            .await
            .into_iter()
            .filter(|s| {
                !matches!(
                    s.status,
                    SshConnectionStatus::Failed | SshConnectionStatus::Disconnected
                )
            })
            .collect()
    }
}
