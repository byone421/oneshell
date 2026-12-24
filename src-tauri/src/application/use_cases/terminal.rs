use crate::domain::{
    ssh::{Result, SshError},
    terminal::*,
};
use std::sync::Arc;

pub struct TerminalApplication {
    pub terminals: Arc<dyn Terminals>,
}

pub struct TextFileExportApplication {
    pub exporter: Arc<dyn TextFileExporter>,
}

impl TextFileExportApplication {
    pub async fn save(&self, file_name: &str, contents: String) -> Result<bool> {
        if file_name.trim().is_empty() || contents.len() > 16 * 1024 * 1024 {
            return Err(SshError::InvalidInput("导出文件名无效或内容超过 16 MiB".into()));
        }
        self.exporter.save(file_name, contents).await
    }
}

pub struct LocalTerminalApplication {
    pub terminals: Arc<dyn LocalTerminals>,
}

impl LocalTerminalApplication {
    pub async fn open(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
        shell: LocalShell,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo> {
        uuid::Uuid::parse_str(channel_id)
            .map_err(|_| SshError::InvalidInput("终端 ID 无效".into()))?;
        self.terminals
            .open_local(session_id, channel_id, size.validate()?, shell, output)
            .await
    }
    pub async fn write(&self, session_id: &str, channel_id: &str, bytes: Vec<u8>) -> Result<()> {
        if bytes.len() > 16384 {
            return Err(SshError::InvalidInput("终端单次输入不能超过 16 KiB".into()));
        }
        self.terminals
            .write_local(session_id, channel_id, bytes)
            .await
    }
    pub async fn resize(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
    ) -> Result<()> {
        self.terminals
            .resize_local(session_id, channel_id, size.validate()?)
            .await
    }
    pub async fn acknowledge(
        &self,
        session_id: &str,
        channel_id: &str,
        sequence: u64,
    ) -> Result<()> {
        self.terminals
            .acknowledge_local(session_id, channel_id, sequence)
            .await
    }
    pub async fn close(&self, session_id: &str, channel_id: &str) -> Result<()> {
        self.terminals.close_local(session_id, channel_id).await
    }
    pub async fn shutdown(&self) {
        self.terminals.shutdown_local().await;
    }
}
impl TerminalApplication {
    pub async fn open(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
        hosted_session: Option<RemoteSessionHost>,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo> {
        uuid::Uuid::parse_str(channel_id)
            .map_err(|_| SshError::InvalidInput("终端 ID 无效".into()))?;
        if hosted_session.as_ref().is_some_and(|host| {
            host.name.is_empty()
                || host.name.len() > 64
                || !host.name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
        }) {
            return Err(SshError::InvalidInput("托管会话名只能包含字母、数字、点、下划线和连字符，长度不超过 64 个字符".into()));
        }
        self.terminals
            .open(session_id, channel_id, size.validate()?, hosted_session, output)
            .await
    }
    pub async fn write(&self, session_id: &str, channel_id: &str, bytes: Vec<u8>) -> Result<()> {
        if bytes.len() > 16384 {
            return Err(SshError::InvalidInput("终端单次输入不能超过 16 KiB".into()));
        }
        self.terminals.write(session_id, channel_id, bytes).await
    }
    pub async fn resize(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
    ) -> Result<()> {
        self.terminals
            .resize(session_id, channel_id, size.validate()?)
            .await
    }
    pub async fn acknowledge(
        &self,
        session_id: &str,
        channel_id: &str,
        sequence: u64,
    ) -> Result<()> {
        self.terminals
            .acknowledge(session_id, channel_id, sequence)
            .await
    }
    pub async fn close(&self, session_id: &str, channel_id: &str) -> Result<()> {
        self.terminals.close(session_id, channel_id).await
    }
}
