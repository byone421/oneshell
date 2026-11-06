use crate::domain::{
    sftp::*,
    ssh::{Result, SshError},
};
use std::{
    path::{Component, Path},
    sync::Arc,
};

pub struct SftpApplication {
    pub files: Arc<dyn SftpFiles>,
    pub picker: Arc<dyn LocalFilePicker>,
}
impl SftpApplication {
    pub async fn open(&self, session: &str, browser: &str) -> Result<DirectoryListing> {
        uuid::Uuid::parse_str(browser)
            .map_err(|_| SshError::InvalidInput("文件面板 ID 无效".into()))?;
        self.files.open(session, browser).await
    }
    pub async fn list(&self, browser: &str, path: &str) -> Result<DirectoryListing> {
        self.files.list(browser, remote_path(path)?).await
    }
    pub async fn stat(&self, browser: &str, path: &str) -> Result<RemoteFile> {
        self.files.stat(browser, remote_path(path)?).await
    }
    pub async fn mkdir(&self, browser: &str, path: &str) -> Result<()> {
        self.files.mkdir(browser, remote_path(path)?).await
    }
    pub async fn remove(&self, browser: &str, path: &str, confirmed: bool) -> Result<()> {
        if !confirmed || path.trim_matches('/').is_empty() {
            return Err(SshError::InvalidInput(
                "删除需要明确确认，且不能删除根目录".into(),
            ));
        }
        self.files.remove(browser, remote_path(path)?).await
    }
    pub async fn rename(&self, browser: &str, from: &str, to: &str) -> Result<()> {
        if from.trim_matches('/').is_empty() {
            return Err(SshError::InvalidInput("不能重命名根目录".into()));
        }
        self.files
            .rename(browser, remote_path(from)?, remote_path(to)?)
            .await
    }
    pub async fn pick(&self, direction: Direction, suggested_name: &str) -> Result<Vec<String>> {
        if direction == Direction::Download {
            file_name(suggested_name)?;
        }
        self.picker.pick(direction, suggested_name).await
    }
    pub async fn transfer(&self, request: TransferRequest) -> Result<Transfer> {
        Self::validate_transfer(&request)?;
        self.files.transfer(request).await
    }
    pub async fn inspect_transfer(&self, request: TransferRequest) -> Result<TransferInspection> {
        Self::validate_transfer(&request)?;
        self.files.inspect_transfer(&request).await
    }
    fn validate_transfer(request: &TransferRequest) -> Result<()> {
        remote_path(&request.remote_path)?;
        let path = Path::new(&request.local_path);
        if !path.is_absolute()
            || path.file_name().is_none()
            || path.components().any(|c| matches!(c, Component::ParentDir))
        {
            return Err(SshError::InvalidInput(
                "请选择有效的本地绝对文件路径".into(),
            ));
        }
        Ok(())
    }
}
