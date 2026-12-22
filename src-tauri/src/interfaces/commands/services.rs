use crate::{
    application::use_cases::services::ServicesApplication,
    domain::{services::systemd::ServiceUnit, ssh::Result},
};
use tauri::State;

#[tauri::command]
pub async fn services_list(
    app: State<'_, ServicesApplication>,
    session_id: String,
) -> Result<Vec<ServiceUnit>> {
    app.list(&session_id).await
}

#[tauri::command]
pub async fn services_act(
    app: State<'_, ServicesApplication>,
    session_id: String,
    action: String,
    service: String,
) -> Result<()> {
    app.act(&session_id, &action, &service).await
}

#[tauri::command]
pub async fn services_logs(
    app: State<'_, ServicesApplication>,
    session_id: String,
    service: String,
) -> Result<String> {
    app.logs(&session_id, &service).await
}
