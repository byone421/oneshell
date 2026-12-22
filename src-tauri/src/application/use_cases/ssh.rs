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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestConnection {
    pub server_id: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub private_key_path: Option<String>,
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub use_saved_password: bool,
    pub use_saved_passphrase: bool,
    #[serde(default)]
    pub ssh_options: SshAdvancedOptions,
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

    pub async fn reorder_servers(&self, ids: Vec<String>) -> Result<Vec<Server>> {
        if ids.is_empty() || ids.iter().any(|id| id.is_empty()) {
            return Err(SshError::InvalidInput("服务器排序参数无效".into()));
        }
        let unique: std::collections::HashSet<&String> = ids.iter().collect();
        if unique.len() != ids.len() {
            return Err(SshError::InvalidInput("服务器排序参数重复".into()));
        }
        let servers = self.servers.list().await?;
        let selected: Vec<&Server> = ids.iter().filter_map(|id| servers.iter().find(|server| &server.id == id)).collect();
        if selected.len() != ids.len() || selected.iter().any(|server| server.group_id != selected[0].group_id) {
            return Err(SshError::InvalidInput("服务器必须属于同一分组".into()));
        }
        let group_id = selected[0].group_id.clone();
        let group_ids: Vec<&String> = servers.iter().filter(|server| server.group_id == group_id).map(|server| &server.id).collect();
        if group_ids.len() != ids.len() || !group_ids.iter().all(|id| unique.contains(id)) {
            return Err(SshError::InvalidInput("服务器排序列表已发生变化，请刷新后重试".into()));
        }
        self.servers.reorder(ids).await
    }

    pub async fn test_connection(&self, input: TestConnection) -> Result<bool> {
        let host = input.host.trim().to_lowercase();
        let username = input.username.trim().to_owned();
        if host.is_empty()
            || host
                .chars()
                .any(|character| character.is_whitespace() || character.is_control())
            || input.port == 0
            || username.is_empty()
        {
            return Err(SshError::InvalidInput(
                "请填写有效的主机、端口和用户名".into(),
            ));
        }
        if let Some(id) = input.server_id.as_deref() {
            uuid::Uuid::parse_str(id)
                .map_err(|_| SshError::InvalidInput("服务器 ID 无效".into()))?;
        }
        let mut options = SshConnectionOptions {
            host,
            port: input.port,
            username,
            auth_type: input.auth_type.clone(),
            credential_ref: None,
            private_key_path: input.private_key_path.clone(),
            passphrase_ref: None,
            connect_timeout: Duration::from_secs(15),
            ssh_options: input.ssh_options.clone(),
            proxy_jump: None,
        };
        if options.auth_type == AuthType::PrivateKey
            && options
                .private_key_path
                .as_deref()
                .is_none_or(|path| path.trim().is_empty())
        {
            return Err(SshError::InvalidPrivateKey);
        }
        let secrets = if let Some(server_id) = input.server_id.as_deref() {
            let _configuration = self.server_lock(server_id).await;
            let server = match self.servers.get(server_id).await {
                Ok(server) => Some(server),
                Err(SshError::ServerNotFound) => None,
                Err(error) => return Err(error),
            };
            self.resolve_test_secrets(&input, server.as_ref()).await?
        } else {
            self.resolve_test_secrets(&input, None).await?
        };
        if options.ssh_options.proxy_mode == ProxyMode::Jump {
            let jump_id = options.ssh_options.proxy_jump_server_ids.first().ok_or(SshError::ProxyJumpInvalid)?;
            if input.server_id.as_deref() == Some(jump_id.as_str()) { return Err(SshError::ProxyJumpInvalid); }
            let jump_server = self.servers.get(jump_id).await?;
            let jump_options = SshConnectionOptions::from(jump_server.clone());
            let jump_password = if jump_options.auth_type == AuthType::Password { Some(self.credentials.read(jump_options.credential_ref.as_deref().ok_or(SshError::CredentialMissing)?).await?) } else { None };
            let jump_passphrase = if jump_options.auth_type == AuthType::PrivateKey { match jump_options.passphrase_ref.as_deref() { Some(reference) => Some(self.credentials.read(reference).await?), None => None } } else { None };
            options.proxy_jump = Some(Box::new(SshProxyJump { options: jump_options, secrets: SshSecrets { password: jump_password, passphrase: jump_passphrase } }));
        }
        if options.auth_type == AuthType::Password && secrets.password.is_none() {
            return Err(SshError::CredentialMissing);
        }
        self.sessions.test_connection(options, secrets).await
    }

    async fn resolve_test_secrets(
        &self,
        input: &TestConnection,
        server: Option<&Server>,
    ) -> Result<SshSecrets> {
        let password = match input.password.as_deref() {
            Some(password) if !password.is_empty() => Some(Zeroizing::new(password.to_owned())),
            _ if input.use_saved_password && input.auth_type == AuthType::Password => {
                let reference = server
                    .filter(|server| server.auth_type == AuthType::Password)
                    .and_then(|server| server.credential_ref.as_deref())
                    .ok_or(SshError::CredentialMissing)?;
                Some(self.credentials.read(reference).await?)
            }
            _ => None,
        };
        let passphrase = match input.passphrase.as_deref() {
            Some(passphrase) if !passphrase.is_empty() => {
                Some(Zeroizing::new(passphrase.to_owned()))
            }
            _ if input.use_saved_passphrase && input.auth_type == AuthType::PrivateKey => {
                let reference = server
                    .filter(|server| server.auth_type == AuthType::PrivateKey)
                    .and_then(|server| server.passphrase_ref.as_deref());
                match reference {
                    Some(reference) => Some(self.credentials.read(reference).await?),
                    None => None,
                }
            }
            _ => None,
        };
        Ok(SshSecrets { password, passphrase })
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
            let mut options = options;
            let secrets = SshSecrets {
                    password,
                    passphrase,
                };
            if options.ssh_options.proxy_mode == ProxyMode::Jump {
                let jump_id = options.ssh_options.proxy_jump_server_ids.first().ok_or(SshError::ProxyJumpInvalid)?;
                if jump_id == &server.id { return Err(SshError::ProxyJumpInvalid); }
                let jump_server = self.servers.get(jump_id).await?;
                let jump_options = SshConnectionOptions::from(jump_server.clone());
                let jump_password = if jump_options.auth_type == AuthType::Password { Some(self.credentials.read(jump_options.credential_ref.as_deref().ok_or(SshError::CredentialMissing)?).await?) } else { None };
                let jump_passphrase = if jump_options.auth_type == AuthType::PrivateKey { match jump_options.passphrase_ref.as_deref() { Some(reference) => Some(self.credentials.read(reference).await?), None => None } } else { None };
                options.proxy_jump = Some(Box::new(SshProxyJump { options: jump_options, secrets: SshSecrets { password: jump_password, passphrase: jump_passphrase } }));
            }
            Ok::<_, SshError>((options, secrets, server))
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

    pub async fn start_forward(&self, session_id: &str, spec: ForwardSpec) -> Result<ForwardRuntime> {
        self.sessions.forward_start(session_id, spec).await
    }

    pub async fn stop_forward(&self, session_id: &str, forward_id: &str) -> Result<()> {
        self.sessions.forward_stop(session_id, forward_id).await
    }

    pub async fn list_forwards(&self, session_id: &str) -> Result<Vec<ForwardRuntime>> {
        self.sessions.forward_list(session_id).await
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
