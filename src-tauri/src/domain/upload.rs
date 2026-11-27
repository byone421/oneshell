use super::{sftp::Transfer, ssh::Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::sync::{atomic::AtomicBool, Arc};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub modified_at: Option<u64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalListing {
    pub path: String,
    pub parent: Option<String>,
    pub files: Vec<LocalEntry>,
}
pub struct UploadSourceFile {
    pub local_path: String,
    pub relative_path: String,
    pub size: u64,
    pub modified_at: Option<u64>,
}
pub struct UploadSource {
    pub is_directory: bool,
    pub directories: Vec<String>,
    pub files: Vec<UploadSourceFile>,
}
#[async_trait]
pub trait LocalFiles: Send + Sync {
    async fn list(&self, path: Option<&str>) -> Result<LocalListing>;
    async fn create(&self, parent: &str, name: &str, is_directory: bool) -> Result<()>;
    async fn read_text(&self, path: &str) -> Result<(String, u64)>;
    async fn write_text(&self, path: &str, content: &str, expected: &str) -> Result<()>;
    async fn rename(&self, path: &str, name: &str) -> Result<()>;
    async fn remove(&self, path: &str) -> Result<()>;
    async fn scan(&self, path: &str, abort: Arc<AtomicBool>) -> Result<UploadSource>;
}
pub trait LocalFileOpener: Send + Sync {
    fn open(&self, path: &str) -> Result<()>;
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadRequest {
    pub session_id: String,
    pub remote_directory: String,
    pub local_paths: Vec<String>,
    #[serde(default)]
    pub overwrite: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadItem {
    pub id: String,
    pub batch_id: String,
    pub root_id: String,
    pub relative_path: String,
    pub remote_path: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub speed: f64,
    pub status: String,
    pub error: Option<String>,
    pub transfer_id: Option<String>,
    pub source: Option<super::sftp::RemoteFile>,
    pub target: Option<super::sftp::RemoteFile>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResolution {
    pub root_id: String,
    pub item_id: String,
    pub action: super::sftp::ConflictAction,
    pub apply_all: bool,
    pub new_name: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadRoot {
    pub id: String,
    pub name: String,
    pub is_directory: bool,
    pub status: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub progress: Option<f64>,
    pub speed: f64,
    pub total_files: usize,
    pub completed_files: usize,
    pub failed_files: usize,
    pub skipped_files: usize,
    pub cancelled_files: usize,
    pub conflicts: usize,
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadBatch {
    pub id: String,
    pub revision: u64,
    pub changed_root_id: Option<String>,
    pub changed_item_id: Option<String>,
    pub session_id: String,
    pub remote_directory: String,
    pub roots: Vec<UploadRoot>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPage {
    pub revision: u64,
    pub total: usize,
    pub items: Vec<UploadItem>,
}
pub trait UploadEvents: Send + Sync {
    fn emit(&self, batch: &UploadBatch);
}
pub type TransferProgress = Arc<dyn Fn(Transfer) + Send + Sync>;
