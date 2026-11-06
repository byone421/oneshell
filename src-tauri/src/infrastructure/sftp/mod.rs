#[cfg(test)]
mod tests;
mod transfer;
#[cfg(test)]
mod upload_tests;

use crate::{
    domain::{sftp::*, ssh::*},
    infrastructure::ssh::{session::now, session_manager::SessionManager},
};
use async_trait::async_trait;
use russh_sftp::{
    client::{error::Error, RawSftpSession},
    protocol::{FileAttributes, Packet, StatusCode},
};
use std::{collections::HashMap, future::Future, sync::Arc, time::Duration};
use tokio::sync::{Mutex, RwLock, Semaphore};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

pub(super) fn sftp_error(error: Error) -> SshError {
    tracing::warn!(%error, "SFTP request failed");
    SshError::SftpError
}
pub(super) fn missing(error: &Error) -> bool {
    matches!(error, Error::Status(s) if s.status_code == StatusCode::NoSuchFile)
}
pub(super) struct Remote {
    client: RawSftpSession,
    posix_rename: bool,
    cancel: CancellationToken,
}
struct OpeningChannel {
    channel: Option<russh::Channel<russh::client::Msg>>,
    tasks: TaskTracker,
}
impl Drop for OpeningChannel {
    fn drop(&mut self) {
        if let Some(channel) = self.channel.take() {
            self.tasks.spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
            });
        }
    }
}
impl Drop for Remote {
    fn drop(&mut self) {
        let _ = self.client.close_session();
    }
}
impl Remote {
    async fn call<T>(&self, future: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(30), future) => result.unwrap_or(Err(SshError::ConnectionTimeout)),
        }
    }
    async fn exists(&self, path: &str) -> Result<Option<FileAttributes>> {
        match self.client.lstat(path).await {
            Ok(attrs) => Ok(Some(attrs.attrs)),
            Err(error) if missing(&error) => Ok(None),
            Err(error) => Err(sftp_error(error)),
        }
    }
    async fn listing(&self, path: &str) -> Result<DirectoryListing> {
        let canonical = self
            .client
            .realpath(path)
            .await
            .map_err(sftp_error)?
            .files
            .first()
            .ok_or(SshError::SftpError)?
            .filename
            .clone();
        remote_path(&canonical)?;
        let handle = self
            .client
            .opendir(canonical.clone())
            .await
            .map_err(sftp_error)?
            .handle;
        let result = async {
            let mut files = Vec::new();
            loop {
                match self.client.readdir(&handle).await {
                    Ok(entries) => {
                        for file in entries.files {
                            if file.filename == "." || file.filename == ".." {
                                continue;
                            }
                            let path = child_path(&canonical, &file.filename)?;
                            files.push(remote_file(path, file.attrs));
                        }
                    }
                    Err(Error::Status(s)) if s.status_code == StatusCode::Eof => break,
                    Err(error) => return Err(sftp_error(error)),
                }
            }
            files.sort_by(|a, b| {
                b.is_directory
                    .cmp(&a.is_directory)
                    .then_with(|| a.name.cmp(&b.name))
            });
            Ok(DirectoryListing {
                path: canonical,
                files,
            })
        }
        .await;
        let closed = self.client.close(handle).await.map_err(sftp_error);
        let listing = result?;
        closed?;
        Ok(listing)
    }
    async fn commit(&self, from: &str, to: &str, overwrite: bool) -> Result<()> {
        let existing = self.exists(to).await?;
        if existing.is_some() && !overwrite {
            return Err(SshError::FileExists);
        }
        if overwrite && existing.is_some() {
            if !self.posix_rename {
                return Err(SshError::InvalidInput(
                    "服务器不支持原子覆盖，请使用新文件名".into(),
                ));
            }
            // OpenSSH extension payload consists of two SSH length-prefixed strings.
            let mut data = Vec::new();
            for path in [from, to] {
                data.extend_from_slice(&(path.len() as u32).to_be_bytes());
                data.extend_from_slice(path.as_bytes());
            }
            match self
                .client
                .extended("posix-rename@openssh.com", data)
                .await
                .map_err(sftp_error)?
            {
                Packet::Status(s) if s.status_code == StatusCode::Ok => Ok(()),
                _ => Err(SshError::SftpError),
            }
        } else {
            self.client.rename(from, to).await.map_err(sftp_error)?;
            Ok(())
        }
    }
}
fn remote_file(path: String, attrs: FileAttributes) -> RemoteFile {
    // Mask the file-type bits exactly; FIFO/socket modes must not appear as directories.
    let file_type = match attrs.permissions.unwrap_or(0) & 0o170000 {
        0o040000 => FileType::Directory,
        0o100000 => FileType::File,
        0o120000 => FileType::Symlink,
        _ => FileType::Unknown,
    };
    RemoteFile {
        name: path.rsplit('/').next().unwrap_or("").into(),
        path,
        is_directory: file_type == FileType::Directory,
        file_type,
        size: attrs.size,
        permissions: attrs.permissions,
        modified_at: attrs.mtime.map(u64::from),
    }
}

