use crate::{
    application::use_cases::server_groups::GroupApplication,
    domain::{
        server_group::{GroupInput, ServerGroup},
        ssh::Result,
    },
};
use tauri::State;

#[tauri::command]
pub async fn group_list(app: State<'_, GroupApplication>) -> Result<Vec<ServerGroup>> {
    app.list().await
}
#[tauri::command]
pub async fn group_create(
    app: State<'_, GroupApplication>,
    input: GroupInput,
) -> Result<ServerGroup> {
    app.create(input).await
}
#[tauri::command]
pub async fn group_update(
    app: State<'_, GroupApplication>,
    id: String,
    input: GroupInput,
) -> Result<ServerGroup> {
    app.update(&id, input).await
}
#[tauri::command]
pub async fn group_delete(app: State<'_, GroupApplication>, id: String) -> Result<()> {
    app.delete(&id).await
}

#[tauri::command]
pub async fn group_reorder(
    app: State<'_, GroupApplication>,
    ids: Vec<String>,
) -> Result<Vec<ServerGroup>> {
    app.reorder(ids).await
}
