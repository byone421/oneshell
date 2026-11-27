use crate::domain::{
    sftp::*,
    ssh::{Result, SshError},
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Component, Path},
    sync::{Arc, Mutex},
};

const INLINE_EDIT_LIMIT: u64 = 2 * 1024 * 1024;

fn permission_mode(mode: u32) -> Result<u32> {
    if mode <= 0o777 {
        Ok(mode)
    } else {
        Err(SshError::InvalidInput("权限值须为 000 到 777".into()))
    }
}

fn editable_content(bytes: Vec<u8>) -> EditableFile {
    if bytes.len() as u64 > INLINE_EDIT_LIMIT {
        return EditableFile::TooLarge {
            size: bytes.len() as u64,
        };
    }
    let fingerprint = format!("{:x}", Sha256::digest(&bytes));
    if bytes.contains(&0) {
        return EditableFile::Binary { fingerprint };
    }
    match String::from_utf8(bytes) {
        Ok(content) => EditableFile::Text {
            content,
            fingerprint,
        },
        Err(_) => EditableFile::Binary { fingerprint },
    }
}

#[derive(Clone)]
struct ExternalEditSession {
    browser_id: String,
    remote_path: String,
    local_path: std::path::PathBuf,
    fingerprint: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditInfo {
    pub id: String,
    pub file_name: String,
}

pub struct SftpApplication {
    pub files: Arc<dyn SftpFiles>,
    pub picker: Arc<dyn LocalFilePicker>,
    edit_dir: std::path::PathBuf,
    opener: Arc<dyn ExternalFileOpener>,
    external_edits: Mutex<HashMap<String, ExternalEditSession>>,
}
impl SftpApplication {
    pub fn new(
        files: Arc<dyn SftpFiles>,
        picker: Arc<dyn LocalFilePicker>,
        edit_dir: std::path::PathBuf,
        opener: Arc<dyn ExternalFileOpener>,
    ) -> Self {
        Self {
            files,
            picker,
            edit_dir,
            opener,
            external_edits: Mutex::default(),
        }
    }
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
    pub async fn edit_read(&self, browser: &str, path: &str) -> Result<EditableFile> {
        let path = remote_path(path)?;
        let file = self.files.stat(browser, path).await?;
        if file.file_type != FileType::File {
            return Err(SshError::EditTargetUnavailable);
        }
        if file.size.is_some_and(|size| size > INLINE_EDIT_LIMIT) {
            return Ok(EditableFile::TooLarge {
                size: file.size.unwrap_or_default(),
            });
        }
        Ok(editable_content(self.files.read_file(browser, path).await?))
    }
    pub async fn edit_save(
        &self,
        browser: &str,
        path: &str,
        content: String,
        expected: &str,
        overwrite: bool,
    ) -> Result<String> {
        let path = remote_path(path)?;
        if content.len() as u64 > INLINE_EDIT_LIMIT {
            return Err(SshError::InvalidInput(
                "内置编辑仅支持 2 MiB 以内的文件".into(),
            ));
        }
        self.files
            .write_file(browser, path, content.into_bytes(), expected, overwrite)
            .await
    }
    pub async fn external_edit_open(&self, browser: &str, path: &str) -> Result<ExternalEditInfo> {
        let path = remote_path(path)?;
        let file = self.files.stat(browser, path).await?;
        if file.file_type != FileType::File {
            return Err(SshError::EditTargetUnavailable);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let file_name = path.rsplit('/').next().unwrap_or("remote-file");
        let safe_name: String = file_name
            .chars()
            .filter(|c| !c.is_control() && !"<>:\"|?*/\\".contains(*c))
            .take(160)
            .collect::<String>()
            .trim_end_matches(['.', ' '])
            .to_owned();
        let local_path = self.edit_dir.join(format!(
            "{id}-{}",
            if safe_name.is_empty() {
                "remote-file"
            } else {
                &safe_name
            }
        ));
        let fingerprint = match self
            .files
            .stage_external_file(browser, path, &local_path)
            .await
        {
            Ok(fingerprint) => fingerprint,
            Err(error) => {
                let _ = tokio::fs::remove_file(&local_path).await;
                return Err(error);
            }
        };
        if let Err(error) = self.opener.open(&local_path) {
            let _ = tokio::fs::remove_file(&local_path).await;
            return Err(error);
        }
        self.external_edits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id.clone(),
                ExternalEditSession {
                    browser_id: browser.to_owned(),
                    remote_path: path.to_owned(),
                    local_path,
                    fingerprint,
                },
            );
        Ok(ExternalEditInfo {
            id,
            file_name: file_name.to_owned(),
        })
    }
    pub async fn external_edit_save(&self, id: &str, overwrite: bool) -> Result<String> {
        let edit = self
            .external_edits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
            .ok_or(SshError::InvalidInput("外部编辑会话已失效".into()))?;
        let content_fingerprint = hash_local_file(&edit.local_path).await?;
        if content_fingerprint == edit.fingerprint {
            return Err(SshError::InvalidInput("外部文件尚未修改，无需上传".into()));
        }
        let fingerprint = self
            .files
            .write_file_from_local(
                &edit.browser_id,
                &edit.remote_path,
                &edit.local_path,
                &edit.fingerprint,
                &content_fingerprint,
                overwrite,
            )
            .await?;
        self.external_edits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
        let _ = tokio::fs::remove_file(edit.local_path).await;
        Ok(fingerprint)
    }
    pub async fn external_edit_reload(&self, id: &str) -> Result<ExternalEditInfo> {
        let edit = self
            .external_edits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
            .ok_or(SshError::InvalidInput("外部编辑会话已失效".into()))?;
        let next = self
            .external_edit_open(&edit.browser_id, &edit.remote_path)
            .await?;
        if let Err(error) = self.external_edit_discard(id).await {
            tracing::warn!(%error, "Could not clean the previous external edit copy");
        }
        Ok(next)
    }
    pub async fn external_edit_discard(&self, id: &str) -> Result<()> {
        let edit = {
            self.external_edits
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(id)
        };
        if let Some(edit) = edit {
            match tokio::fs::remove_file(edit.local_path).await {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(error) => {
                    return Err(SshError::InvalidInput(format!(
                        "无法清理编辑临时文件：{error}"
                    )))
                }
            }
        }
        Ok(())
    }
    pub async fn mkdir(&self, browser: &str, path: &str) -> Result<()> {
        self.files.mkdir(browser, remote_path(path)?).await
    }
    pub async fn create_file(&self, browser: &str, path: &str) -> Result<()> {
        self.files.create_file(browser, remote_path(path)?).await
    }
    pub async fn change_permissions(
        &self,
        browser: &str,
        path: &str,
        permissions: u32,
        recursive: bool,
    ) -> Result<()> {
        let path = remote_path(path)?;
        if path.trim_matches('/').is_empty() {
            return Err(SshError::InvalidInput("不能更改根目录权限".into()));
        }
        let permissions = permission_mode(permissions)?;
        let target = self.files.stat(browser, path).await?;
        if !matches!(target.file_type, FileType::File | FileType::Directory) {
            return Err(SshError::InvalidInput(
                "仅支持更改普通文件或目录的权限".into(),
            ));
        }
        if recursive && target.file_type != FileType::Directory {
            return Err(SshError::InvalidInput("递归更改权限仅适用于目录".into()));
        }
        self.files
            .change_permissions(browser, path, permissions, recursive)
            .await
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_edit_accepts_exact_limit_and_rejects_oversize_or_binary_content() {
        assert!(matches!(
            editable_content(vec![b'x'; 2 * 1024 * 1024]),
            EditableFile::Text { .. }
        ));
        assert!(matches!(
            editable_content(vec![b'x'; 2 * 1024 * 1024 + 1]),
            EditableFile::TooLarge { size: 2_097_153 }
        ));
        assert!(matches!(
            editable_content(vec![0xff]),
            EditableFile::Binary { .. }
        ));
        assert!(matches!(
            editable_content(vec![b'x', 0, b'y']),
            EditableFile::Binary { .. }
        ));
    }

    #[test]
    fn permission_modes_only_accept_the_three_rwx_digits() {
        assert_eq!(permission_mode(0o775).unwrap(), 0o775);
        assert!(permission_mode(0o1000).is_err());
    }
}

async fn hash_local_file(path: &Path) -> Result<String> {
    use tokio::io::AsyncReadExt;
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|_| SshError::TransferError)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 65536];
    loop {
        let count = file
            .read(&mut buffer)
            .await
            .map_err(|_| SshError::TransferError)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}