#[derive(Clone)]
pub struct SftpManager {
    sessions: Arc<SessionManager>,
    browsers: Arc<RwLock<HashMap<String, Arc<Remote>>>>,
    transfers: Arc<RwLock<HashMap<String, Arc<transfer::Task>>>>,
    slots: Arc<Semaphore>,
    queue_slots: Arc<Semaphore>,
    open_slots: Arc<Semaphore>,
    tasks: TaskTracker,
    cancel: CancellationToken,
    history: Arc<dyn TransferHistory>,
    events: Arc<dyn TransferEvents>,
}
impl SftpManager {
    pub fn new(
        sessions: Arc<SessionManager>,
        history: Arc<dyn TransferHistory>,
        events: Arc<dyn TransferEvents>,
    ) -> Self {
        Self {
            sessions,
            browsers: Arc::default(),
            transfers: Arc::default(),
            slots: Arc::new(Semaphore::new(3)),
            queue_slots: Arc::new(Semaphore::new(100)),
            open_slots: Arc::new(Semaphore::new(16)),
            tasks: TaskTracker::new(),
            cancel: CancellationToken::new(),
            history,
            events,
        }
    }
    async fn connect(&self, session_id: &str, cancel: CancellationToken) -> Result<Remote> {
        let session = self.sessions.entry(session_id).await?;
        let handle = {
            let inner = session.inner.lock().await;
            if inner.info.status != SshConnectionStatus::Connected || session.cancel.is_cancelled()
            {
                return Err(SshError::SessionClosed);
            }
            inner.handle.clone().ok_or(SshError::SessionClosed)?
        };
        // Track OPEN through late confirmation so cancellation cannot leak an SSH channel.
        let permit = self.open_slots.clone().try_acquire_owned().map_err(|_| {
            SshError::InvalidInput("等待服务器确认的 SFTP 通道过多，请稍后重试".into())
        })?;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let shutdown = self.cancel.clone();
        let disconnected = session.cancel.clone();
        let tasks = self.tasks.clone();
        self.tasks.spawn(async move {
            let _permit = permit;
            let opened = tokio::select! {
                _ = shutdown.cancelled() => return,
                _ = disconnected.cancelled() => return,
                result = handle.channel_open_session() => result.map(|channel| OpeningChannel { channel: Some(channel), tasks }).map_err(|_| SshError::SftpError),
            };
            // The guard also closes a queued reply if the receiver cancels after send succeeds.
            let _ = sender.send(opened);
        });
        let mut opening = tokio::select! {
            _ = self.cancel.cancelled() => return Err(SshError::SessionClosed),
            _ = cancel.cancelled() => return Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(15), receiver) => result.map_err(|_| SshError::ConnectionTimeout)?.map_err(|_| SshError::SessionClosed)??,
        };
        let channel = opening.channel.as_mut().ok_or(SshError::InternalError)?;
        let setup = async {
            channel
                .request_subsystem(true, "sftp")
                .await
                .map_err(|_| SshError::SftpError)?;
            loop {
                match channel.wait().await {
                    Some(russh::ChannelMsg::Success) => break,
                    Some(
                        russh::ChannelMsg::Failure
                        | russh::ChannelMsg::Close
                        | russh::ChannelMsg::Eof,
                    )
                    | None => return Err(SshError::SftpError),
                    _ => (),
                }
            }
            Ok(())
        };
        let result = tokio::select! {
            _ = self.cancel.cancelled() => Err(SshError::SessionClosed),
            _ = cancel.cancelled() => Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(15), setup) => result.unwrap_or(Err(SshError::ConnectionTimeout)),
        };
        if let Err(error) = result {
            let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
            return Err(error);
        }
        let mut remote = Remote {
            client: RawSftpSession::new(
                opening
                    .channel
                    .take()
                    .ok_or(SshError::InternalError)?
                    .into_stream(),
            ),
            posix_rename: false,
            cancel,
        };
        let version = remote
            .call(async { remote.client.init().await.map_err(sftp_error) })
            .await?;
        remote.posix_rename = version
            .extensions
            .get("posix-rename@openssh.com")
            .is_some_and(|v| v == "1");
        Ok(remote)
    }
    async fn browser(&self, id: &str) -> Result<Arc<Remote>> {
        self.browsers
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or(SshError::SessionClosed)
    }
}
#[async_trait]
impl SftpFiles for SftpManager {
    async fn inspect_transfer(&self, request: &TransferRequest) -> Result<TransferInspection> {
        let _task = self.tasks.token();
        let session = self.sessions.entry(&request.session_id).await?;
        let remote = self
            .connect(&request.session_id, session.cancel.child_token())
            .await?;
        remote
            .call(async {
                let remote_file = remote
                    .exists(&request.remote_path)
                    .await?
                    .map(|attrs| remote_file(request.remote_path.clone(), attrs));
                let local_file = match tokio::fs::symlink_metadata(&request.local_path).await {
                    Ok(attrs) => Some(RemoteFile {
                        name: std::path::Path::new(&request.local_path)
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into(),
                        path: request.local_path.clone(),
                        file_type: if attrs.file_type().is_symlink() {
                            FileType::Symlink
                        } else if attrs.is_file() {
                            FileType::File
                        } else if attrs.is_dir() {
                            FileType::Directory
                        } else {
                            FileType::Unknown
                        },
                        size: Some(attrs.len()),
                        permissions: None,
                        modified_at: attrs
                            .modified()
                            .ok()
                            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|time| time.as_secs()),
                        is_directory: attrs.is_dir(),
                    }),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                    Err(error) => return Err(transfer::io_error(error)),
                };
                let (source, target) = if request.direction == Direction::Upload {
                    (local_file, remote_file)
                } else {
                    (remote_file, local_file)
                };
                Ok(TransferInspection {
                    source: source.ok_or(SshError::TransferError)?,
                    target,
                })
            })
            .await
    }
    async fn open(&self, session_id: &str, id: &str) -> Result<DirectoryListing> {
        let _task = self.tasks.token();
        if self.cancel.is_cancelled() {
            return Err(SshError::SessionClosed);
        }
        let session = self.sessions.entry(session_id).await?;
        let remote = Arc::new(
            self.connect(session_id, session.cancel.child_token())
                .await?,
        );
        let listing = remote.call(remote.listing(".")).await?;
        let mut browsers = self.browsers.write().await;
        if self.cancel.is_cancelled() || browsers.contains_key(id) {
            return Err(SshError::SftpError);
        }
        browsers.insert(id.into(), remote.clone());
        drop(browsers);
        let browsers = self.browsers.clone();
        let id = id.to_string();
        let stop = self.cancel.clone();
        self.tasks.spawn(async move {
            tokio::select! { _ = remote.cancel.cancelled() => (), _ = stop.cancelled() => () }
            let _ = remote.client.close_session();
            browsers.write().await.remove(&id);
        });
        Ok(listing)
    }
    async fn close(&self, id: &str) -> Result<()> {
        if let Some(remote) = self.browsers.write().await.remove(id) {
            remote.cancel.cancel();
            let _ = remote.client.close_session();
        }
        Ok(())
    }
    async fn list(&self, id: &str, path: &str) -> Result<DirectoryListing> {
        let remote = self.browser(id).await?;
        remote.call(remote.listing(path)).await
    }
    async fn stat(&self, id: &str, path: &str) -> Result<RemoteFile> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                Ok(remote_file(
                    path.into(),
                    remote.client.lstat(path).await.map_err(sftp_error)?.attrs,
                ))
            })
            .await
    }
    async fn mkdir(&self, id: &str, path: &str) -> Result<()> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                remote
                    .client
                    .mkdir(path, FileAttributes::empty())
                    .await
                    .map_err(sftp_error)?;
                Ok(())
            })
            .await
    }
    async fn remove(&self, id: &str, path: &str) -> Result<()> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                let attrs = remote.client.lstat(path).await.map_err(sftp_error)?.attrs;
                if attrs.permissions.unwrap_or(0) & 0o170000 == 0o040000 {
                    remote.client.rmdir(path).await
                } else {
                    remote.client.remove(path).await
                }
                .map_err(sftp_error)?;
                Ok(())
            })
            .await
    }
    async fn rename(&self, id: &str, from: &str, to: &str) -> Result<()> {
        let remote = self.browser(id).await?;
        remote.call(remote.commit(from, to, false)).await
    }
    async fn transfer(&self, request: TransferRequest) -> Result<Transfer> {
        self.start_transfer(request).await
    }
    async fn observed_upload(
        &self,
        batch_id: String,
        request: TransferRequest,
        progress: crate::domain::upload::TransferProgress,
        abort: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<Transfer> {
        self.observe_upload(batch_id, request, progress, abort)
            .await
    }
    async fn is_connected(&self, session_id: &str) -> bool {
        match self.sessions.entry(session_id).await {
            Ok(session) => {
                session.inner.lock().await.info.status == SshConnectionStatus::Connected
                    && !session.cancel.is_cancelled()
            }
            Err(_) => false,
        }
    }
    async fn cancel(&self, id: &str) -> Result<()> {
        if let Some(task) = self.transfers.read().await.get(id) {
            task.cancel.cancel();
        }
        Ok(())
    }
    async fn transfers(&self) -> Result<Vec<Transfer>> {
        let mut transfers = self.history.list_transfers().await?;
        let active: Vec<_> = self.transfers.read().await.values().cloned().collect();
        for task in active {
            let info = task.info.lock().await.clone();
            transfers.retain(|t| t.transfer_id != info.transfer_id);
            transfers.push(info);
        }
        transfers.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(transfers)
    }
    async fn shutdown(&self) {
        self.cancel.cancel();
        let active: Vec<_> = self.transfers.read().await.values().cloned().collect();
        for task in active {
            task.cancel.cancel();
        }
        self.tasks.close();
        self.tasks.wait().await;
    }
}

pub struct NativeFilePicker;
#[async_trait]
impl LocalFilePicker for NativeFilePicker {
    async fn pick(&self, direction: Direction, name: &str) -> Result<Vec<String>> {
        let dialog = rfd::AsyncFileDialog::new().set_file_name(name);
        let files = match direction {
            Direction::Upload => dialog.pick_files().await.unwrap_or_default(),
            Direction::Download => dialog.save_file().await.into_iter().collect(),
        };
        files
            .into_iter()
            .map(|f| {
                f.path()
                    .to_str()
                    .map(str::to_owned)
                    .ok_or_else(|| SshError::InvalidInput("本地路径编码无效".into()))
            })
            .collect()
    }
}
pub struct TauriTransferEvents(pub tauri::AppHandle);
impl TransferEvents for TauriTransferEvents {
    fn emit(&self, event: &str, transfer: &Transfer) {
        use tauri::Emitter;
        if let Err(error) = self.0.emit(event, transfer) {
            tracing::warn!(%error, "Transfer event delivery failed");
        }
    }
}
