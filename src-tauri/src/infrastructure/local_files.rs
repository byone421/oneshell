use crate::domain::{
    sftp::file_name,
    ssh::{Result, SshError},
    terminal::TextFileExporter,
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

pub struct NativeTextFileExporter;

#[async_trait]
impl TextFileExporter for NativeTextFileExporter {
    async fn save(&self, file_name: &str, contents: String) -> Result<bool> {
        let Some(file) = rfd::AsyncFileDialog::new()
            .set_file_name(file_name)
            .add_filter("Text file", &["txt"])
            .save_file()
            .await
        else {
            return Ok(false);
        };
        let path = file.path().to_path_buf();
        tokio::fs::write(&path, contents)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "Text export failed");
                SshError::InvalidInput("无法保存导出文件，请检查路径及权限".into())
            })?;
        Ok(true)
    }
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

fn ignore_missing(result: std::io::Result<()>) -> Result<()> {
    match result {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(io),
    }
}

fn local_destination_error(error: std::io::Error) -> SshError {
    match error.kind() {
        std::io::ErrorKind::AlreadyExists => SshError::InvalidInput("目标名称已存在".into()),
        std::io::ErrorKind::Unsupported => {
            SshError::InvalidInput("此文件系统不支持无覆盖的重命名".into())
        }
        _ => io(error),
    }
}

