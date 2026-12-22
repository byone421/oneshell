use crate::{application::use_cases::ssh_config::SshConfigApplication, domain::ssh::{Result, SshConfigImportResult}};
use tauri::State;

#[tauri::command]
pub async fn ssh_config_import(app: State<'_, SshConfigApplication>) -> Result<SshConfigImportResult> { app.import().await }

#[tauri::command]
pub async fn ssh_config_export(app: State<'_, SshConfigApplication>) -> Result<()> { app.export().await }
