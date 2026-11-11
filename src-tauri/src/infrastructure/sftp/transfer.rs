use super::*;
use russh_sftp::protocol::OpenFlags;
use std::{io, path::Path, time::Instant};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
};

pub(super) struct Task {
    pub info: Mutex<Transfer>,
    pub cancel: CancellationToken,
    pub finished: std::sync::atomic::AtomicBool,
}

impl SftpManager {
    pub(super) async fn start_transfer(&self, request: TransferRequest) -> Result<Transfer> {
        self.start_transfer_task(request, None, None)
            .await
            .map(|(info, _)| info)
    }
    async fn start_transfer_task(
        &self,
        request: TransferRequest,
        abort: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
        batch_id: Option<String>,
    ) -> Result<(Transfer, Arc<Task>)> {
        let _token = self.tasks.token();
        let session = self.sessions.entry(&request.session_id).await?;
        let server_id = {
            let inner = session.inner.lock().await;
            if inner.info.status != SshConnectionStatus::Connected {
                return Err(SshError::SessionClosed);
            }
            inner.info.server_id.clone()
        };
        let path = Path::new(&request.local_path);
        if request.direction == Direction::Upload {
            let attrs = fs::metadata(path).await.map_err(io_error)?;
            if !attrs.is_file() {
                return Err(SshError::InvalidInput("只能上传普通文件".into()));
            }
        } else {
            check_local_target(path, request.overwrite || request.resume).await?;
        }
        // Backpressure keeps bulk selections bounded without dropping files when the queue fills.
        let queue_permit = loop {
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return Err(SshError::SessionClosed),
                _ = session.cancel.cancelled() => return Err(SshError::SessionClosed),
                _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {
                    if abort.as_ref().is_some_and(|a| a.load(std::sync::atomic::Ordering::SeqCst)) { return Err(SshError::TransferCancelled); }
                },
                permit = self.queue_slots.clone().acquire_owned() => break permit.map_err(|_| SshError::InternalError)?,
            }
        };
        if abort
            .as_ref()
            .is_some_and(|a| a.load(std::sync::atomic::Ordering::SeqCst))
        {
            return Err(SshError::TransferCancelled);
        }
        let info = Transfer {
            transfer_id: uuid::Uuid::new_v4().to_string(),
            session_id: request.session_id.clone(),
            server_id,
            direction: request.direction,
            file_name: request.remote_path.rsplit('/').next().unwrap_or("").into(),
            total_bytes: 0,
            transferred_bytes: 0,
            progress: 0.0,
            speed: 0.0,
            status: TransferStatus::Queued,
            error: None,
            updated_at: now(),
            upload_batch_id: batch_id,
        };
        let task = Arc::new(Task {
            info: Mutex::new(info.clone()),
            cancel: session.cancel.child_token(),
            finished: std::sync::atomic::AtomicBool::new(false),
        });
        {
            let mut entries = self.transfers.write().await;
            if self.cancel.is_cancelled() {
                return Err(SshError::SessionClosed);
            }
            if entries.len() >= 100 {
                return Err(SshError::InvalidInput(
                    "传输队列已满，请等待任务完成".into(),
                ));
            }
            entries.insert(info.transfer_id.clone(), task.clone());
        }
        if let Err(error) = self.history.save_transfer(&info).await {
            self.transfers.write().await.remove(&info.transfer_id);
            return Err(error);
        }
        self.events.emit("transfer://progress", &info);
        let manager = self.clone();
        let tracked = task.clone();
        self.tasks.spawn(async move {
            let _queue_permit = queue_permit;
            let waiting = tokio::select! {
                biased;
                _ = manager.cancel.cancelled() => Err(SshError::TransferCancelled),
                _ = task.cancel.cancelled() => Err(SshError::TransferCancelled),
                permit = manager.slots.clone().acquire_owned() => permit.map_err(|_| SshError::InternalError),
            };
            let result = match waiting {
                Err(error) => Err(error),
                Ok(_permit) => manager.run_transfer(&request, &task).await,
            };
            let mut info = task.info.lock().await;
            info.speed = 0.0; info.updated_at = now();
            match result {
                Ok(()) => { info.status = TransferStatus::Completed; info.progress = 100.0; }
                Err(error) => {
                    info.status = if matches!(error, SshError::TransferCancelled) { TransferStatus::Cancelled } else { TransferStatus::Failed };
                    info.error = Some(error.to_string());
                }
            }
            let persisted = manager.history.save_transfer(&info).await;
            if let Err(error) = &persisted {
                tracing::error!(%error, "Failed to persist transfer history");
                info.error = Some(format!("{}；传输历史保存失败", info.error.as_deref().unwrap_or("文件已传输完成")));
            }
            manager.events.emit(if info.status == TransferStatus::Completed { "transfer://completed" } else { "transfer://failed" }, &info);
            // Retain a bounded set if persistence failed so the UI can still recover the result.
            if persisted.is_ok() {
                manager.transfers.write().await.remove(&info.transfer_id);
            }
            task.finished.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        Ok((info, tracked))
    }

    pub(super) async fn observe_upload(
        &self,
        batch_id: String,
        request: TransferRequest,
        progress: crate::domain::upload::TransferProgress,
        abort: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<Transfer> {
        let (_, task) = self
            .start_transfer_task(request, Some(abort.clone()), Some(batch_id))
            .await?;
        loop {
            if abort.load(std::sync::atomic::Ordering::SeqCst) {
                task.cancel.cancel();
            }
            let finished = task.finished.load(std::sync::atomic::Ordering::SeqCst);
            let info = task.info.lock().await.clone();
            progress(info.clone());
            if finished {
                return Ok(info);
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
    }

    async fn run_transfer(&self, request: &TransferRequest, task: &Task) -> Result<()> {
        if request.direction == Direction::Download {
            let remote = self
                .connect(&request.session_id, task.cancel.child_token())
                .await?;
            let attrs = remote
                .client
                .lstat(&request.remote_path)
                .await
                .map_err(sftp_error)?
                .attrs;
            if attrs.permissions.unwrap_or(0) & 0o170000 == 0o040000 {
                return self.download_directory(&remote, request, task).await;
            }
        }
        self.run_file_transfer(request, task, None).await
    }

    async fn download_directory(
        &self,
        remote: &Remote,
        request: &TransferRequest,
        task: &Task,
    ) -> Result<()> {
        let target = Path::new(&request.local_path);
        fs::create_dir(target).await.map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                SshError::FileExists
            } else {
                io_error(error)
            }
        })?;
        self.begin(task, 0).await;
        let mut pending = vec![(request.remote_path.clone(), target.to_path_buf())];
        let mut files = Vec::new();
        let mut total = 0u64;
        while let Some((remote_path, local_path)) = pending.pop() {
            if task.cancel.is_cancelled() || self.cancel.is_cancelled() {
                return Err(SshError::TransferCancelled);
            }
            let attrs = remote
                .client
                .lstat(&remote_path)
                .await
                .map_err(sftp_error)?
                .attrs;
            if attrs.permissions.unwrap_or(0) & 0o170000 != 0o040000 {
                return Err(SshError::InvalidInput(
                    "远程目录已发生变化，下载已停止".into(),
                ));
            }
            let listing = remote.listing(&remote_path).await?;
            if listing.path != remote_path {
                return Err(SshError::InvalidInput(
                    "远程目录路径已发生变化，下载已停止".into(),
                ));
            }
            for entry in listing.files {
                let name = &entry.name;
                let lower = name.to_ascii_lowercase();
                let stem = lower.split('.').next().unwrap_or("");
                if name.is_empty()
                    || name == "."
                    || name == ".."
                    || name
                        .chars()
                        .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
                    || name.ends_with(['.', ' '])
                    || matches!(
                        stem,
                        "con"
                            | "prn"
                            | "aux"
                            | "nul"
                            | "com1"
                            | "com2"
                            | "com3"
                            | "com4"
                            | "com5"
                            | "com6"
                            | "com7"
                            | "com8"
                            | "com9"
                            | "lpt1"
                            | "lpt2"
                            | "lpt3"
                            | "lpt4"
                            | "lpt5"
                            | "lpt6"
                            | "lpt7"
                            | "lpt8"
                            | "lpt9"
                    )
                {
                    return Err(SshError::InvalidInput(format!(
                        "文件名无法安全保存到本地：{name}"
                    )));
                }
                let destination = local_path.join(name);
                match entry.file_type {
                    FileType::Directory => {
                        fs::create_dir(&destination).await.map_err(io_error)?;
                        pending.push((entry.path, destination));
                    }
                    FileType::File => {
                        let size = entry.size.ok_or(SshError::TransferError)?;
                        total = total.checked_add(size).ok_or(SshError::TransferError)?;
                        files.push((entry.path, destination, size));
                    }
                    _ => {
                        return Err(SshError::InvalidInput(format!(
                            "目录包含符号链接或特殊文件，无法下载：{}",
                            entry.path
                        )))
                    }
                }
            }
        }
        self.begin(task, total).await;
        let mut completed = 0;
        for (remote_path, destination, size) in files {
            let child = TransferRequest {
                local_path: destination.to_string_lossy().into_owned(),
                remote_path,
                overwrite: false,
                resume: false,
                ..request.clone()
            };
            self.run_file_transfer(&child, task, Some((completed, total, size)))
                .await?;
            completed += size;
            self.progress(
                task,
                completed,
                completed,
                Instant::now(),
                &mut Instant::now(),
            )
            .await;
        }
        Ok(())
    }

    async fn run_file_transfer(
        &self,
        request: &TransferRequest,
        task: &Task,
        directory_progress: Option<(u64, u64, u64)>,
    ) -> Result<()> {
        let remote = self
            .connect(&request.session_id, task.cancel.child_token())
            .await
            .map_err(|error| {
                if task.cancel.is_cancelled() || self.cancel.is_cancelled() {
                    SshError::TransferCancelled
                } else {
                    error
                }
            })?;
        let stop = self.cancel.clone();
        let cancel = task.cancel.clone();
        if request.resume && self.resume_transfer(&remote, request, task).await? {
            return Ok(());
        }
        let id = task.info.lock().await.transfer_id.clone();
        let remote_temp = format!(
            "{}/.oneshell-{id}.part",
            request
                .remote_path
                .rsplit_once('/')
                .map(|p| p.0)
                .unwrap_or("")
        );
        let local = Path::new(&request.local_path);
        let local_temp = local.with_file_name(format!(".oneshell-{id}.part"));
        let mut created = false;
        let mut remote_handle: Option<String> = None;
        let mut preserved_permissions = None;
        let transfer = async {
            if stop.is_cancelled() || cancel.is_cancelled() {
                return Err(SshError::TransferCancelled);
            }
            if request.direction == Direction::Upload {
                let mut source = fs::File::open(local).await.map_err(io_error)?;
                let attrs = source.metadata().await.map_err(io_error)?;
                if !attrs.is_file() {
                    return Err(SshError::InvalidInput("只能上传普通文件".into()));
                }
                if let Some(existing) = remote.exists(&request.remote_path).await? {
                    if !request.overwrite && !request.resume {
                        return Err(SshError::FileExists);
                    }
                    if existing.permissions.unwrap_or(0) & 0o170000 != 0o100000 {
                        return Err(SshError::InvalidInput(
                            "覆盖目标必须是普通文件，不能是目录或符号链接".into(),
                        ));
                    }
                    preserved_permissions = existing.permissions.map(|mode| mode & 0o777);
                    if !remote.posix_rename {
                        return Err(SshError::InvalidInput(
                            "服务器不支持原子覆盖，请使用新文件名".into(),
                        ));
                    }
                }
                let mut attributes = FileAttributes::empty();
                attributes.permissions = Some(if preserved_permissions.is_some() {
                    0o600
                } else {
                    0o666
                });
                let handle = remote
                    .client
                    .open(
                        &remote_temp,
                        OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                        attributes,
                    )
                    .await
                    .map_err(sftp_error)?
                    .handle;
                created = true;
                remote_handle = Some(handle.clone());
                self.begin(task, attrs.len()).await;
                let mut buffer = vec![0; 65536];
                let started = Instant::now();
                let mut last = Instant::now();
                let mut offset = 0;
                loop {
                    if stop.is_cancelled() || cancel.is_cancelled() {
                        return Err(SshError::TransferCancelled);
                    }
                    let count = source.read(&mut buffer).await.map_err(io_error)?;
                    if count == 0 {
                        break;
                    }
                    remote
                        .client
                        .write(&handle, offset, buffer[..count].to_vec())
                        .await
                        .map_err(sftp_error)?;
                    offset += count as u64;
                    self.progress(task, offset, 0, started, &mut last).await;
                }
                if offset != attrs.len() {
                    return Err(SshError::TransferError);
                }
            } else {
                let attrs = remote
                    .client
                    .lstat(&request.remote_path)
                    .await
                    .map_err(sftp_error)?
                    .attrs;
                if attrs.permissions.unwrap_or(0) & 0o170000 != 0o100000 {
                    return Err(SshError::InvalidInput(
                        "只能下载普通文件；符号链接请先导航至实际目标".into(),
                    ));
                }
                if directory_progress.is_some_and(|(_, _, size)| attrs.size != Some(size)) {
                    return Err(SshError::InvalidInput(
                        "远程文件大小已发生变化，下载已停止".into(),
                    ));
                }
                check_local_target(local, request.overwrite || request.resume).await?;
                let handle = remote
                    .client
                    .open(
                        &request.remote_path,
                        OpenFlags::READ,
                        FileAttributes::empty(),
                    )
                    .await
                    .map_err(sftp_error)?
                    .handle;
                remote_handle = Some(handle.clone());
                let mut target = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&local_temp)
                    .await
                    .map_err(io_error)?;
                created = true;
                self.begin(
                    task,
                    directory_progress.map_or(
                        attrs.size.ok_or(SshError::TransferError)?,
                        |(_, total, _)| total,
                    ),
                )
                .await;
                let started = Instant::now();
                let mut last = Instant::now();
                let mut offset = 0;
                loop {
                    if stop.is_cancelled() || cancel.is_cancelled() {
                        return Err(SshError::TransferCancelled);
                    }
                    match remote.client.read(&handle, offset, 65536).await {
                        Ok(data) if !data.data.is_empty() => {
                            target.write_all(&data.data).await.map_err(io_error)?;
                            offset += data.data.len() as u64;
                            let base = directory_progress.map_or(0, |(base, _, _)| base);
                            self.progress(task, base + offset, base, started, &mut last)
                                .await;
                        }
                        Err(Error::Status(s)) if s.status_code == StatusCode::Eof => break,
                        Ok(_) => return Err(SshError::TransferError),
                        Err(error) => return Err(sftp_error(error)),
                    }
                }
                if offset != attrs.size.unwrap_or(0) {
                    return Err(SshError::TransferError);
                }
                target.sync_all().await.map_err(io_error)?;
            }
            Ok(())
        };
        // Finish the outstanding bounded SFTP request before cancelling: dropping it would
        // discard its reply receiver and can close the subsystem before staging cleanup.
        let mut result = transfer.await;
        if result.is_ok() {
            if let (Some(handle), Some(permissions)) = (&remote_handle, preserved_permissions) {
                let mut attrs = FileAttributes::empty();
                attrs.permissions = Some(permissions);
                if let Err(error) = remote.client.fsetstat(handle, attrs).await {
                    result = Err(sftp_error(error));
                }
            }
        }
        if let Some(handle) = remote_handle {
            if let Err(error) = remote.client.close(handle).await {
                if result.is_ok() {
                    result = Err(sftp_error(error));
                }
            }
        }
        if result.is_ok() && (stop.is_cancelled() || cancel.is_cancelled()) {
            result = Err(SshError::TransferCancelled);
        }
        // Once commit starts, finish the atomic rename before reporting cancellation.
        if result.is_ok() {
            result = if request.direction == Direction::Upload {
                remote
                    .commit(
                        &remote_temp,
                        &request.remote_path,
                        request.overwrite || request.resume,
                    )
                    .await
            } else {
                commit_local(&local_temp, local, request.overwrite || request.resume).await
            };
        }
        if created && result.is_err() {
            let cleanup = if request.direction == Direction::Upload {
                remote
                    .client
                    .remove(&remote_temp)
                    .await
                    .map(|_| ())
                    .map_err(sftp_error)
            } else {
                fs::remove_file(&local_temp).await.map_err(io_error)
            };
            if let Err(error) = cleanup {
                tracing::warn!(%error, %remote_temp, "Transfer staging cleanup failed");
                return Err(SshError::InvalidInput(format!(
                    "{}；临时文件清理失败，请恢复连接后清理 {}",
                    result.err().unwrap_or(SshError::TransferError),
                    if request.direction == Direction::Upload {
                        remote_temp
                    } else {
                        local_temp.display().to_string()
                    }
                )));
            }
        }
        result
    }
    async fn resume_transfer(
        &self,
        remote: &Remote,
        request: &TransferRequest,
        task: &Task,
    ) -> Result<bool> {
        let local_path = Path::new(&request.local_path);
        let local_attrs = match fs::symlink_metadata(local_path).await {
            Ok(attrs) => attrs,
            Err(error)
                if error.kind() == io::ErrorKind::NotFound
                    && request.direction == Direction::Download =>
            {
                return Ok(false)
            }
            Err(error) => return Err(io_error(error)),
        };
        let remote_attrs = match remote.exists(&request.remote_path).await? {
            Some(attrs) => attrs,
            None if request.direction == Direction::Upload => return Ok(false),
            None => return Err(SshError::TransferError),
        };
        if !local_attrs.is_file()
            || local_attrs.file_type().is_symlink()
            || remote_attrs.permissions.unwrap_or(0) & 0o170000 != 0o100000
        {
            return Err(SshError::InvalidInput("续传源和目标必须是普通文件".into()));
        }
        let remote_size = remote_attrs.size.ok_or(SshError::TransferError)?;
        let (total, prefix) = if request.direction == Direction::Upload {
            (local_attrs.len(), remote_size)
        } else {
            (remote_size, local_attrs.len())
        };
        if prefix > total {
            return Err(SshError::InvalidInput(
                "目标文件大于源文件，无法续传，请选择覆盖或重命名".into(),
            ));
        }
        let mut local = fs::OpenOptions::new()
            .read(true)
            .write(request.direction == Direction::Download)
            .open(local_path)
            .await
            .map_err(io_error)?;
        let handle = remote
            .client
            .open(
                &request.remote_path,
                if request.direction == Direction::Upload {
                    OpenFlags::READ | OpenFlags::WRITE
                } else {
                    OpenFlags::READ
                },
                FileAttributes::empty(),
            )
            .await
            .map_err(sftp_error)?
            .handle;
        let result = async {
            let stopped = || {
                if self.cancel.is_cancelled() || task.cancel.is_cancelled() {
                    Err(SshError::TransferCancelled)
                } else {
                    Ok(())
                }
            };
            // Validate every existing byte before appending; mismatches never modify the destination.
            let mut offset = 0;
            while offset < prefix {
                stopped()?;
                let length = (prefix - offset).min(65536) as usize;
                let existing = read_prefix(remote, &handle, offset, length).await?;
                let mut bytes = vec![0; length];
                local.read_exact(&mut bytes).await.map_err(io_error)?;
                if existing != bytes {
                    return Err(SshError::InvalidInput(
                        "已有文件内容与源文件不一致，续传已停止，原文件保持不变".into(),
                    ));
                }
                offset += length as u64;
            }
            let current = remote
                .client
                .fstat(&handle)
                .await
                .map_err(sftp_error)?
                .attrs;
            if current.size != Some(remote_size)
                || local.metadata().await.map_err(io_error)?.len() != local_attrs.len()
            {
                return Err(SshError::InvalidInput(
                    "校验期间文件发生变化，请重试".into(),
                ));
            }
            self.begin(task, total).await;
            let started = Instant::now();
            let mut last = Instant::now();
            self.progress(task, offset, prefix, started, &mut last)
                .await;
            while offset < total {
                stopped()?;
                let length = (total - offset).min(65536) as usize;
                if request.direction == Direction::Upload {
                    let mut bytes = vec![0; length];
                    local.read_exact(&mut bytes).await.map_err(io_error)?;
                    remote
                        .client
                        .write(&handle, offset, bytes)
                        .await
                        .map_err(sftp_error)?;
                } else {
                    let bytes = read_prefix(remote, &handle, offset, length).await?;
                    local.write_all(&bytes).await.map_err(io_error)?;
                }
                offset += length as u64;
                self.progress(task, offset, prefix, started, &mut last)
                    .await;
            }
            if request.direction == Direction::Download {
                local.sync_all().await.map_err(io_error)?;
            }
            stopped()?;
            Ok(())
        }
        .await;
        let closed = remote.client.close(handle).await.map_err(sftp_error);
        result?;
        closed?;
        Ok(true)
    }
    async fn begin(&self, task: &Task, total: u64) {
        let mut info = task.info.lock().await;
        info.total_bytes = total;
        info.status = TransferStatus::Running;
        info.updated_at = now();
        self.events.emit("transfer://progress", &info);
    }
    async fn progress(
        &self,
        task: &Task,
        bytes: u64,
        existing: u64,
        started: Instant,
        last: &mut Instant,
    ) {
        let mut info = task.info.lock().await;
        info.transferred_bytes = bytes;
        info.progress = if info.total_bytes == 0 {
            0.0
        } else {
            (bytes as f64 / info.total_bytes as f64 * 100.0).min(100.0)
        };
        info.speed =
            bytes.saturating_sub(existing) as f64 / started.elapsed().as_secs_f64().max(0.001);
        info.updated_at = now();
        if last.elapsed() >= Duration::from_millis(200) {
            self.events.emit("transfer://progress", &info);
            *last = Instant::now();
        }
    }
}
pub(super) fn io_error(error: io::Error) -> SshError {
    tracing::warn!(%error, "Local transfer I/O failed");
    SshError::TransferError
}
async fn read_prefix(remote: &Remote, handle: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(length);
    while bytes.len() < length {
        let data = remote
            .client
            .read(
                handle,
                offset + bytes.len() as u64,
                (length - bytes.len()) as u32,
            )
            .await
            .map_err(sftp_error)?
            .data;
        if data.is_empty() {
            return Err(SshError::TransferError);
        }
        bytes.extend_from_slice(&data);
    }
    Ok(bytes)
}
pub(super) async fn check_local_target(path: &Path, overwrite: bool) -> Result<()> {
    match fs::symlink_metadata(path).await {
        Ok(attrs) => {
            if !overwrite {
                return Err(SshError::FileExists);
            }
            if !attrs.is_file() || attrs.file_type().is_symlink() {
                return Err(SshError::InvalidInput("本地覆盖目标必须是普通文件".into()));
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(io_error(error)),
    }
    Ok(())
}
pub(super) async fn commit_local(temp: &Path, target: &Path, overwrite: bool) -> Result<()> {
    check_local_target(target, overwrite).await?;
    if overwrite {
        fs::rename(temp, target).await.map_err(io_error)?;
    } else {
        // A same-filesystem hard link creates the destination exclusively, closing TOCTOU races.
        fs::hard_link(temp, target).await.map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                SshError::FileExists
            } else {
                io_error(e)
            }
        })?;
        fs::remove_file(temp).await.map_err(io_error)?;
    }
    Ok(())
}
