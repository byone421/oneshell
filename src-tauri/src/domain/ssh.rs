use async_trait::async_trait;
use serde::{Deserialize, Deserializer, Serialize};
use zeroize::Zeroizing;

#[derive(Debug, thiserror::Error, Clone, Serialize)]
#[serde(into = "PublicError")]
pub enum SshError {
    #[error("{0}")]
    InvalidInput(String),
    #[error("服务器配置不存在")]
    ServerNotFound,
    #[error("会话不存在或已关闭")]
    SessionClosed,
    #[error("终端通道已关闭或请求被拒绝")]
    TerminalError,
    #[error("{0}")]
    ServiceError(String),
    #[error("监控采集失败，请检查 Linux 系统接口、命令权限和 SSH 连接")]
    MonitorError,
    #[error("当前仅支持 Linux 远程服务器监控")]
    MonitorUnsupported,
    #[error("SFTP 操作失败，请检查权限、路径和连接")]
    SftpError,
    #[error("文件传输失败，请检查连接、文件权限及可用磁盘空间")]
    TransferError,
    #[error("目标已存在，需要明确确认覆盖")]
    FileExists,
    #[error("远程文件在编辑期间已更改")]
    FileChanged,
    #[error("文件超过内置编辑器的 2 MiB 限制")]
    EditFileTooLarge,
    #[error("远程文件已删除或不再是普通文件，已阻止保存")]
    EditTargetUnavailable,
    #[error("无法使用系统默认编辑器打开文件")]
    SystemEditorError,
    #[error("外部编辑副本在保存前发生变化，已阻止覆盖")]
    ExternalCopyChanged,
    #[error("传输已取消")]
    TransferCancelled,
    #[error("连接超时，请检查地址、端口和网络")]
    ConnectionTimeout,
    #[error("无法连接 SSH 服务器，请检查网络和 SSH 服务")]
    NetworkError,
    #[error("SSH 认证失败，请检查用户名和凭据")]
    AuthenticationFailed,
    #[error("无法读取或解密私钥，请检查文件路径、格式和口令")]
    InvalidPrivateKey,
    #[error("主机密钥已变化，已阻止连接。请通过可信渠道核实服务器身份")]
    HostKeyMismatch,
    #[error("系统凭据不存在，请编辑服务器并保存凭据")]
    CredentialMissing,
    #[error("系统凭据库不可用，未降级为明文存储")]
    CredentialUnavailable,
    #[error("系统凭据清理失败；已保留清理记录，请再次保存或删除服务器以重试")]
    CredentialCleanupPending,
    #[error("本地数据库操作失败")]
    DatabaseError,
    #[error("内部任务失败")]
    InternalError,
    #[error("端口转发配置无效: {0}")]
    ForwardInvalid(String),
    #[error("端口转发失败")]
    ForwardError,
    #[error("ProxyCommand 启动失败")]
    ProxyCommandError,
    #[error("ProxyJump 跳板机链无效")]
    ProxyJumpInvalid,
}

#[derive(Serialize)]
struct PublicError {
    code: &'static str,
    category: &'static str,
    message: String,
}

impl From<SshError> for PublicError {
    fn from(error: SshError) -> Self {
        let code = match &error {
            SshError::InvalidInput(_) => "invalidInput",
            SshError::ServerNotFound => "serverNotFound",
            SshError::SessionClosed => "sessionClosed",
            SshError::TerminalError => "terminalError",
            SshError::ServiceError(_) => "serviceError",
            SshError::MonitorError => "monitorError",
            SshError::MonitorUnsupported => "monitorUnsupported",
            SshError::SftpError => "sftpError",
            SshError::TransferError => "transferError",
            SshError::FileExists => "fileExists",
            SshError::FileChanged => "fileChanged",
            SshError::EditFileTooLarge => "editFileTooLarge",
            SshError::EditTargetUnavailable => "editTargetUnavailable",
            SshError::SystemEditorError => "systemEditorError",
            SshError::ExternalCopyChanged => "externalCopyChanged",
            SshError::TransferCancelled => "transferCancelled",
            SshError::ConnectionTimeout => "connectionTimeout",
            SshError::NetworkError => "networkError",
            SshError::AuthenticationFailed => "authenticationFailed",
            SshError::InvalidPrivateKey => "invalidPrivateKey",
            SshError::HostKeyMismatch => "hostKeyMismatch",
            SshError::CredentialMissing => "credentialMissing",
            SshError::CredentialUnavailable => "credentialUnavailable",
            SshError::CredentialCleanupPending => "credentialCleanupPending",
            SshError::DatabaseError => "databaseError",
            SshError::InternalError => "internalError",
            SshError::ForwardInvalid(_) => "forwardInvalid",
            SshError::ForwardError => "forwardError",
            SshError::ProxyCommandError => "proxyCommandError",
            SshError::ProxyJumpInvalid => "proxyJumpInvalid",
        };
        let category = match &error {
            SshError::NetworkError => "NetworkError",
            SshError::ConnectionTimeout => "ConnectionTimeout",
            SshError::AuthenticationFailed | SshError::InvalidPrivateKey => "AuthenticationFailed",
            SshError::HostKeyMismatch => "HostKeyMismatch",
            SshError::SessionClosed | SshError::TerminalError => "SessionClosed",
            SshError::ServiceError(_) => "ServiceError",
            SshError::MonitorError | SshError::MonitorUnsupported => "MonitorError",
            SshError::TransferError | SshError::TransferCancelled => "TransferError",
            SshError::SftpError
            | SshError::FileExists
            | SshError::FileChanged
            | SshError::EditFileTooLarge
            | SshError::EditTargetUnavailable
            | SshError::SystemEditorError
            | SshError::ExternalCopyChanged => "SftpError",
            SshError::CredentialMissing
            | SshError::CredentialUnavailable
            | SshError::CredentialCleanupPending => "CredentialError",
            SshError::InvalidInput(_) => "ValidationError",
            SshError::ForwardInvalid(_) => "ValidationError",
            SshError::ForwardError | SshError::ProxyCommandError | SshError::ProxyJumpInvalid => "NetworkError",
            _ => "InternalError",
        };
        Self {
            code,
            category,
            message: error.to_string(),
        }
    }
}

