use crate::{
    application::use_cases::monitor::MonitorApplication,
    domain::{
        monitor::*,
        ssh::{Result, SshError},
    },
};
use std::sync::Arc;
use tauri::{ipc::Channel, State};

struct Output(Channel<MonitorPacket>);
impl MonitorOutput for Output {
    fn send(&self, packet: MonitorPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::MonitorError)
    }
}
#[tauri::command]
pub async fn monitor_start(
    app: State<'_, MonitorApplication>,
    session_id: String,
    monitor_id: String,
    output: Channel<MonitorPacket>,
) -> Result<()> {
    app.start(&session_id, &monitor_id, Arc::new(Output(output)))
        .await
}
#[tauri::command]
pub async fn monitor_stop(app: State<'_, MonitorApplication>, monitor_id: String) -> Result<()> {
    app.stop(&monitor_id).await
}
