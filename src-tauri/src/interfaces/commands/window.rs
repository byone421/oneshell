use std::sync::atomic::Ordering;
use tauri::Manager;

#[tauri::command]
pub fn app_exit(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    exiting: tauri::State<'_, crate::state::ExitState>,
    force: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从主窗口退出应用。".into());
    }
    if app
        .webview_windows()
        .keys()
        .any(|label| label.starts_with("sftp-"))
    {
        return Err("请先关闭独立 SFTP 窗口，或将它们移回主窗口。".into());
    }
    if force {
        exiting.0.store(2, Ordering::SeqCst);
    }
    app.exit(0);
    Ok(())
}