pub type Result<T> = std::result::Result<T, SshError>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum AuthType {
    Password,
    PrivateKey,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    #[default]
    Direct,
    Jump,
    Command,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ForwardKind {
    Local,
    Remote,
    Dynamic,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSpec {
    pub id: String,
    pub kind: ForwardKind,
    pub bind_address: String,
    pub bind_port: u16,
    pub destination_host: Option<String>,
    pub destination_port: Option<u16>,
    #[serde(default = "default_true")]
    pub auto_start: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SshAdvancedOptions {
    #[serde(default)]
    pub proxy_mode: ProxyMode,
    #[serde(default)]
    pub proxy_jump_server_ids: Vec<String>,
    pub proxy_command: Option<String>,
    #[serde(default)]
    pub forward_agent: bool,
    pub ssh_config_alias: Option<String>,
    #[serde(default)]
    pub forwarding_profiles: Vec<ForwardSpec>,
}

fn default_true() -> bool { true }

fn deserialize_paths<'de, D>(deserializer: D) -> std::result::Result<Vec<String>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StoredPaths {
        Many(Vec<String>),
        One(String),
        Null,
    }
    let paths = StoredPaths::deserialize(deserializer)?;
    Ok(match paths {
        StoredPaths::Many(paths) => paths,
        StoredPaths::One(path) => vec![path],
        StoredPaths::Null => Vec::new(),
    })
}

fn normalize_paths(paths: Vec<String>) -> Vec<String> {
    let mut normalized = Vec::new();
    for path in paths.into_iter().map(|path| path.trim().to_owned()).filter(|path| !path.is_empty()) {
        if !normalized.contains(&path) {
            normalized.push(path);
        }
    }
    normalized
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub credential_ref: Option<String>,
    pub private_key_path: Option<String>,
    pub passphrase_ref: Option<String>,
    #[serde(default)]
    pub pending_credential_deletions: Vec<String>,
    pub group_id: Option<String>,
    pub remark: Option<String>,
    #[serde(default, alias = "sftpLocalPath", deserialize_with = "deserialize_paths")]
    pub sftp_local_paths: Vec<String>,
    #[serde(default, alias = "sftpRemotePath", deserialize_with = "deserialize_paths")]
    pub sftp_remote_paths: Vec<String>,
    pub sort_order: i32,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub ssh_options: SshAdvancedOptions,
}

impl Server {
    pub fn validate(&mut self) -> Result<()> {
        self.host = self.host.trim().to_lowercase();
        self.name = self.name.trim().into();
        self.username = self.username.trim().into();
        self.sftp_local_paths = normalize_paths(std::mem::take(&mut self.sftp_local_paths));
        self.sftp_remote_paths = normalize_paths(std::mem::take(&mut self.sftp_remote_paths));
        if self.id.is_empty()
            || self.name.is_empty()
            || self.host.is_empty()
            || self
                .host
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
            || self.port == 0
            || self.username.is_empty()
        {
            return Err(SshError::InvalidInput(
                "请填写有效的服务器名称、主机、端口和用户名".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum SshConnectionStatus {
    Connecting,
    VerifyingHost,
    Authenticating,
    Connected,
    Disconnected,
    Failed,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshSession {
    pub revision: u64,
    pub session_id: String,
    pub server_id: String,
    pub status: SshConnectionStatus,
    pub connected_at: Option<u64>,
    pub last_activity_at: u64,
    pub host_key: Option<HostKey>,
    pub error: Option<SshError>,
}

#[derive(Clone)]
pub struct SshConnectionOptions {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub credential_ref: Option<String>,
    pub private_key_path: Option<String>,
    pub passphrase_ref: Option<String>,
    pub connect_timeout: std::time::Duration,
    pub ssh_options: SshAdvancedOptions,
    pub proxy_jump: Option<Box<SshProxyJump>>,
}

impl From<Server> for SshConnectionOptions {
    fn from(s: Server) -> Self {
        Self {
            host: s.host,
            port: s.port,
            username: s.username,
            auth_type: s.auth_type,
            credential_ref: s.credential_ref,
            private_key_path: s.private_key_path,
            passphrase_ref: s.passphrase_ref,
            connect_timeout: std::time::Duration::from_secs(15),
            ssh_options: s.ssh_options,
            proxy_jump: None,
        }
    }
}

// Secrets deliberately have no Debug/Serialize implementation.
#[derive(Clone)]
pub struct SshSecrets {
    pub password: Option<Zeroizing<String>>,
    pub passphrase: Option<Zeroizing<String>>,
}

#[derive(Clone)]
pub struct SshProxyJump {
    pub options: SshConnectionOptions,
    pub secrets: SshSecrets,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostKey {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    pub public_key: String,
}

impl HostKey {
    pub fn matches(&self, other: &Self) -> bool {
        self == other
    }
}

#[async_trait]
pub trait ServerRepository: Send + Sync {
    async fn get(&self, id: &str) -> Result<Server>;
    async fn list(&self) -> Result<Vec<Server>>;
    async fn save(&self, server: &Server) -> Result<()>;
    async fn reorder(&self, ids: Vec<String>) -> Result<Vec<Server>>;
    async fn delete(&self, id: &str) -> Result<()>;
    async fn queue_credential_cleanup(&self, reference: &str) -> Result<()>;
    async fn pending_credential_cleanup(&self) -> Result<Vec<String>>;
    async fn finish_credential_cleanup(&self, reference: &str) -> Result<()>;
}

#[async_trait]
pub trait CredentialStore: Send + Sync {
    async fn read(&self, reference: &str) -> Result<Zeroizing<String>>;
    async fn write(&self, reference: &str, secret: Zeroizing<String>) -> Result<()>;
    async fn delete(&self, reference: &str) -> Result<()>;
}

#[async_trait]
pub trait HostKeyRepository: Send + Sync {
    async fn get_host_key(&self, host: &str, port: u16) -> Result<Option<HostKey>>;
    /// Insert only: a conflicting existing key must never be overwritten.
    async fn trust(&self, key: &HostKey) -> Result<()>;
    /// Remove only the record the user inspected, never a concurrently replaced key.
    async fn forget(&self, key: &HostKey) -> Result<()>;
}

#[async_trait]
pub trait SshSessions: Send + Sync {
    async fn reserve(&self, session_id: &str, server_id: &str) -> Result<()>;
    async fn establish(
        &self,
        id: &str,
        options: SshConnectionOptions,
        secrets: SshSecrets,
    ) -> Result<SshSession>;
    async fn test_connection(
        &self,
        options: SshConnectionOptions,
        secrets: SshSecrets,
    ) -> Result<bool>;
    async fn take_pending_host(&self, id: &str) -> Result<HostKey>;
    async fn fail(&self, id: &str, error: SshError);
    async fn disconnect(&self, id: &str) -> Result<()>;
    async fn get(&self, id: &str) -> Result<SshSession>;
    async fn list(&self) -> Vec<SshSession>;
    async fn shutdown(&self);
    async fn forward_start(&self, session_id: &str, spec: ForwardSpec) -> Result<ForwardRuntime>;
    async fn forward_stop(&self, session_id: &str, forward_id: &str) -> Result<()>;
    async fn forward_list(&self, session_id: &str) -> Result<Vec<ForwardRuntime>>;
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRuntime {
    pub id: String,
    pub session_id: String,
    pub kind: ForwardKind,
    pub bind_address: String,
    pub bind_port: u16,
    pub destination_host: Option<String>,
    pub destination_port: Option<u16>,
    pub auto_start: bool,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigImportResult {
    pub servers: Vec<Server>,
    pub warnings: Vec<String>,
}

#[async_trait]
pub trait SshConfigStore: Send + Sync {
    async fn import_default(&self) -> Result<SshConfigImportResult>;
    async fn export_default(&self, servers: Vec<Server>) -> Result<()>;
}

#[async_trait]

pub trait SshEvents: Send + Sync {
    fn emit(&self, event: &str, session: &SshSession);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn errors_keep_stable_codes_safe_messages_and_shared_categories() {
        for (error, category) in [
            (SshError::NetworkError, "NetworkError"),
            (SshError::ConnectionTimeout, "ConnectionTimeout"),
            (SshError::AuthenticationFailed, "AuthenticationFailed"),
            (SshError::HostKeyMismatch, "HostKeyMismatch"),
            (SshError::SessionClosed, "SessionClosed"),
            (SshError::SftpError, "SftpError"),
            (SshError::TransferError, "TransferError"),
            (SshError::MonitorError, "MonitorError"),
            (SshError::CredentialUnavailable, "CredentialError"),
            (SshError::InternalError, "InternalError"),
        ] {
            let value = serde_json::to_value(&error).unwrap();
            assert_eq!(value["category"], category);
            assert_eq!(value["message"], error.to_string());
            assert!(value["code"].is_string());
        }
    }
}
