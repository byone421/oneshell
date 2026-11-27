use crate::domain::{
    sftp::*,
    ssh::{Result, SshError},
    upload::*,
};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::{
    sync::{Notify, Semaphore},
    task::JoinSet,
};
use tokio_util::task::TaskTracker;

struct Entry {
    info: UploadItem,
    local: String,
    overwrite: bool,
    resume: bool,
    abort: Arc<AtomicBool>,
}
struct Root {
    info: UploadRoot,
    local: String,
    phase: String,
    abort: Arc<AtomicBool>,
    entries: Vec<Entry>,
}
struct Batch {
    info: UploadBatch,
    roots: Vec<Root>,
    wake: Arc<Notify>,
    overwrite: bool,
    policy: Option<ConflictAction>,
    resolution_lock: Arc<tokio::sync::Mutex<()>>,
}
pub struct UploadApplication {
    files: Arc<dyn SftpFiles>,
    pub local: Arc<dyn LocalFiles>,
    opener: Arc<dyn LocalFileOpener>,
    events: Arc<dyn UploadEvents>,
    batches: Mutex<HashMap<String, Batch>>,
    preparation: Arc<Semaphore>,
    tasks: TaskTracker,
    stopped: AtomicBool,
}
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}
fn terminal(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled" | "skipped")
}
fn summarize(root: &mut Root, automatic_conflicts: bool) {
    let r = &mut root.info;
    r.total_files = root.entries.len();
    r.total_bytes = root.entries.iter().map(|e| e.info.total_bytes).sum();
    r.transferred_bytes = root.entries.iter().map(|e| e.info.transferred_bytes).sum();
    r.completed_files = root
        .entries
        .iter()
        .filter(|e| e.info.status == "completed")
        .count();
    r.failed_files = root
        .entries
        .iter()
        .filter(|e| e.info.status == "failed")
        .count();
    r.skipped_files = root
        .entries
        .iter()
        .filter(|e| e.info.status == "skipped")
        .count();
    r.cancelled_files = root
        .entries
        .iter()
        .filter(|e| e.info.status == "cancelled")
        .count();
    r.conflicts = root
        .entries
        .iter()
        .filter(|e| !automatic_conflicts && e.info.status == "awaitingConfirmation")
        .count();
    r.speed = root
        .entries
        .iter()
        .filter(|e| !terminal(&e.info.status))
        .map(|e| e.info.speed)
        .sum();
    if !root.phase.is_empty() {
        r.status = root.phase.clone();
        r.progress = None;
        return;
    }
    let active = root.entries.iter().any(|e| !terminal(&e.info.status));
    r.status = if r.conflicts > 0 {
        "awaitingConfirmation"
    } else if active {
        "running"
    } else if r.error.is_some() || r.failed_files > 0 {
        "failed"
    } else if root.abort.load(Ordering::SeqCst) || r.cancelled_files > 0 {
        "cancelled"
    } else if r.total_files > 0 && r.skipped_files == r.total_files {
        "skipped"
    } else {
        "completed"
    }
    .into();
    if r.total_files == 0 && (r.error.is_some() || root.abort.load(Ordering::SeqCst)) {
        r.progress = None;
        return;
    }
    let total: u64 = root
        .entries
        .iter()
        .filter(|e| e.info.status != "skipped")
        .map(|e| e.info.total_bytes)
        .sum();
    r.progress = Some(if total > 0 {
        (r.transferred_bytes as f64 / total as f64 * 100.0).min(100.0)
    } else if r.total_files > r.skipped_files {
        r.completed_files as f64 / (r.total_files - r.skipped_files) as f64 * 100.0
    } else if active {
        0.0
    } else {
        100.0
    });
}
fn mark_conflicts(entries: &mut [Entry], listings: &HashMap<String, DirectoryListing>) {
    for entry in entries {
        if terminal(&entry.info.status) || entry.abort.load(Ordering::SeqCst) {
            continue;
        }
        let parent = entry
            .info
            .remote_path
            .rsplit_once('/')
            .map(|p| if p.0.is_empty() { "/" } else { p.0 })
            .unwrap_or("/");
        if let Some(existing) = listings
            .get(parent)
            .and_then(|l| l.files.iter().find(|f| f.path == entry.info.remote_path))
        {
            entry.info.target = Some(existing.clone());
            if existing.file_type == FileType::File {
                if !entry.overwrite {
                    entry.info.status = "awaitingConfirmation".into();
                }
            } else {
                entry.info.status = "failed".into();
                entry.info.error = Some("覆盖目标必须是普通文件".into());
            }
        }
    }
}
impl UploadApplication {
    pub fn new(
        files: Arc<dyn SftpFiles>,
        local: Arc<dyn LocalFiles>,
        opener: Arc<dyn LocalFileOpener>,
        events: Arc<dyn UploadEvents>,
    ) -> Self {
        Self {
            files,
            local,
            opener,
            events,
            batches: Mutex::default(),
            preparation: Arc::new(Semaphore::new(3)),
            tasks: TaskTracker::new(),
            stopped: AtomicBool::new(false),
        }
    }
    pub async fn local_create(&self, parent: &str, name: &str, is_directory: bool) -> Result<()> {
        self.local.create(parent, name, is_directory).await
    }
    pub async fn local_rename(&self, path: &str, name: &str) -> Result<()> {
        self.local.rename(path, name).await
    }
    pub async fn local_remove(&self, path: &str) -> Result<()> {
        self.local.remove(path).await
    }
    pub async fn local_read_text(&self, path: &str) -> Result<String> {
        self.local.read_text(path).await.map(|(content, _)| content)
    }
    pub async fn local_write_text(&self, path: &str, content: &str, expected: &str) -> Result<()> {
        self.local.write_text(path, content, expected).await
    }
    pub fn local_open(&self, path: &str) -> Result<()> {
        self.opener.open(path)
    }
    fn update(&self, id: &str, action: impl FnOnce(&mut Batch)) {
        let snapshot = {
            let mut batches = lock(&self.batches);
            let Some(batch) = batches.get_mut(id) else {
                return;
            };
            batch.info.changed_root_id = None;
            batch.info.changed_item_id = None;
            action(batch);
            for root in &mut batch.roots {
                summarize(root, batch.policy.is_some());
            }
            batch.info.roots = batch.roots.iter().map(|r| r.info.clone()).collect();
            batch.info.revision += 1;
            batch.info.clone()
        };
        self.events.emit(&snapshot);
    }
    pub fn snapshots(&self) -> Vec<UploadBatch> {
        lock(&self.batches)
            .values()
            .map(|b| b.info.clone())
            .collect()
    }
    pub fn details(&self, id: &str, root_id: &str, offset: usize) -> Result<UploadPage> {
        let batches = lock(&self.batches);
        let batch = batches.get(id).ok_or(SshError::SessionClosed)?;
        let root = batch
            .roots
            .iter()
            .find(|r| r.info.id == root_id)
            .ok_or(SshError::SessionClosed)?;
        Ok(UploadPage {
            revision: batch.info.revision,
            total: root.entries.len(),
            items: root
                .entries
                .iter()
                .skip(offset)
                .take(100)
                .map(|e| e.info.clone())
                .collect(),
        })
    }
    pub async fn create(self: &Arc<Self>, request: UploadRequest) -> Result<UploadBatch> {
        remote_path(&request.remote_directory)?;
        if self.stopped.load(Ordering::SeqCst)
            || !self.files.is_connected(&request.session_id).await
        {
            return Err(SshError::SessionClosed);
        }
        if request.local_paths.is_empty() {
            return Err(SshError::InvalidInput("请选择文件或文件夹".into()));
        }
        let mut roots = Vec::new();
        let id = uuid::Uuid::new_v4().to_string();
        let mut paths = Vec::<std::path::PathBuf>::new();
        let mut selected = request.local_paths;
        selected.sort_by_key(|path| Path::new(path).components().count());
        for path in selected {
            let p = Path::new(&path);
            if !p.is_absolute()
                || p.components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(SshError::InvalidInput("本地路径无效".into()));
            }
            if paths.iter().any(|previous| p.starts_with(previous)) {
                continue;
            }
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| SshError::InvalidInput("不能上传磁盘根目录".into()))?;
            file_name(name)?;
            if roots.iter().any(|r: &Root| r.info.name == name) {
                return Err(SshError::InvalidInput("所选项目包含重复的目标名称".into()));
            }
            paths.push(p.to_path_buf());
            roots.push(Root {
                info: UploadRoot {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: name.into(),
                    is_directory: false,
                    status: "scanning".into(),
                    total_bytes: 0,
                    transferred_bytes: 0,
                    progress: None,
                    speed: 0.0,
                    total_files: 0,
                    completed_files: 0,
                    failed_files: 0,
                    skipped_files: 0,
                    cancelled_files: 0,
                    conflicts: 0,
                    error: None,
                },
                local: path,
                phase: "scanning".into(),
                abort: Arc::new(AtomicBool::new(false)),
                entries: Vec::new(),
            });
        }
        let info = UploadBatch {
            id: id.clone(),
            revision: 0,
            changed_root_id: None,
            changed_item_id: None,
            session_id: request.session_id,
            remote_directory: request.remote_directory,
            roots: roots.iter().map(|r| r.info.clone()).collect(),
        };
        let count = roots.len();
        lock(&self.batches).insert(
            id.clone(),
            Batch {
                info: info.clone(),
                roots,
                wake: Arc::new(Notify::new()),
                overwrite: request.overwrite,
                policy: None,
                resolution_lock: Arc::default(),
            },
        );
        let mut workers = Vec::new();
        for index in 0..count {
            let app = self.clone();
            let id = id.clone();
            workers.push(self.tasks.spawn(async move {
                app.run_root(&id, index).await;
            }));
        }
        let app = self.clone();
        let session_id = info.session_id.clone();
        self.tasks.spawn(async move {
            while !app.stopped.load(Ordering::SeqCst) && app.files.is_connected(&session_id).await {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            let _ = app.cancel(&id, None, None);
            // Workers index their batch while running; remove it only after cancellation settles.
            for worker in workers {
                let _ = worker.await;
            }
            lock(&app.batches).remove(&id);
        });
        self.events.emit(&info);
        Ok(info)
    }
    pub fn cancel(&self, id: &str, root_id: Option<&str>, item_id: Option<&str>) -> Result<()> {
        if !lock(&self.batches).contains_key(id) {
            return Err(SshError::SessionClosed);
        }
        self.update(id, |batch| {
            for root in &mut batch.roots {
                if terminal(&root.info.status) {
                    continue;
                }
                if root_id.is_some_and(|id| id != root.info.id) {
                    continue;
                }
                if item_id.is_none() {
                    root.abort.store(true, Ordering::SeqCst);
                }
                for entry in &mut root.entries {
                    if item_id.is_some_and(|id| id != entry.info.id) || terminal(&entry.info.status)
                    {
                        continue;
                    }
                    entry.abort.store(true, Ordering::SeqCst);
                    if matches!(
                        entry.info.status.as_str(),
                        "pending" | "awaitingConfirmation"
                    ) {
                        entry.info.status = "cancelled".into();
                    }
                }
            }
            batch.wake.notify_waiters();
        });
        Ok(())
    }
    pub fn decide(&self, id: &str, root_id: Option<&str>, decision: &str) -> Result<()> {
        if decision == "cancel" {
            return self.cancel(id, None, None);
        }
        if !matches!(decision, "overwrite" | "skip") {
            return Err(SshError::InvalidInput("覆盖决定无效".into()));
        }
        if !lock(&self.batches).contains_key(id) {
            return Err(SshError::SessionClosed);
        }
        self.update(id, |batch| {
            for root in &mut batch.roots {
                if root_id.is_some_and(|id| id != root.info.id) {
                    continue;
                }
                for entry in &mut root.entries {
                    if entry.info.status == "awaitingConfirmation" {
                        entry.overwrite = decision == "overwrite";
                        entry.info.status = if entry.overwrite {
                            "pending"
                        } else {
                            "skipped"
                        }
                        .into();
                    }
                }
            }
            batch.wake.notify_waiters();
        });
        Ok(())
    }
    pub async fn resolve(&self, id: &str, resolution: UploadResolution) -> Result<()> {
        let resolution_lock = lock(&self.batches)
            .get(id)
            .ok_or(SshError::SessionClosed)?
            .resolution_lock
            .clone();
        let _resolution = resolution_lock.lock().await;
        if resolution.action == ConflictAction::Rename {
            if let Some(name) = &resolution.new_name {
                file_name(name)?;
            }
        }
        let (session, selected, previous_policy) = {
            let mut batches = lock(&self.batches);
            let batch = batches.get_mut(id).ok_or(SshError::SessionClosed)?;
            let previous_policy = batch.policy;
            if resolution.apply_all {
                batch.policy = Some(resolution.action);
            }
            let resolution = &resolution;
            let selected = batch
                .roots
                .iter()
                .enumerate()
                .flat_map(|(r, root)| {
                    root.entries
                        .iter()
                        .enumerate()
                        .filter_map(move |(i, entry)| {
                            (entry.info.status == "awaitingConfirmation"
                                && (resolution.apply_all
                                    || (root.info.id == resolution.root_id
                                        && entry.info.id == resolution.item_id)))
                                .then(|| (r, i, entry.info.remote_path.clone()))
                        })
                })
                .collect::<Vec<_>>();
            (batch.info.session_id.clone(), selected, previous_policy)
        };
        let browser = uuid::Uuid::new_v4().to_string();
        let mut renamed = HashMap::new();
        if resolution.action == ConflictAction::Rename {
            let result = async {
                self.files.open(&session, &browser).await?;
                let mut listings = HashMap::new();
                for (r, i, path) in &selected {
                    let parent = path
                        .rsplit_once('/')
                        .map(|p| if p.0.is_empty() { "/" } else { p.0 })
                        .unwrap_or("/");
                    if !listings.contains_key(parent) {
                        listings
                            .insert(parent.to_string(), self.files.list(&browser, parent).await?);
                    }
                    let listing = &listings[parent];
                    let base = path.rsplit('/').next().unwrap_or("");
                    let (stem, extension) = base
                        .rsplit_once('.')
                        .filter(|(stem, _)| !stem.is_empty())
                        .map(|(stem, ext)| (stem, format!(".{ext}")))
                        .unwrap_or((base, String::new()));
                    let mut target = None;
                    for n in 1..=10000 {
                        let name = if resolution.apply_all {
                            format!("{stem} ({n}){extension}")
                        } else {
                            resolution
                                .new_name
                                .clone()
                                .unwrap_or_else(|| format!("{stem} ({n}){extension}"))
                        };
                        let candidate = child_path(parent, &name)?;
                        let reserved = {
                            let batches = lock(&self.batches);
                            let batch = &batches[id];
                            batch.roots.iter().any(|root| {
                                child_path(&batch.info.remote_directory, &root.info.name)
                                    .is_ok_and(|path| path == candidate)
                                    || root
                                        .entries
                                        .iter()
                                        .any(|entry| entry.info.remote_path == candidate)
                            })
                        };
                        if !reserved
                            && !listing.files.iter().any(|f| f.path == candidate)
                            && !renamed.values().any(|value| value == &candidate)
                        {
                            target = Some(candidate);
                            break;
                        }
                        if !resolution.apply_all && resolution.new_name.is_some() {
                            return Err(SshError::InvalidInput("该名称已存在".into()));
                        }
                    }
                    renamed.insert(
                        (*r, *i),
                        target.ok_or(SshError::InvalidInput("无法找到可用文件名".into()))?,
                    );
                }
                Ok(())
            }
            .await;
            let _ = self.files.close(&browser).await;
            if result.is_err() && resolution.apply_all {
                self.update(id, |batch| batch.policy = previous_policy);
            }
            result?;
        }
        self.update(id, |batch| {
            if resolution.apply_all {
                batch.policy = Some(resolution.action);
            }
            for (r, i, _) in &selected {
                let entry = &mut batch.roots[*r].entries[*i];
                if entry.info.status != "awaitingConfirmation" || entry.abort.load(Ordering::SeqCst)
                {
                    continue;
                }
                entry.overwrite = resolution.action == ConflictAction::Overwrite;
                entry.resume = resolution.action == ConflictAction::Resume;
                if let Some(path) = renamed.get(&(*r, *i)) {
                    entry.info.remote_path = path.clone();
                }
                entry.info.status = if resolution.action == ConflictAction::Skip {
                    "skipped"
                } else {
                    "pending"
                }
                .into();
            }
            batch.wake.notify_waiters();
        });
        Ok(())
    }
    async fn prepare(&self, id: &str, index: usize) -> Result<()> {
        let _permit = self
            .preparation
            .acquire()
            .await
            .map_err(|_| SshError::SessionClosed)?;
        let (local, abort, session, target, root_id, overwrite) = {
            let b = lock(&self.batches);
            let b = &b[id];
            let r = &b.roots[index];
            (
                r.local.clone(),
                r.abort.clone(),
                b.info.session_id.clone(),
                b.info.remote_directory.clone(),
                r.info.id.clone(),
                b.overwrite,
            )
        };
        let check = || {
            if abort.load(Ordering::SeqCst) {
                Err(SshError::TransferCancelled)
            } else {
                Ok(())
            }
        };
        check()?;
        let source = self.local.scan(&local, abort.clone()).await?;
        check()?;
        let destination = |relative: &str| {
            relative
                .split('/')
                .try_fold(target.clone(), |parent, name| child_path(&parent, name))
        };
        let mut entries = Vec::new();
        for file in source.files {
            entries.push(Entry {
                info: UploadItem {
                    id: uuid::Uuid::new_v4().to_string(),
                    batch_id: id.into(),
                    root_id: root_id.clone(),
                    relative_path: file.relative_path.clone(),
                    remote_path: destination(&file.relative_path)?,
                    total_bytes: file.size,
                    transferred_bytes: 0,
                    speed: 0.0,
                    status: "pending".into(),
                    error: None,
                    transfer_id: None,
                    source: Some(RemoteFile {
                        name: file.relative_path.rsplit('/').next().unwrap_or("").into(),
                        path: file.local_path.clone(),
                        file_type: FileType::File,
                        size: Some(file.size),
                        permissions: None,
                        owner_id: None,
                        owner_name: None,
                        is_directory: false,
                        modified_at: file.modified_at,
                    }),
                    target: None,
                },
                local: file.local_path,
                overwrite,
                resume: false,
                abort: Arc::new(AtomicBool::new(false)),
            });
        }
        let mut directories = source
            .directories
            .iter()
            .map(|d| destination(d))
            .collect::<Result<Vec<_>>>()?;
        directories.sort_by_key(|d| d.split('/').count());
        self.update(id, |b| {
            b.roots[index].info.is_directory = source.is_directory;
            b.roots[index].phase = "preparing".into();
            b.roots[index].entries = entries;
        });
        let browser = uuid::Uuid::new_v4().to_string();
        let result = async {
            self.files.open(&session, &browser).await?;
            let mut listings = HashMap::new();
            listings.insert(target.clone(), self.files.list(&browser, &target).await?);
            for directory in directories {
                check()?;
                let parent = directory
                    .rsplit_once('/')
                    .map(|p| if p.0.is_empty() { "/" } else { p.0 })
                    .ok_or(SshError::InvalidInput("远程目录无效".into()))?;
                let existing = listings
                    .get(parent)
                    .and_then(|l: &DirectoryListing| l.files.iter().find(|f| f.path == directory));
                if let Some(existing) = existing {
                    if existing.file_type != FileType::Directory {
                        return Err(SshError::InvalidInput(format!(
                            "目标不是普通目录：{directory}"
                        )));
                    }
                } else {
                    self.files.mkdir(&browser, &directory).await?;
                }
                listings.insert(
                    directory.clone(),
                    self.files.list(&browser, &directory).await?,
                );
            }
            check()?;
            self.update(id, |b| {
                mark_conflicts(&mut b.roots[index].entries, &listings);
                b.roots[index].phase.clear();
            });
            let policy = lock(&self.batches)[id].policy;
            if let Some(action) = policy {
                self.resolve(
                    id,
                    UploadResolution {
                        root_id: root_id.clone(),
                        item_id: String::new(),
                        action,
                        apply_all: true,
                        new_name: None,
                    },
                )
                .await?;
            }
            Ok(())
        }
        .await;
        let _ = self.files.close(&browser).await;
        result
    }
    async fn run_root(self: Arc<Self>, id: &str, index: usize) {
        if let Err(error) = self.prepare(id, index).await {
            self.update(id, |b| {
                let r = &mut b.roots[index];
                r.phase.clear();
                let cancelled =
                    r.abort.load(Ordering::SeqCst) || matches!(error, SshError::TransferCancelled);
                if cancelled {
                    r.abort.store(true, Ordering::SeqCst);
                } else {
                    r.info.error = Some(error.to_string());
                }
                for e in &mut r.entries {
                    if !terminal(&e.info.status) {
                        e.info.status = if cancelled { "cancelled" } else { "failed" }.into();
                        e.info.error = Some(error.to_string());
                    }
                }
            });
            return;
        }
        let (session, wake) = {
            let b = lock(&self.batches);
            (b[id].info.session_id.clone(), b[id].wake.clone())
        };
        let mut jobs = JoinSet::new();
        loop {
            let cancelled = {
                let b = lock(&self.batches);
                b[id].roots[index].abort.load(Ordering::SeqCst)
            };
            if cancelled {
                self.update(id, |b| {
                    for e in &mut b.roots[index].entries {
                        e.abort.store(true, Ordering::SeqCst);
                        if matches!(e.info.status.as_str(), "pending" | "awaitingConfirmation") {
                            e.info.status = "cancelled".into();
                        }
                    }
                });
            }
            if !self.files.is_connected(&session).await {
                self.update(id, |b| {
                    let r = &mut b.roots[index];
                    r.info.error = Some("SSH 已断开".into());
                    for e in &mut r.entries {
                        e.abort.store(true, Ordering::SeqCst);
                        if matches!(e.info.status.as_str(), "pending" | "awaitingConfirmation") {
                            e.info.status = "failed".into();
                            e.info.error = Some("SSH 已断开".into());
                        }
                    }
                });
            }
            let ready = {
                let b = lock(&self.batches);
                b[id].roots[index]
                    .entries
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| e.info.status == "pending")
                    .take(3 - jobs.len())
                    .map(|(i, _)| i)
                    .collect::<Vec<_>>()
            };
            for item in ready {
                self.update(id, |b| {
                    b.roots[index].entries[item].info.status = "queued".into();
                });
                let app = self.clone();
                let id = id.to_string();
                jobs.spawn(async move {
                    app.run_file(&id, index, item).await;
                });
            }
            let pending = {
                let b = lock(&self.batches);
                b[id].roots[index]
                    .entries
                    .iter()
                    .any(|e| !terminal(&e.info.status))
            };
            if jobs.is_empty() && !pending {
                break;
            }
            tokio::select! {
                result = jobs.join_next(), if !jobs.is_empty() => { if let Some(Err(error)) = result { self.update(id, |b| { b.roots[index].info.error = Some(error.to_string()); for e in &mut b.roots[index].entries { if !terminal(&e.info.status) { e.abort.store(true, Ordering::SeqCst); e.info.status = "failed".into(); } } }); } },
                _ = wake.notified() => (),
                _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => (),
            }
        }
        self.update(id, |_| {});
    }
    async fn run_file(self: Arc<Self>, id: &str, root: usize, item: usize) {
        let (request, abort) = {
            let b = lock(&self.batches);
            let batch = &b[id];
            let e = &batch.roots[root].entries[item];
            (
                TransferRequest {
                    session_id: batch.info.session_id.clone(),
                    direction: Direction::Upload,
                    local_path: e.local.clone(),
                    remote_path: e.info.remote_path.clone(),
                    overwrite: e.overwrite,
                    resume: e.resume,
                },
                e.abort.clone(),
            )
        };
        let app = self.clone();
        let batch_id = id.to_string();
        let progress: TransferProgress = Arc::new(move |t| {
            app.update(&batch_id, |b| {
                b.info.changed_root_id = Some(b.roots[root].info.id.clone());
                b.info.changed_item_id = Some(b.roots[root].entries[item].info.id.clone());
                let e = &mut b.roots[root].entries[item].info;
                if terminal(&e.status) {
                    return;
                }
                e.transfer_id = Some(t.transfer_id);
                e.transferred_bytes = e.transferred_bytes.max(t.transferred_bytes);
                if t.total_bytes > 0 {
                    e.total_bytes = t.total_bytes;
                }
                e.speed = t.speed;
                e.status = match t.status {
                    TransferStatus::Queued => "queued",
                    TransferStatus::Running => "running",
                    TransferStatus::Completed => "completed",
                    TransferStatus::Failed => "failed",
                    TransferStatus::Cancelled => "cancelled",
                }
                .into();
                e.error = t.error;
            })
        });
        let result = self
            .files
            .observed_upload(id.into(), request, progress, abort.clone())
            .await;
        self.update(id, |b| {
            let e = &mut b.roots[root].entries[item].info;
            e.speed = 0.0;
            if let Err(error) = result {
                e.status = if abort.load(Ordering::SeqCst)
                    || matches!(error, SshError::TransferCancelled)
                {
                    "cancelled"
                } else {
                    "failed"
                }
                .into();
                e.error = Some(error.to_string());
            }
        });
    }
    pub async fn shutdown(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        for id in self.snapshots().iter().map(|b| &b.id) {
            let _ = self.cancel(id, None, None);
        }
        self.tasks.close();
        self.tasks.wait().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn entry(status: &str, size: u64, transferred: u64) -> Entry {
        Entry {
            info: UploadItem {
                id: "item".into(),
                batch_id: "batch".into(),
                root_id: "root".into(),
                relative_path: "folder/file".into(),
                remote_path: "/folder/file".into(),
                total_bytes: size,
                transferred_bytes: transferred,
                speed: 10.0,
                status: status.into(),
                error: None,
                transfer_id: None,
                source: None,
                target: None,
            },
            local: "unused".into(),
            overwrite: false,
            resume: false,
            abort: Arc::new(AtomicBool::new(false)),
        }
    }
    fn root(entries: Vec<Entry>) -> Root {
        Root {
            info: UploadRoot {
                id: "root".into(),
                name: "folder".into(),
                is_directory: true,
                status: "pending".into(),
                total_bytes: 0,
                transferred_bytes: 0,
                progress: None,
                speed: 0.0,
                total_files: 0,
                completed_files: 0,
                failed_files: 0,
                skipped_files: 0,
                cancelled_files: 0,
                conflicts: 0,
                error: None,
            },
            local: "unused".into(),
            phase: String::new(),
            abort: Arc::new(AtomicBool::new(false)),
            entries,
        }
    }
    #[test]
    fn folder_progress_uses_bytes_and_handles_zero_empty_skip_and_failure() {
        let mut r = root(vec![entry("completed", 10, 10), entry("running", 90, 0)]);
        summarize(&mut r, false);
        assert_eq!(r.info.progress, Some(10.0));
        assert_eq!(r.info.speed, 10.0);
        r.entries[1].info.status = "skipped".into();
        summarize(&mut r, false);
        assert_eq!(r.info.progress, Some(100.0));
        assert_eq!(r.info.skipped_files, 1);
        let mut r = root(vec![entry("completed", 0, 0), entry("pending", 0, 0)]);
        summarize(&mut r, false);
        assert_eq!(r.info.progress, Some(50.0));
        r.entries[1].info.status = "failed".into();
        summarize(&mut r, false);
        assert_eq!(r.info.status, "failed");
        assert_eq!(r.info.failed_files, 1);
        let mut r = root(vec![]);
        r.phase = "scanning".into();
        summarize(&mut r, false);
        assert_eq!(r.info.progress, None);
        r.phase.clear();
        summarize(&mut r, false);
        assert_eq!(r.info.progress, Some(100.0));
        r.info.error = Some("scan failed".into());
        summarize(&mut r, false);
        assert_eq!(r.info.status, "failed");
        assert_eq!(r.info.progress, None);
    }
    #[test]
    fn batch_policy_does_not_publish_late_conflicts_as_waiting_for_confirmation() {
        let mut r = root(vec![entry("awaitingConfirmation", 10, 0)]);
        summarize(&mut r, false);
        assert_eq!(r.info.conflicts, 1);
        assert_eq!(r.info.status, "awaitingConfirmation");
        summarize(&mut r, true);
        assert_eq!(r.info.conflicts, 0);
        assert_eq!(r.info.status, "running");
        assert_eq!(r.entries[0].info.status, "awaitingConfirmation");
    }
    #[test]
    fn conflict_preparation_never_revives_a_cancelled_child() {
        let mut entries = vec![entry("cancelled", 10, 0)];
        entries[0].abort.store(true, Ordering::SeqCst);
        let listing = DirectoryListing {
            path: "/folder".into(),
            files: vec![RemoteFile {
                name: "file".into(),
                path: "/folder/file".into(),
                file_type: FileType::File,
                size: Some(10),
                permissions: None,
                owner_id: None,
                owner_name: None,
                modified_at: None,
                is_directory: false,
            }],
        };
        mark_conflicts(&mut entries, &HashMap::from([("/folder".into(), listing)]));
        assert_eq!(entries[0].info.status, "cancelled");
    }
}