fn local_name(name: &str) -> Result<&str> {
    file_name(name)?;
    #[cfg(windows)]
    {
        let stem = name.split('.').next().unwrap_or_default().trim_end();
        let upper = stem.to_ascii_uppercase();
        let reserved_port = upper
            .strip_prefix("COM")
            .or_else(|| upper.strip_prefix("LPT"))
            .is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            });
        if name.contains(['<', '>', ':', '"', '|', '?', '*'])
            || name.ends_with(['.', ' '])
            || matches!(
                upper.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || reserved_port
        {
            return Err(SshError::InvalidInput("文件名无效".into()));
        }
    }
    Ok(name)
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
                modified_at: attrs
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|time| time.as_secs()),
            });
        }
        files.sort_by(|a, b| {
            (b.kind == "directory")
                .cmp(&(a.kind == "directory"))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(LocalListing {
            path: text(&path)?,
            parent: path.parent().map(text).transpose()?,
            files,
        })
    }
    async fn create(&self, parent: &str, name: &str, is_directory: bool) -> Result<()> {
        let parent = Path::new(parent);
        if !parent.is_absolute() {
            return Err(SshError::InvalidInput("本地路径无效".into()));
        }
        let path = parent.join(local_name(name)?);
        let result = if is_directory {
            tokio::fs::create_dir(path).await
        } else {
            tokio::fs::File::create_new(path).await.map(drop)
        };
        result.map_err(local_destination_error)
    }
    async fn read_text(&self, path: &str) -> Result<(String, u64)> {
        let path = Path::new(path);
        if !path.is_absolute() {
            return Err(SshError::InvalidInput("请输入本地绝对路径".into()));
        }
        let attrs = tokio::fs::symlink_metadata(path).await.map_err(io)?;
        if !attrs.is_file() || attrs.file_type().is_symlink() {
            return Err(SshError::InvalidInput("只能编辑普通文件".into()));
        }
        if attrs.len() > 2 * 1024 * 1024 {
            return Err(SshError::InvalidInput(
                "文件超过内置编辑器的 2 MiB 限制".into(),
            ));
        }
        let bytes = tokio::fs::read(path).await.map_err(io)?;
        let size = bytes.len() as u64;
        if size > 2 * 1024 * 1024 {
            return Err(SshError::InvalidInput(
                "文件超过内置编辑器的 2 MiB 限制".into(),
            ));
        }
        if bytes.contains(&0) {
            return Err(SshError::InvalidInput("该文件包含二进制数据".into()));
        }
        let content = String::from_utf8(bytes)
            .map_err(|_| SshError::InvalidInput("该文件不是 UTF-8 文本".into()))?;
        Ok((content, size))
    }
    async fn write_text(&self, path: &str, content: &str, expected: &str) -> Result<()> {
        if content.len() > 2 * 1024 * 1024 {
            return Err(SshError::InvalidInput(
                "文件超过内置编辑器的 2 MiB 限制".into(),
            ));
        }
        let path = Path::new(path);
        let attrs = tokio::fs::symlink_metadata(path).await.map_err(io)?;
        if !attrs.is_file() || attrs.file_type().is_symlink() {
            return Err(SshError::InvalidInput("只能保存到普通文件".into()));
        }
        if self
            .read_text(
                path.to_str()
                    .ok_or_else(|| SshError::InvalidInput("本地路径编码无效".into()))?,
            )
            .await?
            .0
            != expected
        {
            return Err(SshError::InvalidInput(
                "本地文件已被修改，请关闭编辑器并重新打开".into(),
            ));
        }
        tokio::fs::write(path, content).await.map_err(io)
    }
    async fn rename(&self, path: &str, name: &str) -> Result<()> {
        local_name(name)?;
        let source = Path::new(path);
        if !source.is_absolute() {
            return Err(SshError::InvalidInput("本地路径无效".into()));
        }
        let target = source
            .parent()
            .ok_or_else(|| SshError::InvalidInput("不能重命名磁盘根目录".into()))?
            .join(name);
        if target == source {
            return tokio::fs::symlink_metadata(source)
                .await
                .map(drop)
                .map_err(io);
        }
        let source = source.to_path_buf();
        tokio::task::spawn_blocking(move || renamore::rename_exclusive(source, target))
            .await
            .map_err(std::io::Error::other)
            .map_err(io)?
            .map_err(local_destination_error)
    }
    async fn remove(&self, path: &str) -> Result<()> {
        let path = Path::new(path);
        if !path.is_absolute() {
            return Err(SshError::InvalidInput("本地路径无效".into()));
        }
        if path.file_name().is_none() {
            return Err(SshError::InvalidInput("不能删除磁盘根目录".into()));
        }
        let file_type = match tokio::fs::symlink_metadata(path).await {
            Ok(attrs) => attrs.file_type(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io(error)),
        };
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileTypeExt;
            if file_type.is_symlink_dir() {
                return ignore_missing(tokio::fs::remove_dir(path).await);
            }
        }
        let result = if file_type.is_dir() {
            tokio::fs::remove_dir_all(path).await
        } else {
            tokio::fs::remove_file(path).await
        };
        ignore_missing(result)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_create_keeps_existing_items_and_rejects_invalid_names() {
        let temp = tempfile::tempdir().unwrap();
        let filesystem = NativeLocalFiles {
            home: temp.path().to_owned(),
        };
        let parent = temp.path().to_str().unwrap();
        filesystem
            .create(parent, "新文件.txt", false)
            .await
            .unwrap();
        let file = temp.path().join("新文件.txt");
        assert_eq!(tokio::fs::metadata(&file).await.unwrap().len(), 0);
        tokio::fs::write(&file, "keep").await.unwrap();
        assert!(filesystem
            .create(parent, "新文件.txt", false)
            .await
            .is_err());
        assert_eq!(tokio::fs::read_to_string(&file).await.unwrap(), "keep");

        filesystem.create(parent, "新目录", true).await.unwrap();
        assert!(temp.path().join("新目录").is_dir());
        assert!(filesystem.create(parent, "新目录", true).await.is_err());
        let other = temp.path().join("other.txt");
        tokio::fs::write(&other, "other").await.unwrap();
        assert!(filesystem
            .rename(file.to_str().unwrap(), "other.txt")
            .await
            .is_err());
        assert_eq!(tokio::fs::read_to_string(other).await.unwrap(), "other");
        assert_eq!(tokio::fs::read_to_string(file).await.unwrap(), "keep");
        assert!(filesystem
            .create(parent, "../outside", false)
            .await
            .is_err());
        assert!(filesystem
            .create("relative", "file.txt", false)
            .await
            .is_err());
        #[cfg(windows)]
        for name in ["other.txt:stream", "NUL.txt", "name."] {
            assert!(filesystem.create(parent, name, false).await.is_err());
        }
    }

    #[tokio::test]
    async fn unicode_paths_support_listing_scanning_and_rename() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("OneShell 中文 空格");
        let folder = home.join("上传 目录");
        tokio::fs::create_dir_all(&folder).await.unwrap();
        let file = folder.join("你好 world.txt");
        tokio::fs::write(&file, "中文内容").await.unwrap();
        let filesystem = NativeLocalFiles { home };
        let listing = filesystem.list(None).await.unwrap();
        assert_eq!(listing.files[0].name, "上传 目录");
        let listing = filesystem.list(Some(&listing.files[0].path)).await.unwrap();
        assert_eq!(listing.files[0].name, "你好 world.txt");
        assert_eq!(
            Path::new(listing.parent.as_ref().unwrap()),
            Path::new(&text(&tokio::fs::canonicalize(&filesystem.home).await.unwrap()).unwrap())
        );
        let source = filesystem
            .scan(folder.to_str().unwrap(), Arc::new(AtomicBool::new(false)))
            .await
            .unwrap();
        assert_eq!(source.files[0].relative_path, "上传 目录/你好 world.txt");
        assert_eq!(
            filesystem
                .read_text(&source.files[0].local_path)
                .await
                .unwrap()
                .0,
            "中文内容"
        );
        filesystem
            .rename(file.to_str().unwrap(), "重命名 file.txt")
            .await
            .unwrap();
        let renamed = folder.join("重命名 file.txt");
        assert!(renamed.is_file());
        filesystem.remove(renamed.to_str().unwrap()).await.unwrap();
        assert!(!renamed.exists());
        filesystem.remove(renamed.to_str().unwrap()).await.unwrap();
        assert!(filesystem.list(Some("relative/path")).await.is_err());
    }

    #[tokio::test]
    async fn local_text_edit_limit_and_file_actions() {
        let temp = tempfile::tempdir().unwrap();
        let filesystem = NativeLocalFiles {
            home: temp.path().to_owned(),
        };
        let file = temp.path().join("note.txt");
        tokio::fs::write(&file, "original").await.unwrap();
        filesystem
            .write_text(file.to_str().unwrap(), "updated", "original")
            .await
            .unwrap();
        assert_eq!(
            filesystem
                .read_text(file.to_str().unwrap())
                .await
                .unwrap()
                .0,
            "updated"
        );
        assert!(filesystem
            .write_text(file.to_str().unwrap(), "stale", "original")
            .await
            .is_err());
        tokio::fs::write(&file, vec![b'a'; 2 * 1024 * 1024])
            .await
            .unwrap();
        assert_eq!(
            filesystem
                .read_text(file.to_str().unwrap())
                .await
                .unwrap()
                .1,
            2 * 1024 * 1024
        );
        tokio::fs::write(&file, vec![b'a'; 2 * 1024 * 1024 + 1])
            .await
            .unwrap();
        assert!(filesystem.read_text(file.to_str().unwrap()).await.is_err());
        filesystem
            .rename(file.to_str().unwrap(), "renamed.txt")
            .await
            .unwrap();
        let renamed = temp.path().join("renamed.txt");
        assert!(renamed.exists());
        filesystem.remove(renamed.to_str().unwrap()).await.unwrap();
        assert!(!renamed.exists());
    }
}
