use super::ssh::{Result, SshError};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum FileType {
    File,
    Directory,
    Symlink,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFile {
    pub name: String,
    pub path: String,
    pub file_type: FileType,
    pub size: Option<u64>,
    pub permissions: Option<u32>,
    pub modified_at: Option<u64>,
    #[serde(skip)]
    pub owner_id: Option<u32>,
    pub owner_name: Option<String>,
    pub is_directory: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    pub path: String,
    pub files: Vec<RemoteFile>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Upload,
    Download,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TransferStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub transfer_id: String,
    pub session_id: String,
    pub server_id: String,
    pub direction: Direction,
    pub file_name: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub progress: f64,
    pub speed: f64,
    pub status: TransferStatus,
    pub error: Option<String>,
    pub updated_at: u64,
    #[serde(default)]
    pub upload_batch_id: Option<String>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    pub session_id: String,
    pub direction: Direction,
    pub local_path: String,
    pub remote_path: String,
    pub overwrite: bool,
    #[serde(default)]
    pub resume: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferInspection {
    pub source: RemoteFile,
    pub target: Option<RemoteFile>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum EditableFile {
    Text {
        content: String,
        fingerprint: String,
    },
    TooLarge {
        size: u64,
    },
    Binary {
        fingerprint: String,
    },
}

pub trait ExternalFileOpener: Send + Sync {
    fn open(&self, path: &Path) -> Result<()>;
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictAction {
    Overwrite,
    Skip,
    Resume,
    Rename,
}

// Remote paths always use POSIX semantics, including on Windows clients.
pub fn remote_path(path: &str) -> Result<&str> {
    if !path.starts_with('/')
        || path.len() > 4096
        || path.chars().any(char::is_control)
        || path.contains('\\')
        || path.split('/').any(|p| p == ".." || p == ".")
    {
        return Err(SshError::InvalidInput(
            "请输入不含 . 或 .. 的绝对远程路径".into(),
        ));
    }
    Ok(path)
}
pub fn file_name(name: &str) -> Result<&str> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
        || name.len() > 255
    {
        return Err(SshError::InvalidInput("文件名无效".into()));
    }
    Ok(name)
}
pub fn child_path(parent: &str, name: &str) -> Result<String> {
    Ok(format!(
        "{}/{}",
        remote_path(parent)?.trim_end_matches('/'),
        file_name(name)?
    ))
}

#[async_trait]
pub trait TransferHistory: Send + Sync {
    async fn save_transfer(&self, transfer: &Transfer) -> Result<()>;
    async fn list_transfers(&self) -> Result<Vec<Transfer>>;
}
pub trait TransferEvents: Send + Sync {
    fn emit(&self, event: &str, transfer: &Transfer);
}
#[async_trait]
pub trait LocalFilePicker: Send + Sync {
    async fn pick(&self, direction: Direction, suggested_name: &str) -> Result<Vec<String>>;
}
#[async_trait]
pub trait SftpFiles: Send + Sync {
    async fn inspect_transfer(&self, request: &TransferRequest) -> Result<TransferInspection>;
    async fn open(&self, session: &str, browser: &str) -> Result<DirectoryListing>;
    async fn close(&self, browser: &str) -> Result<()>;
    async fn list(&self, browser: &str, path: &str) -> Result<DirectoryListing>;
    async fn stat(&self, browser: &str, path: &str) -> Result<RemoteFile>;
    async fn read_file(&self, browser: &str, path: &str) -> Result<Vec<u8>>;
    async fn write_file(
        &self,
        browser: &str,
        path: &str,
        content: Vec<u8>,
        expected: &str,
        overwrite: bool,
    ) -> Result<String>;
    async fn stage_external_file(
        &self,
        browser: &str,
        path: &str,
        local_path: &Path,
    ) -> Result<String>;
    async fn write_file_from_local(
        &self,
        browser: &str,
        path: &str,
        local_path: &Path,
        expected: &str,
        expected_local: &str,
        overwrite: bool,
    ) -> Result<String>;
    async fn mkdir(&self, browser: &str, path: &str) -> Result<()>;
    async fn create_file(&self, browser: &str, path: &str) -> Result<()>;
    async fn change_permissions(
        &self,
        browser: &str,
        path: &str,
        permissions: u32,
        recursive: bool,
    ) -> Result<()>;
    async fn remove(&self, browser: &str, path: &str) -> Result<()>;
    async fn rename(&self, browser: &str, from: &str, to: &str) -> Result<()>;
    async fn transfer(&self, request: TransferRequest) -> Result<Transfer>;
    async fn observed_upload(
        &self,
        batch_id: String,
        request: TransferRequest,
        progress: super::upload::TransferProgress,
        abort: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<Transfer>;
    async fn is_connected(&self, session_id: &str) -> bool;
    async fn cancel(&self, id: &str) -> Result<()>;
    async fn transfers(&self) -> Result<Vec<Transfer>>;
    async fn shutdown(&self);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_reject_traversal_and_keep_unicode_and_spaces() {
        for path in [
            "relative",
            "/tmp/../etc",
            "/tmp/./x",
            "/tmp/a\\b",
            "/tmp/a\0",
        ] {
            assert!(remote_path(path).is_err(), "{path}");
        }
        assert_eq!(
            child_path("/tmp", "中文 文件.txt").unwrap(),
            "/tmp/中文 文件.txt"
        );
        assert_eq!(child_path("/", ".hidden").unwrap(), "/.hidden");
        for name in ["..", "", "a/b", "a\\b"] {
            assert!(file_name(name).is_err());
        }
    }
}
