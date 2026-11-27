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
    protocol::{FileAttributes, OpenFlags, Packet, StatusCode},
};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, future::Future, path::Path, sync::Arc, time::Duration};
use tokio::sync::{Mutex, RwLock, Semaphore};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

pub(super) fn sftp_error(error: Error) -> SshError {
    tracing::warn!(kind = ?std::mem::discriminant(&error), "SFTP request failed");
    SshError::SftpError
}
pub(super) fn missing(error: &Error) -> bool {
    matches!(error, Error::Status(s) if s.status_code == StatusCode::NoSuchFile)
}
pub(super) struct Remote {
    client: RawSftpSession,
    posix_rename: bool,
    cancel: CancellationToken,
    session_id: String,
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
fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
async fn remove_tree(remote: &Remote, root: &str) -> Result<()> {
    let mut pending = vec![(root.to_owned(), false)];
    while let Some((path, remove_directory)) = pending.pop() {
        let attrs = remote.client.lstat(&path).await.map_err(sftp_error)?.attrs;
        if attrs.permissions.unwrap_or(0) & 0o170000 == 0o040000 && !remove_directory {
            let handle = remote
                .client
                .opendir(path.clone())
                .await
                .map_err(sftp_error)?
                .handle;
            let children = async {
                let mut children = Vec::new();
                loop {
                    match remote.client.readdir(&handle).await {
                        Ok(entries) => {
                            for entry in entries.files {
                                if entry.filename != "." && entry.filename != ".." {
                                    children.push(child_path(&path, &entry.filename)?);
                                }
                            }
                        }
                        Err(Error::Status(status)) if status.status_code == StatusCode::Eof => {
                            break
                        }
                        Err(error) => return Err(sftp_error(error)),
                    }
                }
                Ok(children)
            }
            .await;
            let closed = remote.client.close(handle).await.map_err(sftp_error);
            let children = children?;
            closed?;
            pending.push((path, true));
            pending.extend(children.into_iter().rev().map(|child| (child, false)));
        } else if attrs.permissions.unwrap_or(0) & 0o170000 == 0o040000 {
            remote.client.rmdir(&path).await.map_err(sftp_error)?;
        } else {
            // lstat keeps symlinks and special files from being followed during recursive removal.
            remote.client.remove(&path).await.map_err(sftp_error)?;
        }
    }
    Ok(())
}
async fn change_permissions_tree(
    remote: &Remote,
    root: &str,
    permissions: u32,
    recursive: bool,
) -> Result<()> {
    let mut pending = vec![(root.to_owned(), false)];
    while let Some((path, process_directory)) = pending.pop() {
        let attrs = remote.client.lstat(&path).await.map_err(sftp_error)?.attrs;
        let mode = attrs.permissions.unwrap_or(0);
        let file_type = mode & 0o170000;
        if file_type == 0o120000 || !matches!(file_type, 0o040000 | 0o100000) {
            continue;
        }
        if file_type == 0o040000 && recursive && !process_directory {
            let handle = remote
                .client
                .opendir(path.clone())
                .await
                .map_err(sftp_error)?
                .handle;
            let children = async {
                let mut children = Vec::new();
                loop {
                    match remote.client.readdir(&handle).await {
                        Ok(entries) => {
                            for entry in entries.files {
                                if entry.filename != "." && entry.filename != ".." {
                                    children.push(child_path(&path, &entry.filename)?);
                                }
                            }
                        }
                        Err(Error::Status(status)) if status.status_code == StatusCode::Eof => {
                            break
                        }
                        Err(error) => return Err(sftp_error(error)),
                    }
                }
                Ok(children)
            }
            .await;
            let closed = remote.client.close(handle).await.map_err(sftp_error);
            let children = children?;
            closed?;
            pending.push((path, true));
            pending.extend(children.into_iter().rev().map(|child| (child, false)));
        } else {
            let mut updated = FileAttributes::empty();
            updated.permissions = Some((mode & !0o777) | permissions);
            remote
                .client
                .setstat(&path, updated)
                .await
                .map_err(sftp_error)?;
        }
    }
    Ok(())
}
async fn editable_target(remote: &Remote, path: &str) -> Result<FileAttributes> {
    let attrs = match remote.client.lstat(path).await {
        Ok(attrs) => attrs.attrs,
        Err(error) if missing(&error) => return Err(SshError::EditTargetUnavailable),
        Err(error) => return Err(sftp_error(error)),
    };
    if attrs.permissions.unwrap_or(0) & 0o170000 != 0o100000 {
        return Err(SshError::EditTargetUnavailable);
    }
    Ok(attrs)
}
async fn remote_fingerprint(remote: &Remote, path: &str) -> Result<String> {
    let handle = remote
        .client
        .open(path, OpenFlags::READ, FileAttributes::empty())
        .await
        .map_err(sftp_error)?
        .handle;
    let result = async {
        let mut hasher = Sha256::new();
        let mut offset = 0;
        loop {
            match remote.client.read(&handle, offset, 65536).await {
                Ok(data) if !data.data.is_empty() => {
                    offset += data.data.len() as u64;
                    hasher.update(data.data);
                }
                Err(Error::Status(status)) if status.status_code == StatusCode::Eof => break,
                Err(error) => return Err(sftp_error(error)),
                _ => return Err(SshError::SftpError),
            }
        }
        Ok(format!("{:x}", hasher.finalize()))
    }
    .await;
    let closed = remote.client.close(handle).await.map_err(sftp_error);
    let value = result?;
    closed?;
    Ok(value)
}
async fn finish_edit_write(
    remote: &Remote,
    temp: &str,
    path: &str,
    handle: &str,
    permissions: Option<u32>,
    expected: &str,
    overwrite: bool,
    content_fingerprint: String,
) -> Result<String> {
    let result = async {
        if let Some(mode) = permissions {
            let mut attrs = FileAttributes::empty();
            attrs.permissions = Some(mode);
            remote
                .client
                .fsetstat(handle, attrs)
                .await
                .map_err(sftp_error)?;
        }
        remote
            .client
            .close(handle.to_owned())
            .await
            .map_err(sftp_error)?;
        editable_target(remote, path).await?;
        if !overwrite && remote_fingerprint(remote, path).await? != expected {
            return Err(SshError::FileChanged);
        }
        remote.commit(temp, path, true).await
    }
    .await;
    if result.is_err() {
        let _ = remote.client.close(handle.to_owned()).await;
        let _ = remote.client.remove(temp).await;
    }
    result?;
    Ok(content_fingerprint)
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
        owner_id: attrs.uid,
        owner_name: None,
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
    owner_names: Arc<Mutex<HashMap<(String, u32), String>>>,
}

// The visible queue belongs to the live connection; the audit history is persisted separately.
pub struct SessionTransferHistory {
    sessions: Arc<SessionManager>,
    persistent: Arc<dyn TransferHistory>,
    entries: Mutex<HashMap<String, (CancellationToken, HashMap<String, Transfer>)>>,
}
impl SessionTransferHistory {
    pub fn new(sessions: Arc<SessionManager>, persistent: Arc<dyn TransferHistory>) -> Self {
        Self {
            sessions,
            persistent,
            entries: Mutex::default(),
        }
    }
}
#[async_trait]
impl TransferHistory for SessionTransferHistory {
    async fn save_transfer(&self, transfer: &Transfer) -> Result<()> {
        // Persist the terminal outcome even if the SSH connection has just disappeared.
        self.persistent.save_transfer(transfer).await?;
        let Ok(session) = self.sessions.entry(&transfer.session_id).await else {
            return Ok(()); // The audit row is already durable; the expired live cache is optional.
        };
        let mut entries = self.entries.lock().await;
        entries.retain(|_, (cancel, _)| !cancel.is_cancelled());
        if !session.cancel.is_cancelled() {
            entries
                .entry(transfer.session_id.clone())
                .or_insert_with(|| (session.cancel.clone(), HashMap::new()))
                .1
                .insert(transfer.transfer_id.clone(), transfer.clone());
            if let Some((_, transfers)) = entries.get_mut(&transfer.session_id) {
                let mut closed: Vec<_> = transfers
                    .values()
                    .filter(|t| {
                        !matches!(t.status, TransferStatus::Queued | TransferStatus::Running)
                    })
                    .map(|t| (t.updated_at, t.transfer_id.clone()))
                    .collect();
                closed.sort();
                let remove_count = closed.len().saturating_sub(200);
                for (_, id) in closed.into_iter().take(remove_count) {
                    transfers.remove(&id);
                }
            }
        }
        Ok(())
    }
    async fn list_transfers(&self) -> Result<Vec<Transfer>> {
        let mut entries = self.entries.lock().await;
        entries.retain(|_, (cancel, _)| !cancel.is_cancelled());
        Ok(entries
            .values()
            .flat_map(|(_, transfers)| transfers.values().cloned())
            .collect())
    }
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
            owner_names: Arc::default(),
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
            session_id: session_id.to_owned(),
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
    async fn enrich_owners(
        &self,
        mut listing: DirectoryListing,
        session_id: &str,
    ) -> DirectoryListing {
        let ids: Vec<_> = listing
            .files
            .iter()
            .filter_map(|file| file.owner_id)
            .collect();
        let names = self.resolve_owner_names(session_id, &ids).await;
        for file in &mut listing.files {
            file.owner_name = file.owner_id.and_then(|id| names.get(&id).cloned());
        }
        listing
    }
    async fn resolve_owner_names(&self, session_id: &str, ids: &[u32]) -> HashMap<u32, String> {
        let mut requested: Vec<_> = ids.iter().copied().collect();
        requested.sort_unstable();
        requested.dedup();
        let cached = self.owner_names.lock().await;
        let mut names: HashMap<_, _> = requested
            .iter()
            .filter_map(|id| {
                cached
                    .get(&(session_id.into(), *id))
                    .map(|name| (*id, name.clone()))
            })
            .collect();
        drop(cached);
        let missing: Vec<_> = requested
            .into_iter()
            .filter(|id| !names.contains_key(id))
            .collect();
        if missing.is_empty() {
            return names;
        }
        let Ok(session) = self.sessions.entry(session_id).await else {
            return names;
        };
        let handle = {
            let inner = session.inner.lock().await;
            if inner.info.status != SshConnectionStatus::Connected {
                return names;
            }
            let Some(handle) = inner.handle.clone() else {
                return names;
            };
            handle
        };
        // Only validated numeric SFTP attributes are interpolated into this read-only lookup.
        let command = format!(
            "getent passwd {}",
            missing
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(" ")
        );
        let lookup = async {
            let mut channel = handle
                .channel_open_session()
                .await
                .map_err(|_| SshError::SftpError)?;
            channel
                .exec(true, command)
                .await
                .map_err(|_| SshError::SftpError)?;
            let mut output = Vec::new();
            while let Some(message) = channel.wait().await {
                match message {
                    russh::ChannelMsg::Data { data } => {
                        if output.len() + data.len() > 1024 * 1024 {
                            return Err(SshError::SftpError);
                        }
                        output.extend_from_slice(&data);
                    }
                    russh::ChannelMsg::Close => break,
                    russh::ChannelMsg::Failure | russh::ChannelMsg::ExitSignal { .. } => {
                        return Err(SshError::SftpError)
                    }
                    _ => (),
                }
            }
            Ok(output)
        };
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), lookup).await else {
            return names;
        };
        let resolved = parse_owner_names(&output, &missing);
        let mut cached = self.owner_names.lock().await;
        for (id, name) in &resolved {
            cached.insert((session_id.into(), *id), name.clone());
        }
        names.extend(resolved);
        names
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
                        owner_id: None,
                        owner_name: None,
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
        let listing = self
            .enrich_owners(remote.call(remote.listing(".")).await?, &remote.session_id)
            .await;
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
        let listing = remote.call(remote.listing(path)).await?;
        Ok(self.enrich_owners(listing, &remote.session_id).await)
    }
    async fn stat(&self, id: &str, path: &str) -> Result<RemoteFile> {
        let remote = self.browser(id).await?;
        let (mut file, owner_id) = remote
            .call(async {
                let attrs = remote.client.lstat(path).await.map_err(sftp_error)?.attrs;
                let owner_id = attrs.uid;
                Ok((remote_file(path.into(), attrs), owner_id))
            })
            .await?;
        if let Some(uid) = owner_id {
            file.owner_name = self
                .resolve_owner_names(&remote.session_id, &[uid])
                .await
                .remove(&uid);
        }
        Ok(file)
    }
    async fn read_file(&self, id: &str, path: &str) -> Result<Vec<u8>> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                let attrs = editable_target(&remote, path).await?;
                if attrs.size.unwrap_or(0) > 2 * 1024 * 1024 {
                    return Err(SshError::EditFileTooLarge);
                }
                let handle = remote
                    .client
                    .open(path, OpenFlags::READ, FileAttributes::empty())
                    .await
                    .map_err(sftp_error)?
                    .handle;
                let result = async {
                    let mut bytes = Vec::with_capacity(attrs.size.unwrap_or(0) as usize);
                    let mut offset = 0;
                    loop {
                        match remote.client.read(&handle, offset, 65536).await {
                            Ok(data) if !data.data.is_empty() => {
                                offset += data.data.len() as u64;
                                if offset > 2 * 1024 * 1024 {
                                    return Err(SshError::EditFileTooLarge);
                                }
                                bytes.extend_from_slice(&data.data);
                            }
                            Err(Error::Status(status)) if status.status_code == StatusCode::Eof => {
                                break
                            }
                            Err(error) => return Err(sftp_error(error)),
                            _ => return Err(SshError::SftpError),
                        }
                    }
                    Ok(bytes)
                }
                .await;
                let closed = remote.client.close(handle).await.map_err(sftp_error);
                let bytes = result?;
                closed?;
                Ok(bytes)
            })
            .await
    }
    async fn write_file(
        &self,
        id: &str,
        path: &str,
        content: Vec<u8>,
        expected: &str,
        overwrite: bool,
    ) -> Result<String> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                let attrs = editable_target(&remote, path).await?;
                if !overwrite && remote_fingerprint(&remote, path).await? != expected {
                    return Err(SshError::FileChanged);
                }
                let temp = format!("{}.oneshell-{}.tmp", path, uuid::Uuid::new_v4());
                let mut file_attrs = FileAttributes::empty();
                file_attrs.permissions = Some(0o600);
                let handle = remote
                    .client
                    .open(
                        &temp,
                        OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                        file_attrs,
                    )
                    .await
                    .map_err(sftp_error)?
                    .handle;
                let result = async {
                    for (index, chunk) in content.chunks(65536).enumerate() {
                        remote
                            .client
                            .write(&handle, (index * 65536) as u64, chunk.to_vec())
                            .await
                            .map_err(sftp_error)?;
                    }
                    finish_edit_write(
                        &remote,
                        &temp,
                        path,
                        &handle,
                        attrs.permissions.map(|mode| mode & 0o777),
                        expected,
                        overwrite,
                        fingerprint(&content),
                    )
                    .await
                }
                .await;
                if result.is_err() {
                    let _ = remote.client.close(handle.clone()).await;
                    let _ = remote.client.remove(&temp).await;
                }
                result
            })
            .await
    }
    async fn stage_external_file(&self, id: &str, path: &str, local_path: &Path) -> Result<String> {
        use tokio::io::AsyncWriteExt;
        let remote = self.browser(id).await?;
        remote
            .call(async {
                editable_target(&remote, path).await?;
                let handle = remote
                    .client
                    .open(path, OpenFlags::READ, FileAttributes::empty())
                    .await
                    .map_err(sftp_error)?
                    .handle;
                let target_result = tokio::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(local_path)
                    .await;
                let mut target = match target_result {
                    Ok(file) => file,
                    Err(_) => {
                        let _ = remote.client.close(handle).await;
                        return Err(SshError::TransferError);
                    }
                };
                let result = async {
                    let mut hasher = Sha256::new();
                    let mut offset = 0;
                    loop {
                        match remote.client.read(&handle, offset, 65536).await {
                            Ok(data) if !data.data.is_empty() => {
                                offset += data.data.len() as u64;
                                target
                                    .write_all(&data.data)
                                    .await
                                    .map_err(|_| SshError::TransferError)?;
                                hasher.update(&data.data);
                            }
                            Err(Error::Status(status)) if status.status_code == StatusCode::Eof => {
                                break
                            }
                            Err(error) => return Err(sftp_error(error)),
                            _ => return Err(SshError::SftpError),
                        }
                    }
                    target
                        .sync_all()
                        .await
                        .map_err(|_| SshError::TransferError)?;
                    Ok(format!("{:x}", hasher.finalize()))
                }
                .await;
                let closed = remote.client.close(handle).await.map_err(sftp_error);
                let value = match result {
                    Ok(value) => value,
                    Err(error) => {
                        let _ = tokio::fs::remove_file(local_path).await;
                        return Err(error);
                    }
                };
                closed?;
                Ok(value)
            })
            .await
    }
    async fn write_file_from_local(
        &self,
        id: &str,
        path: &str,
        local_path: &Path,
        expected: &str,
        expected_local: &str,
        overwrite: bool,
    ) -> Result<String> {
        use tokio::io::AsyncReadExt;
        let mut source = tokio::fs::File::open(local_path)
            .await
            .map_err(|_| SshError::TransferError)?;
        let metadata = source
            .metadata()
            .await
            .map_err(|_| SshError::TransferError)?;
        if !metadata.is_file() {
            return Err(SshError::InvalidInput("只能编辑普通文件".into()));
        }
        let remote = self.browser(id).await?;
        remote
            .call(async {
                let attrs = editable_target(&remote, path).await?;
                let current = match editable_target(&remote, path).await {
                    Ok(_) => remote_fingerprint(&remote, path).await?,
                    Err(SshError::EditTargetUnavailable) => {
                        return Err(SshError::EditTargetUnavailable)
                    }
                    Err(error) => return Err(error),
                };
                if !overwrite && current != expected {
                    return Err(SshError::FileChanged);
                }
                let temp = format!("{}.oneshell-{}.tmp", path, uuid::Uuid::new_v4());
                let mut file_attrs = FileAttributes::empty();
                file_attrs.permissions = Some(0o600);
                let handle = remote
                    .client
                    .open(
                        &temp,
                        OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                        file_attrs,
                    )
                    .await
                    .map_err(sftp_error)?
                    .handle;
                let result = async {
                    let mut hasher = Sha256::new();
                    let mut buffer = vec![0; 65536];
                    let mut offset = 0;
                    loop {
                        let count = source
                            .read(&mut buffer)
                            .await
                            .map_err(|_| SshError::TransferError)?;
                        if count == 0 {
                            break;
                        }
                        remote
                            .client
                            .write(&handle, offset, buffer[..count].to_vec())
                            .await
                            .map_err(sftp_error)?;
                        hasher.update(&buffer[..count]);
                        offset += count as u64;
                    }
                    if offset != metadata.len() {
                        return Err(SshError::TransferError);
                    }
                    let content_fingerprint = format!("{:x}", hasher.finalize());
                    if content_fingerprint != expected_local {
                        return Err(SshError::ExternalCopyChanged);
                    }
                    finish_edit_write(
                        &remote,
                        &temp,
                        path,
                        &handle,
                        attrs.permissions.map(|mode| mode & 0o777),
                        expected,
                        overwrite,
                        content_fingerprint,
                    )
                    .await
                }
                .await;
                if result.is_err() {
                    let _ = remote.client.close(handle.clone()).await;
                    let _ = remote.client.remove(&temp).await;
                }
                result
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
    async fn create_file(&self, id: &str, path: &str) -> Result<()> {
        let remote = self.browser(id).await?;
        remote
            .call(async {
                let handle = remote
                    .client
                    .open(
                        path,
                        OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                        FileAttributes::empty(),
                    )
                    .await
                    .map_err(sftp_error)?
                    .handle;
                if let Err(error) = remote.client.close(handle).await {
                    let _ = remote.client.remove(path).await;
                    return Err(sftp_error(error));
                }
                Ok(())
            })
            .await
    }
    async fn change_permissions(
        &self,
        id: &str,
        path: &str,
        permissions: u32,
        recursive: bool,
    ) -> Result<()> {
        let remote = self.browser(id).await?;
        remote
            .call(change_permissions_tree(
                &remote,
                path,
                permissions,
                recursive,
            ))
            .await
    }
    async fn remove(&self, id: &str, path: &str) -> Result<()> {
        let remote = self.browser(id).await?;
        remote.call(remove_tree(&remote, path)).await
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

fn parse_owner_names(output: &[u8], requested: &[u32]) -> HashMap<u32, String> {
    let requested: std::collections::HashSet<_> = requested.iter().copied().collect();
    String::from_utf8_lossy(output)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split(':');
            let name = fields.next()?;
            fields.next()?;
            let uid = fields.next()?.parse::<u32>().ok()?;
            (requested.contains(&uid) && !name.is_empty()).then(|| (uid, name.to_owned()))
        })
        .collect()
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
