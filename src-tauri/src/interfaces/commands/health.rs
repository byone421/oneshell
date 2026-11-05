use crate::models::app_health::AppHealth;

#[tauri::command]
pub fn app_health() -> AppHealth {
    AppHealth {
        success: true,
        app_name: "OneShell".into(),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}
