use crate::domain::{
    sftp::file_name,
    ssh::{Result, SshError},
    upload::*,
};
use async_trait::async_trait;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

pub struct NativeLocalFiles {
    pub home: PathBuf,
}
pub struct TauriUploadEvents(pub tauri::AppHandle);
impl UploadEvents for TauriUploadEvents {
    fn emit(&self, batch: &UploadBatch) {
        use tauri::Emitter;
        if let Err(error) = self.0.emit("upload://snapshot", batch) {
            tracing::warn!(%error, "Upload snapshot delivery failed");
        }
    }
}
fn text(path: &Path) -> Result<String> {
    let value = path
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| SshError::InvalidInput("本地路径编码无效".into()))?;
    #[cfg(windows)]
    {
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return Ok(format!(r"\\{unc}"));
        }
        if let Some(path) = value.strip_prefix(r"\\?\") {
            return Ok(path.into());
        }
    }
    Ok(value)
}
fn io(error: std::io::Error) -> SshError {
    tracing::warn!(%error, "Local file browsing failed");
    SshError::InvalidInput("无法读取本地路径，请检查路径及权限".into())
}
#[async_trait]
impl LocalFiles for NativeLocalFiles {
    async fn list(&self, path: Option<&str>) -> Result<LocalListing> {
        let path = path.map(Path::new).unwrap_or(&self.home);
        if !path.is_absolute() {
            return Err(SshError::InvalidInput("请输入本地绝对路径".into()));
        }
        let path = tokio::fs::canonicalize(path).await.map_err(io)?;
        let mut entries = tokio::fs::read_dir(&path).await.map_err(io)?;
        let mut files = Vec::new();
        while let Some(entry) = entries.next_entry().await.map_err(io)? {
            let attrs = tokio::fs::symlink_metadata(entry.path())
                .await
                .map_err(io)?;
            let kind = if attrs.file_type().is_symlink() {
                "symlink"
            } else if attrs.is_dir() {
                "directory"
            } else if attrs.is_file() {
                "file"
            } else {
                "special"
            };
            files.push(LocalEntry {
                name: text(Path::new(&entry.file_name()))?,
                path: text(&entry.path())?,
                kind: kind.into(),
                size: attrs.len(),
            });
        }
        files.sort_by(|a, b| {
            (b.kind == "directory")
                .cmp(&(a.kind == "directory"))
                .then_with(|| a.name.cmp(&b.name))
        });
        let mut roots = vec![text(&self.home)?];
        #[cfg(windows)]
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            if tokio::fs::metadata(&drive).await.is_ok() {
                roots.push(drive);
            }
        }
        #[cfg(not(windows))]
        roots.push("/".into());
        Ok(LocalListing {
            path: text(&path)?,
            parent: path.parent().map(text).transpose()?,
            roots,
            files,
        })
    }
    async fn scan(&self, path: &str, abort: Arc<AtomicBool>) -> Result<UploadSource> {
        let root = Path::new(path);
        if !root.is_absolute()
            || root
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(SshError::InvalidInput("请选择有效的本地绝对路径".into()));
        }
        let name = root
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| SshError::InvalidInput("不能上传磁盘根目录".into()))?;
        file_name(name)?;
        let mut source = UploadSource {
            is_directory: false,
            directories: Vec::new(),
            files: Vec::new(),
        };
        let mut pending = vec![(root.to_path_buf(), name.to_owned())];
        while let Some((path, relative)) = pending.pop() {
            if abort.load(Ordering::SeqCst) {
                return Err(SshError::TransferCancelled);
            }
            let attrs = tokio::fs::symlink_metadata(&path).await.map_err(io)?;
            if attrs.file_type().is_symlink() {
                return Err(SshError::InvalidInput(format!(
                    "不支持上传符号链接：{}",
                    path.display()
                )));
            }
            if attrs.is_dir() {
                source.is_directory = true;
                source.directories.push(relative.clone());
                let mut entries = tokio::fs::read_dir(&path).await.map_err(io)?;
                while let Some(entry) = entries.next_entry().await.map_err(io)? {
                    if abort.load(Ordering::SeqCst) {
                        return Err(SshError::TransferCancelled);
                    }
                    let name = text(Path::new(&entry.file_name()))?;
                    file_name(&name)?;
                    pending.push((entry.path(), format!("{relative}/{name}")));
                }
            } else if attrs.is_file() {
                source.files.push(UploadSourceFile {
                    local_path: text(&path)?,
                    relative_path: relative,
                    size: attrs.len(),
                    modified_at: attrs
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|time| time.as_secs()),
                });
            } else {
                return Err(SshError::InvalidInput(format!(
                    "不支持上传特殊文件：{}",
                    path.display()
                )));
            }
        }
        source
            .files
            .sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
        Ok(source)
    }
}
