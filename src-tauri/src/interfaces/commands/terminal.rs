use crate::{
    application::use_cases::terminal::{LocalTerminalApplication, TerminalApplication},
    domain::{
        ssh::{Result, SshError},
        terminal::*,
    },
};
use std::sync::Arc;
use tauri::{ipc::Channel, State};

#[tauri::command]
pub async fn terminal_export_text(
    app: State<'_, crate::application::use_cases::terminal::TextFileExportApplication>,
    file_name: String,
    contents: String,
) -> Result<bool> {
    app.save(&file_name, contents).await
}

struct Output(Channel<TerminalPacket>);
impl TerminalOutput for Output {
    fn send(&self, packet: TerminalPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::TerminalError)
    }
}
#[tauri::command]
pub async fn terminal_open(
    app: State<'_, TerminalApplication>,
    session_id: String,
    channel_id: String,
    size: TerminalSize,
    hosted_session: Option<RemoteSessionHost>,
    output: Channel<TerminalPacket>,
) -> Result<TerminalInfo> {
    app.open(&session_id, &channel_id, size, hosted_session, Arc::new(Output(output)))
        .await
}
#[tauri::command]
pub async fn terminal_write(
    app: State<'_, TerminalApplication>,
    session_id: String,
    channel_id: String,
    bytes: Vec<u8>,
) -> Result<()> {
    app.write(&session_id, &channel_id, bytes).await
}
#[tauri::command]
pub async fn terminal_resize(
    app: State<'_, TerminalApplication>,
    session_id: String,
    channel_id: String,
    size: TerminalSize,
) -> Result<()> {
    app.resize(&session_id, &channel_id, size).await
}
#[tauri::command]
pub async fn terminal_ack(
    app: State<'_, TerminalApplication>,
    session_id: String,
    channel_id: String,
    sequence: u64,
) -> Result<()> {
    app.acknowledge(&session_id, &channel_id, sequence).await
}
#[tauri::command]
pub async fn terminal_close(
    app: State<'_, TerminalApplication>,
    session_id: String,
    channel_id: String,
) -> Result<()> {
    app.close(&session_id, &channel_id).await
}

#[tauri::command]
pub async fn local_terminal_open(
    app: State<'_, LocalTerminalApplication>,
    session_id: String,
    channel_id: String,
    size: TerminalSize,
    shell: LocalShell,
    output: Channel<TerminalPacket>,
) -> Result<TerminalInfo> {
    app.open(
        &session_id,
        &channel_id,
        size,
        shell,
        Arc::new(Output(output)),
    )
    .await
}
#[tauri::command]
pub async fn local_terminal_write(
    app: State<'_, LocalTerminalApplication>,
    session_id: String,
    channel_id: String,
    bytes: Vec<u8>,
) -> Result<()> {
    app.write(&session_id, &channel_id, bytes).await
}
#[tauri::command]
pub async fn local_terminal_resize(
    app: State<'_, LocalTerminalApplication>,
    session_id: String,
    channel_id: String,
    size: TerminalSize,
) -> Result<()> {
    app.resize(&session_id, &channel_id, size).await
}
#[tauri::command]
pub async fn local_terminal_ack(
    app: State<'_, LocalTerminalApplication>,
    session_id: String,
    channel_id: String,
    sequence: u64,
) -> Result<()> {
    app.acknowledge(&session_id, &channel_id, sequence).await
}
#[tauri::command]
pub async fn local_terminal_close(
    app: State<'_, LocalTerminalApplication>,
    session_id: String,
    channel_id: String,
) -> Result<()> {
    app.close(&session_id, &channel_id).await
}
