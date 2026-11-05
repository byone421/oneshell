use crate::{
    application::use_cases::terminal::TerminalApplication,
    domain::{
        ssh::{Result, SshError},
        terminal::*,
    },
};
use std::sync::Arc;
use tauri::{ipc::Channel, State};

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
    output: Channel<TerminalPacket>,
) -> Result<TerminalInfo> {
    app.open(&session_id, &channel_id, size, Arc::new(Output(output)))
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
