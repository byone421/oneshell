use crate::domain::connection_history::ConnectionRecord;
use crate::{application::use_cases::ssh::*, domain::ssh::*};
use tauri::State;

#[tauri::command]
pub async fn ssh_server_host_key(
    app: State<'_, SshApplication>,
    server_id: String,
) -> Result<Option<HostKey>> {
    app.server_host_key(&server_id).await
}

#[tauri::command]
pub async fn ssh_forget_host_key(app: State<'_, SshApplication>, key: HostKey) -> Result<()> {
    app.forget_host_key(&key).await
}

#[tauri::command]
pub async fn connection_history_list(
    app: State<'_, SshApplication>,
) -> Result<Vec<ConnectionRecord>> {
    app.list_connection_history().await
}
#[tauri::command]
pub async fn connection_history_clear(app: State<'_, SshApplication>) -> Result<()> {
    app.clear_connection_history().await
}

#[tauri::command]
pub async fn server_list(app: State<'_, SshApplication>) -> Result<Vec<Server>> {
    app.servers.list().await
}
#[tauri::command]
pub async fn server_save(app: State<'_, SshApplication>, input: SaveServer) -> Result<Server> {
    app.save_server(input).await
}
#[tauri::command]
pub async fn server_delete(app: State<'_, SshApplication>, server_id: String) -> Result<()> {
    app.delete_server(&server_id).await
}
#[tauri::command]
pub async fn ssh_connect(
    app: State<'_, SshApplication>,
    server_id: String,
    session_id: String,
) -> Result<SshSession> {
    ConnectServerUseCase::execute(&app, &server_id, &session_id).await
}
#[tauri::command]
pub async fn ssh_disconnect(app: State<'_, SshApplication>, session_id: String) -> Result<()> {
    DisconnectServerUseCase::execute(&app, &session_id).await
}
#[tauri::command]
pub async fn ssh_get_status(
    app: State<'_, SshApplication>,
    session_id: String,
) -> Result<SshSession> {
    GetSessionStatusUseCase::execute(&app, &session_id).await
}
#[tauri::command]
pub async fn ssh_list_sessions(app: State<'_, SshApplication>) -> Result<Vec<SshSession>> {
    Ok(ListActiveSessionsUseCase::execute(&app).await)
}
#[tauri::command]
pub async fn ssh_confirm_host_key(
    app: State<'_, SshApplication>,
    session_id: String,
    accept: bool,
) -> Result<SshSession> {
    app.confirm_host_key(&session_id, accept).await
}
