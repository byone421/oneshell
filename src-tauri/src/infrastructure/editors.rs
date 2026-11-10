use crate::domain::{
    sftp::ExternalFileOpener,
    ssh::{Result, SshError},
};
use std::path::Path;

pub struct TauriFileOpener(pub tauri::AppHandle);

impl crate::domain::upload::LocalFileOpener for TauriFileOpener {
    fn open(&self, path: &str) -> Result<()> {
        use tauri_plugin_opener::OpenerExt;
        self.0
            .opener()
            .open_path(path, None::<&str>)
            .map_err(|_| SshError::SystemEditorError)
    }
}

impl ExternalFileOpener for TauriFileOpener {
    fn open(&self, path: &Path) -> Result<()> {
        use tauri_plugin_opener::OpenerExt;
        self.0
            .opener()
            .open_path(path.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|error| {
                tracing::warn!(%error, "Opening external editor failed");
                SshError::SystemEditorError
            })
    }
}
