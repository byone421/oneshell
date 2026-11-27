use crate::{
    application::use_cases::upload::UploadApplication,
    domain::{ssh::Result, upload::*},
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn local_list(
    app: State<'_, Arc<UploadApplication>>,
    path: Option<String>,
) -> Result<LocalListing> {
    app.local.list(path.as_deref()).await
}
#[tauri::command]
pub async fn local_create(
    app: State<'_, Arc<UploadApplication>>,
    parent: String,
    name: String,
    is_directory: bool,
) -> Result<()> {
    app.local_create(&parent, &name, is_directory).await
}
#[tauri::command]
pub async fn local_rename(
    app: State<'_, Arc<UploadApplication>>,
    path: String,
    name: String,
) -> Result<()> {
    app.local_rename(&path, &name).await
}
#[tauri::command]
pub async fn local_remove(app: State<'_, Arc<UploadApplication>>, path: String) -> Result<()> {
    app.local_remove(&path).await
}
#[tauri::command]
pub async fn local_read_text(
    app: State<'_, Arc<UploadApplication>>,
    path: String,
) -> Result<String> {
    app.local_read_text(&path).await
}
#[tauri::command]
pub async fn local_write_text(
    app: State<'_, Arc<UploadApplication>>,
    path: String,
    content: String,
    expected: String,
) -> Result<()> {
    app.local_write_text(&path, &content, &expected).await
}
#[tauri::command]
pub fn local_open(app: State<'_, Arc<UploadApplication>>, path: String) -> Result<()> {
    app.local_open(&path)
}
#[tauri::command]
pub async fn upload_create(
    app: State<'_, Arc<UploadApplication>>,
    request: UploadRequest,
) -> Result<UploadBatch> {
    app.create(request).await
}
#[tauri::command]
pub fn upload_list(app: State<'_, Arc<UploadApplication>>) -> Vec<UploadBatch> {
    app.snapshots()
}
#[tauri::command]
pub fn upload_items(
    app: State<'_, Arc<UploadApplication>>,
    batch_id: String,
    root_id: String,
    offset: usize,
) -> Result<UploadPage> {
    app.details(&batch_id, &root_id, offset)
}
#[tauri::command]
pub fn upload_decide(
    app: State<'_, Arc<UploadApplication>>,
    batch_id: String,
    root_id: Option<String>,
    decision: String,
) -> Result<()> {
    app.decide(&batch_id, root_id.as_deref(), &decision)
}
#[tauri::command]
pub async fn upload_resolve(
    app: State<'_, Arc<UploadApplication>>,
    batch_id: String,
    resolution: UploadResolution,
) -> Result<()> {
    app.resolve(&batch_id, resolution).await
}
#[tauri::command]
pub fn upload_cancel(
    app: State<'_, Arc<UploadApplication>>,
    batch_id: String,
    root_id: Option<String>,
    item_id: Option<String>,
) -> Result<()> {
    app.cancel(&batch_id, root_id.as_deref(), item_id.as_deref())
}
