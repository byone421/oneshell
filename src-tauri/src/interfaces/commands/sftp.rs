use crate::{
    application::use_cases::sftp::{ExternalEditInfo, SftpApplication},
    domain::{sftp::*, ssh::Result},
};
use tauri::State;

#[tauri::command]
pub async fn sftp_open(
    app: State<'_, SftpApplication>,
    session_id: String,
    browser_id: String,
) -> Result<DirectoryListing> {
    app.open(&session_id, &browser_id).await
}
#[tauri::command]
pub async fn sftp_close(app: State<'_, SftpApplication>, browser_id: String) -> Result<()> {
    app.files.close(&browser_id).await
}
#[tauri::command]
pub async fn sftp_list(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<DirectoryListing> {
    app.list(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_stat(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<RemoteFile> {
    app.stat(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_edit_read(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<EditableFile> {
    app.edit_read(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_edit_save(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
    content: String,
    expected_fingerprint: String,
    overwrite: bool,
) -> Result<String> {
    app.edit_save(
        &browser_id,
        &path,
        content,
        &expected_fingerprint,
        overwrite,
    )
    .await
}
#[tauri::command]
pub async fn sftp_edit_external_open(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<ExternalEditInfo> {
    app.external_edit_open(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_edit_external_save(
    app: State<'_, SftpApplication>,
    edit_id: String,
    overwrite: bool,
) -> Result<String> {
    app.external_edit_save(&edit_id, overwrite).await
}
#[tauri::command]
pub async fn sftp_edit_external_reload(
    app: State<'_, SftpApplication>,
    edit_id: String,
) -> Result<ExternalEditInfo> {
    app.external_edit_reload(&edit_id).await
}
#[tauri::command]
pub async fn sftp_edit_external_discard(
    app: State<'_, SftpApplication>,
    edit_id: String,
) -> Result<()> {
    app.external_edit_discard(&edit_id).await
}
#[tauri::command]
pub async fn sftp_mkdir(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<()> {
    app.mkdir(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_create_file(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
) -> Result<()> {
    app.create_file(&browser_id, &path).await
}
#[tauri::command]
pub async fn sftp_change_permissions(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
    permissions: u32,
    recursive: bool,
) -> Result<()> {
    app.change_permissions(&browser_id, &path, permissions, recursive)
        .await
}
#[tauri::command]
pub async fn sftp_remove(
    app: State<'_, SftpApplication>,
    browser_id: String,
    path: String,
    confirmed: bool,
) -> Result<()> {
    app.remove(&browser_id, &path, confirmed).await
}
#[tauri::command]
pub async fn sftp_rename(
    app: State<'_, SftpApplication>,
    browser_id: String,
    from: String,
    to: String,
) -> Result<()> {
    app.rename(&browser_id, &from, &to).await
}
#[tauri::command]
pub async fn sftp_pick_file(
    app: State<'_, SftpApplication>,
    direction: Direction,
    suggested_name: String,
) -> Result<Vec<String>> {
    app.pick(direction, &suggested_name).await
}
#[tauri::command]
pub async fn transfer_inspect(
    app: State<'_, SftpApplication>,
    request: TransferRequest,
) -> Result<TransferInspection> {
    app.inspect_transfer(request).await
}
#[tauri::command]
pub async fn transfer_start(
    app: State<'_, SftpApplication>,
    request: TransferRequest,
) -> Result<Transfer> {
    app.transfer(request).await
}
#[tauri::command]
pub async fn transfer_cancel(app: State<'_, SftpApplication>, transfer_id: String) -> Result<()> {
    app.files.cancel(&transfer_id).await
}
#[tauri::command]
pub async fn transfer_list(app: State<'_, SftpApplication>) -> Result<Vec<Transfer>> {
    app.files.transfers().await
}
