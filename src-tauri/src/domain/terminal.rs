use super::ssh::{Result, SshError};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSize {
    pub cols: u32,
    pub rows: u32,
}
impl TerminalSize {
    pub fn validate(self) -> Result<Self> {
        if !(2..=1000).contains(&self.cols) || !(1..=1000).contains(&self.rows) {
            return Err(SshError::InvalidInput("终端尺寸超出范围".into()));
        }
        Ok(self)
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub session_id: String,
    pub channel_id: String,
    pub hosted_session: Option<RemoteSessionHost>,
    pub hosting_warning: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSessionHost {
    pub tool: RemoteSessionHostTool,
    pub name: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum RemoteSessionHostTool {
    Tmux,
    Screen,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalPacket {
    pub session_id: String,
    pub channel_id: String,
    pub sequence: u64,
    pub data: Vec<u8>,
    pub closed: bool,
    pub exit_code: Option<u32>,
    pub error: Option<String>,
}
pub trait TerminalOutput: Send + Sync {
    fn send(&self, packet: TerminalPacket) -> Result<()>;
}

#[async_trait]
pub trait TextFileExporter: Send + Sync {
    async fn save(&self, file_name: &str, contents: String) -> Result<bool>;
}

#[async_trait]
pub trait Terminals: Send + Sync {
    async fn open(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
        hosted_session: Option<RemoteSessionHost>,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo>;
    async fn write(&self, session_id: &str, channel_id: &str, bytes: Vec<u8>) -> Result<()>;
    async fn resize(&self, session_id: &str, channel_id: &str, size: TerminalSize) -> Result<()>;
    async fn acknowledge(&self, session_id: &str, channel_id: &str, sequence: u64) -> Result<()>;
    async fn close(&self, session_id: &str, channel_id: &str) -> Result<()>;
    async fn shutdown(&self);
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalShell {
    Cmd,
    PowerShell,
    Default,
}

#[async_trait]
pub trait LocalTerminals: Send + Sync {
    async fn open_local(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
        shell: LocalShell,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo>;
    async fn write_local(&self, session_id: &str, channel_id: &str, bytes: Vec<u8>) -> Result<()>;
    async fn resize_local(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
    ) -> Result<()>;
    async fn acknowledge_local(
        &self,
        session_id: &str,
        channel_id: &str,
        sequence: u64,
    ) -> Result<()>;
    async fn close_local(&self, session_id: &str, channel_id: &str) -> Result<()>;
    async fn shutdown_local(&self);
}
