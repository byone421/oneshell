//! Loopback SSH + filesystem-backed SFTP fixture. This is not an OpenSSH interoperability test.
use super::*;
use crate::{
    domain::terminal::*,
    infrastructure::{
        database::Database,
        ssh::{host_key, terminal::TerminalManager},
    },
};
use russh_sftp::protocol::{self, Attrs, Data, Handle, Name, OpenFlags, Status, Version};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
};

#[derive(Default)]
struct Events(std::sync::Mutex<Vec<Transfer>>);
impl TransferEvents for Events {
    fn emit(&self, _: &str, t: &Transfer) {
        self.0.lock().unwrap().push(t.clone());
    }
}
struct SshEvents;
impl crate::domain::ssh::SshEvents for SshEvents {
    fn emit(&self, _: &str, _: &SshSession) {}
}
struct Output(tokio::sync::mpsc::UnboundedSender<TerminalPacket>);
impl TerminalOutput for Output {
    fn send(&self, packet: TerminalPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::TerminalError)
    }
}

#[derive(Clone)]
pub(super) struct FsState {
    pub(super) root: PathBuf,
    slow: Arc<AtomicBool>,
    fail: Arc<AtomicBool>,
    max_chunk: Arc<AtomicUsize>,
    channels: Arc<AtomicUsize>,
    closed: Arc<AtomicUsize>,
    no_posix_rename: Arc<AtomicBool>,
    write_offsets: Arc<std::sync::Mutex<Vec<u64>>>,
    permissions: Arc<std::sync::Mutex<HashMap<PathBuf, u32>>>,
    open_modes: Arc<std::sync::Mutex<Vec<Option<u32>>>>,
}
struct FsHandler {
    state: FsState,
    files: HashMap<String, std::fs::File>,
    dirs: HashSet<String>,
}
fn ok(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: String::new(),
        language_tag: String::new(),
    }
}
fn code(error: std::io::Error) -> StatusCode {
    if error.kind() == std::io::ErrorKind::NotFound {
        StatusCode::NoSuchFile
    } else {
        StatusCode::Failure
    }
}
impl FsHandler {
    fn path(&self, path: &str) -> PathBuf {
        self.state.root.join(path.trim_start_matches('/'))
    }
    fn attrs(&self, path: &Path) -> std::result::Result<FileAttributes, StatusCode> {
        let meta = std::fs::symlink_metadata(path).map_err(code)?;
        let mut attrs = FileAttributes::empty();
        attrs.size = Some(meta.len());
        attrs.mtime = Some(1_700_000_000);
        let default_mode = if meta.file_type().is_symlink() {
            0o120777
        } else if meta.is_dir() {
            0o040755
        } else {
            0o100644
        };
        attrs.permissions = Some(
            *self
                .state
                .permissions
                .lock()
                .unwrap()
                .get(path)
                .unwrap_or(&default_mode),
        );
        Ok(attrs)
    }
}
impl russh_sftp::server::Handler for FsHandler {
    type Error = StatusCode;
    fn unimplemented(&self) -> StatusCode {
        StatusCode::OpUnsupported
    }
    async fn init(
        &mut self,
        _: u32,
        _: HashMap<String, String>,
    ) -> std::result::Result<Version, StatusCode> {
        let mut version = Version::new();
        if !self.state.no_posix_rename.load(Ordering::SeqCst) {
            version
                .extensions
                .insert("posix-rename@openssh.com".into(), "1".into());
        }
        Ok(version)
    }
    async fn realpath(&mut self, id: u32, path: String) -> std::result::Result<Name, StatusCode> {
        let path = if path == "." { "/".into() } else { path };
        self.attrs(&self.path(&path))?;
        Ok(Name {
            id,
            files: vec![protocol::File::dummy(path)],
        })
    }
    async fn lstat(&mut self, id: u32, path: String) -> std::result::Result<Attrs, StatusCode> {
        Ok(Attrs {
            id,
            attrs: self.attrs(&self.path(&path))?,
        })
    }
    async fn opendir(&mut self, id: u32, path: String) -> std::result::Result<Handle, StatusCode> {
        if !self.path(&path).is_dir() {
            return Err(StatusCode::NoSuchFile);
        }
        self.dirs.remove(&path);
        Ok(Handle { id, handle: path })
    }
    async fn readdir(&mut self, id: u32, handle: String) -> std::result::Result<Name, StatusCode> {
        if !self.dirs.insert(handle.clone()) {
            return Err(StatusCode::Eof);
        }
        let files = std::fs::read_dir(self.path(&handle))
            .map_err(code)?
            .map(|entry| {
                let entry = entry.map_err(code)?;
                Ok(protocol::File::new(
                    entry.file_name().to_string_lossy(),
                    self.attrs(&entry.path())?,
                ))
            })
            .collect::<std::result::Result<Vec<_>, StatusCode>>()?;
        Ok(Name { id, files })
    }
    async fn mkdir(
        &mut self,
        id: u32,
        path: String,
        _: FileAttributes,
    ) -> std::result::Result<Status, StatusCode> {
        std::fs::create_dir(self.path(&path)).map_err(code)?;
        Ok(ok(id))
    }
    async fn setstat(
        &mut self,
        id: u32,
        path: String,
        attrs: FileAttributes,
    ) -> std::result::Result<Status, StatusCode> {
        if let Some(mode) = attrs.permissions {
            self.state
                .permissions
                .lock()
                .unwrap()
                .insert(self.path(&path), mode);
        }
        Ok(ok(id))
    }
    async fn rmdir(&mut self, id: u32, path: String) -> std::result::Result<Status, StatusCode> {
        std::fs::remove_dir(self.path(&path)).map_err(code)?;
        Ok(ok(id))
    }
    async fn remove(&mut self, id: u32, path: String) -> std::result::Result<Status, StatusCode> {
        std::fs::remove_file(self.path(&path)).map_err(code)?;
        Ok(ok(id))
    }
    async fn rename(
        &mut self,
        id: u32,
        from: String,
        to: String,
    ) -> std::result::Result<Status, StatusCode> {
        if self.path(&to).exists() {
            return Err(StatusCode::Failure);
        }
        std::fs::rename(self.path(&from), self.path(&to)).map_err(code)?;
        Ok(ok(id))
    }
    async fn extended(
        &mut self,
        id: u32,
        request: String,
        data: Vec<u8>,
    ) -> std::result::Result<Packet, StatusCode> {
        assert_eq!(request, "posix-rename@openssh.com");
        let mut cursor = std::io::Cursor::new(data);
        let mut paths = Vec::new();
        for _ in 0..2 {
            let mut length = [0; 4];
            cursor.read_exact(&mut length).unwrap();
            let mut bytes = vec![0; u32::from_be_bytes(length) as usize];
            cursor.read_exact(&mut bytes).unwrap();
            paths.push(String::from_utf8(bytes).unwrap());
        }
        std::fs::rename(self.path(&paths[0]), self.path(&paths[1])).map_err(code)?;
        Ok(Packet::Status(ok(id)))
    }
    async fn open(
        &mut self,
        id: u32,
        path: String,
        flags: OpenFlags,
        attrs: FileAttributes,
    ) -> std::result::Result<Handle, StatusCode> {
        if flags.contains(OpenFlags::CREATE) {
            self.state
                .open_modes
                .lock()
                .unwrap()
                .push(attrs.permissions);
        }
        let file = std::fs::OpenOptions::new()
            .read(flags.contains(OpenFlags::READ))
            .write(flags.contains(OpenFlags::WRITE))
            .create_new(flags.contains(OpenFlags::EXCLUDE))
            .open(self.path(&path))
            .map_err(code)?;
        let handle = uuid::Uuid::new_v4().to_string();
        self.files.insert(handle.clone(), file);
        Ok(Handle { id, handle })
    }
    async fn fstat(&mut self, id: u32, handle: String) -> std::result::Result<Attrs, StatusCode> {
        let meta = self
            .files
            .get(&handle)
            .ok_or(StatusCode::Failure)?
            .metadata()
            .map_err(code)?;
        let mut attrs = FileAttributes::empty();
        attrs.size = Some(meta.len());
        attrs.permissions = Some(0o100644);
        Ok(Attrs { id, attrs })
    }
    async fn fsetstat(
        &mut self,
        id: u32,
        _: String,
        attrs: FileAttributes,
    ) -> std::result::Result<Status, StatusCode> {
        assert_eq!(attrs.permissions, Some(0o644));
        Ok(ok(id))
    }
    async fn close(&mut self, id: u32, handle: String) -> std::result::Result<Status, StatusCode> {
        self.files.remove(&handle);
        Ok(ok(id))
    }
    async fn write(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        data: Vec<u8>,
    ) -> std::result::Result<Status, StatusCode> {
        self.state.max_chunk.fetch_max(data.len(), Ordering::SeqCst);
        self.state.write_offsets.lock().unwrap().push(offset);
        if self.state.slow.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        if self.state.fail.load(Ordering::SeqCst) {
            return Err(StatusCode::Failure);
        }
        let file = self.files.get_mut(&handle).ok_or(StatusCode::Failure)?;
        file.seek(SeekFrom::Start(offset)).map_err(code)?;
        file.write_all(&data).map_err(code)?;
        Ok(ok(id))
    }
    async fn read(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        length: u32,
    ) -> std::result::Result<Data, StatusCode> {
        self.state
            .max_chunk
            .fetch_max(length as usize, Ordering::SeqCst);
        if self.state.slow.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        if self.state.fail.load(Ordering::SeqCst) {
            return Err(StatusCode::Failure);
        }
        let file = self.files.get_mut(&handle).ok_or(StatusCode::Failure)?;
        file.seek(SeekFrom::Start(offset)).map_err(code)?;
        let mut data = vec![0; length as usize];
        let count = file.read(&mut data).map_err(code)?;
        if count == 0 {
            return Err(StatusCode::Eof);
        }
        data.truncate(count);
        Ok(Data { id, data })
    }
}
struct SshHandler {
    state: FsState,
    pending: HashMap<russh::ChannelId, russh::Channel<russh::server::Msg>>,
    sftp: HashSet<russh::ChannelId>,
}
impl russh::server::Handler for SshHandler {
    type Error = russh::Error;
    async fn channel_close(
        &mut self,
        id: russh::ChannelId,
        _: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        self.pending.remove(&id);
        self.state.closed.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
    async fn auth_password(
        &mut self,
        _: &str,
        _: &str,
    ) -> std::result::Result<russh::server::Auth, russh::Error> {
        Ok(russh::server::Auth::Accept)
    }
    async fn channel_open_session(
        &mut self,
        channel: russh::Channel<russh::server::Msg>,
        reply: russh::server::ChannelOpenHandle,
        _: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        self.state.channels.fetch_add(1, Ordering::SeqCst);
        self.pending.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }
    async fn subsystem_request(
        &mut self,
        id: russh::ChannelId,
        name: &str,
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        assert_eq!(name, "sftp");
        self.sftp.insert(id);
        session.channel_success(id)?;
        let channel = self.pending.remove(&id).unwrap();
        russh_sftp::server::run(
            channel.into_stream(),
            FsHandler {
                state: self.state.clone(),
                files: HashMap::new(),
                dirs: HashSet::new(),
            },
        )
        .await;
        Ok(())
    }
    async fn pty_request(
        &mut self,
        id: russh::ChannelId,
        _: &str,
        _: u32,
        _: u32,
        _: u32,
        _: u32,
        _: &[(russh::Pty, u32)],
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        self.pending.remove(&id);
        session.channel_success(id)?;
        Ok(())
    }
    async fn shell_request(
        &mut self,
        id: russh::ChannelId,
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        session.channel_success(id)?;
        Ok(())
    }
    async fn data(
        &mut self,
        id: russh::ChannelId,
        data: &[u8],
        session: &mut russh::server::Session,
    ) -> std::result::Result<(), russh::Error> {
        if !self.sftp.contains(&id) {
            session.data(id, data.to_vec())?;
        }
        Ok(())
    }
}
pub(super) struct Fixture {
    _root: tempfile::TempDir,
    pub(super) state: FsState,
    pub(super) manager: SftpManager,
    pub(super) sessions: Arc<SessionManager>,
    events: Arc<Events>,
    db: Arc<Database>,
    server: tokio::task::JoinHandle<()>,
}
impl Fixture {
    pub(super) async fn start() -> Self {
        let root = tempfile::tempdir().unwrap();
        let state = FsState {
            root: root.path().to_owned(),
            slow: Arc::default(),
            fail: Arc::default(),
            max_chunk: Arc::default(),
            channels: Arc::default(),
            closed: Arc::default(),
            no_posix_rename: Arc::default(),
            write_offsets: Arc::default(),
            permissions: Arc::default(),
            open_modes: Arc::default(),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key =
            russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519)
                .unwrap();
        let db = Arc::new(Database::open(Path::new(":memory:")).await.unwrap());
        db.trust(&host_key::from_public_key("127.0.0.1", port, key.public_key()).unwrap())
            .await
            .unwrap();
        let handler = SshHandler {
            state: state.clone(),
            pending: HashMap::new(),
            sftp: HashSet::new(),
        };
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let config = russh::server::Config {
                keys: vec![key],
                ..Default::default()
            };
            let running = russh::server::run_stream(Arc::new(config), stream, handler)
                .await
                .unwrap();
            let _ = running.await;
        });
        let sessions = Arc::new(SessionManager::new(db.clone(), Arc::new(SshEvents)));
        sessions.reserve("session", "server").await.unwrap();
        sessions
            .establish(
                "session",
                SshConnectionOptions {
                    host: "127.0.0.1".into(),
                    port,
                    username: "test".into(),
                    auth_type: AuthType::Password,
                    credential_ref: None,
                    private_key_path: None,
                    passphrase_ref: None,
                    connect_timeout: Duration::from_secs(10),
                    ssh_options: SshAdvancedOptions::default(),
                    proxy_jump: None,
                },
                SshSecrets {
                    password: Some(zeroize::Zeroizing::new("test".into())),
                    passphrase: None,
                },
            )
            .await
            .unwrap();
        let events = Arc::new(Events::default());
        let manager = SftpManager::new(sessions.clone(), db.clone(), events.clone());
        Self {
            _root: root,
            state,
            manager,
            sessions,
            events,
            db,
            server,
        }
    }
    async fn wait(&self, id: &str) -> Transfer {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if let Some(info) = self
                    .events
                    .0
                    .lock()
                    .unwrap()
                    .iter()
                    .rev()
                    .find(|t| {
                        t.transfer_id == id
                            && !matches!(t.status, TransferStatus::Running | TransferStatus::Queued)
                    })
                    .cloned()
                {
                    return info;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap()
    }
    pub(super) async fn stop(self) {
        self.manager.shutdown().await;
        self.sessions.shutdown().await;
        tokio::time::timeout(Duration::from_secs(5), self.server)
            .await
            .unwrap()
            .unwrap();
    }
    fn request(&self, direction: Direction, local: &Path, remote: &str) -> TransferRequest {
        TransferRequest {
            session_id: "session".into(),
            direction,
            local_path: local.to_string_lossy().into(),
            remote_path: remote.into(),
            overwrite: false,
            resume: false,
        }
    }
}

#[tokio::test]
async fn download_directory_preserves_tree_and_existing_target() {
    let fixture = Fixture::start().await;
    let root = fixture.state.root.join("tree");
    std::fs::create_dir_all(root.join("nested")).unwrap();
    std::fs::create_dir_all(root.join("empty")).unwrap();
    std::fs::write(root.join("nested").join("file.txt"), b"contents").unwrap();
    let local = tempfile::tempdir().unwrap();
    let target = local.path().join("tree");
    let request = fixture.request(Direction::Download, &target, "/tree");
    let transfer = fixture.manager.transfer(request.clone()).await.unwrap();
    assert_eq!(
        fixture.wait(&transfer.transfer_id).await.status,
        TransferStatus::Completed
    );
    assert_eq!(
        std::fs::read(target.join("nested").join("file.txt")).unwrap(),
        b"contents"
    );
    assert!(target.join("empty").is_dir());
    assert!(matches!(
        fixture.manager.transfer(request).await,
        Err(SshError::FileExists)
    ));
    fixture.stop().await;
}

#[tokio::test]
async fn resume_checks_existing_content_and_preserves_mismatches_in_both_directions() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let path = local.path().join("resume.txt");
    let remote = fixture.state.root.join("resume.txt");
    for direction in [Direction::Upload, Direction::Download] {
        for (source, target, succeeds) in [
            (&b"prefix-tail"[..], &b"prefix"[..], true),
            (&b"prefix-tail"[..], &b"wrong"[..], false),
            (&b"tiny"[..], &b"too-long-target"[..], false),
        ] {
            if direction == Direction::Upload {
                std::fs::write(&path, source).unwrap();
                std::fs::write(&remote, target).unwrap();
            } else {
                std::fs::write(&remote, source).unwrap();
                std::fs::write(&path, target).unwrap();
            }
            let mut request = fixture.request(direction, &path, "/resume.txt");
            fixture.state.write_offsets.lock().unwrap().clear();
            request.resume = true;
            let inspection = fixture.manager.inspect_transfer(&request).await.unwrap();
            assert_eq!(inspection.source.size, Some(source.len() as u64));
            assert_eq!(inspection.target.unwrap().size, Some(target.len() as u64));
            let transfer = fixture.manager.transfer(request).await.unwrap();
            let result = fixture.wait(&transfer.transfer_id).await;
            assert_eq!(
                result.status == TransferStatus::Completed,
                succeeds,
                "{:?}",
                result.error
            );
            let actual = std::fs::read(if direction == Direction::Upload {
                &remote
            } else {
                &path
            })
            .unwrap();
            assert_eq!(actual, if succeeds { source } else { target });
            if direction == Direction::Upload && succeeds {
                assert_eq!(
                    *fixture.state.write_offsets.lock().unwrap(),
                    vec![target.len() as u64]
                );
            }
        }
    }
    assert!(!std::fs::read_dir(local.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with(".part")));
    fixture.stop().await;
}

#[tokio::test]
async fn directory_crud_streaming_roundtrip_and_terminal_are_independent() {
    let fixture = Fixture::start().await;
    std::fs::create_dir(fixture.state.root.join("目录")).unwrap();
    std::fs::write(fixture.state.root.join(".隐藏 文件"), b"hidden").unwrap();
    let delete_tree = fixture.state.root.join("待删除").join("子目录");
    std::fs::create_dir_all(&delete_tree).unwrap();
    std::fs::write(delete_tree.join("nested.txt"), b"nested").unwrap();
    std::fs::write(fixture.state.root.join("待删除").join("root.txt"), b"root").unwrap();
    #[cfg(unix)]
    {
        let outside = fixture.state.root.join("outside.txt");
        std::fs::write(&outside, b"keep").unwrap();
        std::os::unix::fs::symlink(&outside, delete_tree.join("link.txt")).unwrap();
    }
    let listing = fixture.manager.open("session", "browser").await.unwrap();
    assert!(listing.files[0].is_directory);
    assert!(listing.files.iter().any(|f| f.name == ".隐藏 文件"));
    fixture
        .manager
        .mkdir("browser", "/新建 目录")
        .await
        .unwrap();
    fixture
        .manager
        .create_file("browser", "/新建 文件.txt")
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(fixture.state.root.join("新建 文件.txt")).unwrap(),
        b""
    );
    assert_eq!(
        fixture
            .manager
            .list("browser", "/新建 目录")
            .await
            .unwrap()
            .path,
        "/新建 目录"
    );
    fixture.manager.remove("browser", "/待删除").await.unwrap();
    assert!(!fixture.state.root.join("待删除").exists());
    #[cfg(unix)]
    assert_eq!(
        std::fs::read(fixture.state.root.join("outside.txt")).unwrap(),
        b"keep"
    );
    let local = tempfile::tempdir().unwrap();
    for size in [0, 13, 8 * 1024 * 1024] {
        let bytes: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
        let source = local.path().join("源 文件");
        std::fs::write(&source, &bytes).unwrap();
        let remote = format!("/新建 目录/中文 文件 {size}");
        let upload = fixture
            .manager
            .transfer(fixture.request(Direction::Upload, &source, &remote))
            .await
            .unwrap();
        let complete = fixture.wait(&upload.transfer_id).await;
        assert_eq!(
            complete.status,
            TransferStatus::Completed,
            "{:?}",
            complete.error
        );
        assert_eq!(complete.transferred_bytes, size as u64);
        let attrs = fixture.manager.stat("browser", &remote).await.unwrap();
        assert_eq!(attrs.size, Some(size as u64));
        assert!(attrs.permissions.is_some() && attrs.modified_at.is_some());
        let target = local.path().join(format!("下载 文件 {size}"));
        let download = fixture
            .manager
            .transfer(fixture.request(Direction::Download, &target, &remote))
            .await
            .unwrap();
        assert_eq!(
            fixture.wait(&download.transfer_id).await.status,
            TransferStatus::Completed
        );
        assert_eq!(std::fs::read(target).unwrap(), bytes);
        fixture
            .manager
            .rename("browser", &remote, &format!("{remote} renamed"))
            .await
            .unwrap();
        fixture
            .manager
            .remove("browser", &format!("{remote} renamed"))
            .await
            .unwrap();
    }
    let terminals = TerminalManager::new(fixture.sessions.clone());
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    terminals
        .open(
            "session",
            "pty",
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(Output(sender)),
        )
        .await
        .unwrap();
    fixture.manager.list("browser", "/").await.unwrap();
    fixture.manager.close("browser").await.unwrap();
    terminals
        .write("session", "pty", "中文 PTY".as_bytes().to_vec())
        .await
        .unwrap();
    let packet = tokio::time::timeout(Duration::from_secs(5), receiver.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(packet.data, "中文 PTY".as_bytes());
    assert!(!packet.closed);
    terminals.shutdown().await;
    assert_eq!(
        fixture.sessions.get("session").await.unwrap().status,
        SshConnectionStatus::Connected
    );
    assert!(fixture.state.max_chunk.load(Ordering::SeqCst) <= 65536);
    assert!(fixture.db.list_transfers().await.unwrap().len() >= 6);
    fixture
        .manager
        .remove("missing-browser", "/x")
        .await
        .unwrap_err();
    fixture.stop().await;
}

#[tokio::test]
async fn permissions_can_be_changed_recursively_without_following_symlinks() {
    let fixture = Fixture::start().await;
    let nested = fixture.state.root.join("permissions").join("nested");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(nested.join("file.txt"), b"content").unwrap();
    #[cfg(unix)]
    {
        let outside = fixture.state.root.join("outside.txt");
        std::fs::write(&outside, b"outside").unwrap();
        std::os::unix::fs::symlink(&outside, nested.join("link.txt")).unwrap();
    }
    fixture
        .manager
        .open("session", "permissions-browser")
        .await
        .unwrap();

    fixture
        .manager
        .change_permissions("permissions-browser", "/permissions", 0o700, false)
        .await
        .unwrap();
    assert_eq!(
        fixture
            .manager
            .stat("permissions-browser", "/permissions")
            .await
            .unwrap()
            .permissions
            .unwrap()
            & 0o777,
        0o700
    );
    assert_eq!(
        fixture
            .manager
            .stat("permissions-browser", "/permissions/nested/file.txt")
            .await
            .unwrap()
            .permissions
            .unwrap()
            & 0o777,
        0o644
    );

    fixture
        .manager
        .change_permissions("permissions-browser", "/permissions", 0o750, true)
        .await
        .unwrap();
    for path in [
        "/permissions",
        "/permissions/nested",
        "/permissions/nested/file.txt",
    ] {
        assert_eq!(
            fixture
                .manager
                .stat("permissions-browser", path)
                .await
                .unwrap()
                .permissions
                .unwrap()
                & 0o777,
            0o750
        );
    }
    #[cfg(unix)]
    {
        assert_eq!(
            fixture
                .manager
                .stat("permissions-browser", "/permissions/nested/link.txt")
                .await
                .unwrap()
                .permissions
                .unwrap()
                & 0o777,
            0o777
        );
        assert_eq!(
            fixture
                .manager
                .stat("permissions-browser", "/outside.txt")
                .await
                .unwrap()
                .permissions
                .unwrap()
                & 0o777,
            0o644
        );
    }
    fixture.manager.close("permissions-browser").await.unwrap();
    fixture.stop().await;
}

#[tokio::test]
async fn edit_reads_utf8_and_saves_atomically_only_when_the_remote_version_matches() {
    let fixture = Fixture::start().await;
    let remote_file = fixture.state.root.join("edit.txt");
    std::fs::write(&remote_file, b"before\r\n").unwrap();
    fixture
        .manager
        .open("session", "edit-browser")
        .await
        .unwrap();

    let original = fixture
        .manager
        .read_file("edit-browser", "/edit.txt")
        .await
        .unwrap();
    let version = fingerprint(&original);
    assert_eq!(original, b"before\r\n");
    assert!(matches!(
        fixture
            .manager
            .write_file(
                "edit-browser",
                "/edit.txt",
                b"stale".to_vec(),
                "wrong-version",
                false
            )
            .await,
        Err(SshError::FileChanged)
    ));
    assert_eq!(std::fs::read(&remote_file).unwrap(), b"before\r\n");

    let saved = fixture
        .manager
        .write_file(
            "edit-browser",
            "/edit.txt",
            b"after\r\n".to_vec(),
            &version,
            false,
        )
        .await
        .unwrap();
    assert_eq!(saved, fingerprint(b"after\r\n"));
    assert_eq!(std::fs::read(&remote_file).unwrap(), b"after\r\n");
    assert!(!std::fs::read_dir(&fixture.state.root)
        .unwrap()
        .any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains("oneshell-")));

    std::fs::write(&remote_file, vec![b'x'; 2 * 1024 * 1024 + 1]).unwrap();
    assert!(matches!(
        fixture.manager.read_file("edit-browser", "/edit.txt").await,
        Err(SshError::EditFileTooLarge)
    ));
    fixture.manager.close("edit-browser").await.unwrap();
}

#[tokio::test]
async fn external_edit_stages_large_files_and_uploads_by_remote_and_local_fingerprints() {
    let fixture = Fixture::start().await;
    let remote_file = fixture.state.root.join("large.dat");
    let original = vec![b'a'; 3 * 1024 * 1024];
    std::fs::write(&remote_file, &original).unwrap();
    fixture
        .manager
        .open("session", "external-browser")
        .await
        .unwrap();
    let local = tempfile::tempdir().unwrap();
    let staged = local.path().join("large.dat");
    let original_fingerprint = fixture
        .manager
        .stage_external_file("external-browser", "/large.dat", &staged)
        .await
        .unwrap();
    assert_eq!(original_fingerprint, fingerprint(&original));
    assert_eq!(std::fs::read(&staged).unwrap(), original);

    std::fs::write(&staged, b"edited externally").unwrap();
    let local_fingerprint = fingerprint(b"edited externally");
    let saved = fixture
        .manager
        .write_file_from_local(
            "external-browser",
            "/large.dat",
            &staged,
            &original_fingerprint,
            &local_fingerprint,
            false,
        )
        .await
        .unwrap();
    assert_eq!(saved, local_fingerprint);
    assert_eq!(std::fs::read(&remote_file).unwrap(), b"edited externally");
    fixture.manager.close("external-browser").await.unwrap();
}

#[tokio::test]
async fn overwrite_authorization_still_allows_new_uploads_without_posix_rename() {
    let fixture = Fixture::start().await;
    fixture.state.no_posix_rename.store(true, Ordering::SeqCst);
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("source");
    std::fs::write(&source, b"new").unwrap();
    let mut request = fixture.request(Direction::Upload, &source, "/new-file");
    request.overwrite = true;
    let upload = fixture.manager.transfer(request.clone()).await.unwrap();
    assert_eq!(
        fixture.wait(&upload.transfer_id).await.status,
        TransferStatus::Completed
    );
    assert_eq!(
        std::fs::read(fixture.state.root.join("new-file")).unwrap(),
        b"new"
    );
    assert_eq!(*fixture.state.open_modes.lock().unwrap(), vec![Some(0o666)]);
    std::fs::write(&source, b"replacement").unwrap();
    let overwrite = fixture.manager.transfer(request).await.unwrap();
    assert_eq!(
        fixture.wait(&overwrite.transfer_id).await.status,
        TransferStatus::Failed
    );
    assert_eq!(
        std::fs::read(fixture.state.root.join("new-file")).unwrap(),
        b"new"
    );
    fixture.stop().await;
}

#[tokio::test]
async fn cancelled_failed_and_overwrite_transfers_preserve_existing_files() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("source");
    std::fs::write(&source, vec![7; 4 * 1024 * 1024]).unwrap();
    let remote = fixture.state.root.join("existing");
    std::fs::write(&remote, b"original").unwrap();
    let mut request = fixture.request(Direction::Upload, &source, "/existing");
    let t = fixture.manager.transfer(request.clone()).await.unwrap();
    assert_eq!(
        fixture.wait(&t.transfer_id).await.status,
        TransferStatus::Failed
    );
    assert_eq!(std::fs::read(&remote).unwrap(), b"original");
    request.overwrite = true;
    fixture.state.slow.store(true, Ordering::SeqCst);
    let upload = fixture.manager.transfer(request.clone()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    fixture.manager.cancel(&upload.transfer_id).await.unwrap();
    assert_eq!(
        fixture.wait(&upload.transfer_id).await.status,
        TransferStatus::Cancelled
    );
    assert_eq!(std::fs::read(&remote).unwrap(), b"original");
    assert!(!std::fs::read_dir(&fixture.state.root).unwrap().any(|p| p
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with(".part")));
    fixture.state.slow.store(false, Ordering::SeqCst);
    fixture.state.fail.store(true, Ordering::SeqCst);
    let failed = fixture.manager.transfer(request.clone()).await.unwrap();
    assert_eq!(
        fixture.wait(&failed.transfer_id).await.status,
        TransferStatus::Failed
    );
    assert_eq!(std::fs::read(&remote).unwrap(), b"original");
    fixture.state.fail.store(false, Ordering::SeqCst);
    let replaced = fixture.manager.transfer(request).await.unwrap();
    assert_eq!(
        fixture.wait(&replaced.transfer_id).await.status,
        TransferStatus::Completed
    );
    assert_eq!(std::fs::metadata(&remote).unwrap().len(), 4 * 1024 * 1024);
    let target = local.path().join("target");
    std::fs::write(&target, b"keep").unwrap();
    let mut download_request = fixture.request(Direction::Download, &target, "/existing");
    assert!(matches!(
        fixture.manager.transfer(download_request.clone()).await,
        Err(SshError::FileExists)
    ));
    download_request.overwrite = true;
    fixture.state.slow.store(true, Ordering::SeqCst);
    let download = fixture
        .manager
        .transfer(download_request.clone())
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    fixture.manager.cancel(&download.transfer_id).await.unwrap();
    assert_eq!(
        fixture.wait(&download.transfer_id).await.status,
        TransferStatus::Cancelled
    );
    assert_eq!(std::fs::read(&target).unwrap(), b"keep");
    assert_eq!(std::fs::read_dir(local.path()).unwrap().count(), 2);
    fixture.state.slow.store(false, Ordering::SeqCst);
    let final_download = fixture.manager.transfer(download_request).await.unwrap();
    assert_eq!(
        fixture.wait(&final_download.transfer_id).await.status,
        TransferStatus::Completed
    );
    assert_eq!(std::fs::metadata(&target).unwrap().len(), 4 * 1024 * 1024);
    fixture.stop().await;
}

#[tokio::test]
async fn local_commit_never_clobbers_unconfirmed_destination() {
    let local = tempfile::tempdir().unwrap();
    let temp = local.path().join("temp");
    let target = local.path().join("target");
    std::fs::write(&temp, b"new").unwrap();
    std::fs::write(&target, b"old").unwrap();
    assert!(matches!(
        transfer::commit_local(&temp, &target, false).await,
        Err(SshError::FileExists)
    ));
    assert_eq!(std::fs::read(&target).unwrap(), b"old");
    transfer::commit_local(&temp, &target, true).await.unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"new");
}

#[test]
fn types_do_not_misclassify_special_files_or_symlinks() {
    for (mode, expected) in [
        (0o040755, FileType::Directory),
        (0o100644, FileType::File),
        (0o120777, FileType::Symlink),
        (0o060600, FileType::Unknown),
        (0o010600, FileType::Unknown),
        (0o140600, FileType::Unknown),
    ] {
        let mut attrs = FileAttributes::empty();
        attrs.permissions = Some(mode);
        assert_eq!(remote_file("/文件".into(), attrs).file_type, expected);
    }
}

#[tokio::test]
async fn concurrent_tasks_are_bounded_and_queued_tasks_cancel_without_opening_channels() {
    let fixture = Fixture::start().await;
    fixture.state.slow.store(true, Ordering::SeqCst);
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("source");
    std::fs::write(&source, vec![9; 4 * 1024 * 1024]).unwrap();
    let mut transfers = Vec::new();
    for index in 0..6 {
        transfers.push(
            fixture
                .manager
                .transfer(fixture.request(Direction::Upload, &source, &format!("/file-{index}")))
                .await
                .unwrap(),
        );
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if fixture
                .events
                .0
                .lock()
                .unwrap()
                .iter()
                .filter(|t| t.status == TransferStatus::Running)
                .count()
                >= 3
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fixture.state.channels.load(Ordering::SeqCst), 3);
    for t in transfers.iter().skip(3) {
        fixture.manager.cancel(&t.transfer_id).await.unwrap();
    }
    for t in transfers.iter().skip(3) {
        assert_eq!(
            fixture.wait(&t.transfer_id).await.status,
            TransferStatus::Cancelled
        );
    }
    assert_eq!(fixture.state.channels.load(Ordering::SeqCst), 3);
    for t in transfers.iter().take(3) {
        fixture.manager.cancel(&t.transfer_id).await.unwrap();
    }
    for t in transfers.iter().take(3) {
        assert_eq!(
            fixture.wait(&t.transfer_id).await.status,
            TransferStatus::Cancelled
        );
    }
    assert_eq!(std::fs::read_dir(&fixture.state.root).unwrap().count(), 0);
    fixture.stop().await;
}

#[tokio::test]
async fn folder_selection_scans_nested_hidden_unicode_and_empty_directories() {
    use crate::domain::upload::LocalFiles;
    let local = tempfile::tempdir().unwrap();
    let root = local.path().join("项目 文件");
    std::fs::create_dir_all(root.join("子目录")).unwrap();
    std::fs::create_dir_all(root.join("empty")).unwrap();
    std::fs::write(root.join(".hidden"), b"hidden").unwrap();
    std::fs::write(root.join("子目录").join("中文.txt"), b"data").unwrap();
    let filesystem = crate::infrastructure::local_files::NativeLocalFiles {
        home: local.path().to_owned(),
    };
    let listing = filesystem.list(Some(root.to_str().unwrap())).await.unwrap();
    assert_eq!(
        listing
            .files
            .iter()
            .filter(|f| f.kind == "directory")
            .count(),
        2
    );
    assert!(listing
        .files
        .iter()
        .any(|f| f.name == ".hidden" && f.size == 6));
    assert!(listing.parent.is_some());
    let mut folder = filesystem
        .scan(root.to_str().unwrap(), Arc::new(AtomicBool::new(false)))
        .await
        .unwrap();
    folder.directories.sort();
    assert!(folder.is_directory);
    assert_eq!(
        folder.directories,
        ["项目 文件", "项目 文件/empty", "项目 文件/子目录"]
    );
    folder
        .files
        .sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    assert_eq!(
        folder
            .files
            .iter()
            .map(|f| f.relative_path.as_str())
            .collect::<Vec<_>>(),
        ["项目 文件/.hidden", "项目 文件/子目录/中文.txt"]
    );
    for file in folder.files {
        assert!(std::path::Path::new(&file.local_path).is_file());
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(local.path(), root.join("outside")).unwrap();
        assert!(filesystem
            .scan(root.to_str().unwrap(), Arc::new(AtomicBool::new(false)))
            .await
            .is_err());
    }
}

#[tokio::test]
async fn full_queue_waits_for_capacity_and_waiters_stop_on_disconnect() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("source");
    std::fs::write(&source, b"bulk data").unwrap();
    let reserved = fixture
        .manager
        .queue_slots
        .clone()
        .acquire_many_owned(100)
        .await
        .unwrap();
    let mut pending = Box::pin(fixture.manager.transfer(fixture.request(
        Direction::Upload,
        &source,
        "/queued",
    )));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), pending.as_mut())
            .await
            .is_err()
    );
    assert_eq!(fixture.state.channels.load(Ordering::SeqCst), 0);
    drop(reserved);
    let transfer = tokio::time::timeout(Duration::from_secs(5), pending)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        fixture.wait(&transfer.transfer_id).await.status,
        TransferStatus::Completed
    );
    assert_eq!(
        std::fs::read(fixture.state.root.join("queued")).unwrap(),
        b"bulk data"
    );

    let _reserved = fixture
        .manager
        .queue_slots
        .clone()
        .acquire_many_owned(100)
        .await
        .unwrap();
    let mut pending = Box::pin(fixture.manager.transfer(fixture.request(
        Direction::Upload,
        &source,
        "/cancelled",
    )));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), pending.as_mut())
            .await
            .is_err()
    );
    fixture.sessions.disconnect("session").await.unwrap();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), pending)
            .await
            .unwrap(),
        Err(SshError::SessionClosed)
    ));
    fixture.stop().await;
}

#[tokio::test]
async fn connection_interruption_finishes_tasks_and_preserves_destination() {
    let fixture = Fixture::start().await;
    fixture.state.slow.store(true, Ordering::SeqCst);
    let local = tempfile::tempdir().unwrap();
    let target = local.path().join("target");
    std::fs::write(fixture.state.root.join("source"), vec![8; 4 * 1024 * 1024]).unwrap();
    std::fs::write(&target, b"original").unwrap();
    let mut request = fixture.request(Direction::Download, &target, "/source");
    request.overwrite = true;
    let transfer = fixture.manager.transfer(request).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    fixture.sessions.disconnect("session").await.unwrap();
    let result = fixture.wait(&transfer.transfer_id).await;
    assert!(matches!(
        result.status,
        TransferStatus::Cancelled | TransferStatus::Failed
    ));
    assert_eq!(std::fs::read(&target).unwrap(), b"original");
    assert_eq!(std::fs::read_dir(local.path()).unwrap().count(), 1);
    fixture.stop().await;
}

#[tokio::test]
async fn restart_reconciles_unfinished_persisted_transfers() {
    let local = tempfile::tempdir().unwrap();
    let path = local.path().join("history.db");
    let db = Database::open(&path).await.unwrap();
    let transfer = Transfer {
        transfer_id: "interrupted".into(),
        session_id: "s".into(),
        server_id: "server".into(),
        direction: Direction::Upload,
        file_name: "file".into(),
        total_bytes: 100,
        transferred_bytes: 0,
        progress: 0.0,
        speed: 0.0,
        status: TransferStatus::Queued,
        error: None,
        updated_at: 1,
        upload_batch_id: None,
    };
    db.save_transfer(&transfer).await.unwrap();
    drop(db);
    let restarted = Database::open(&path).await.unwrap();
    let records = restarted.list_transfers().await.unwrap();
    assert_eq!(records[0].status, TransferStatus::Failed);
    assert!(records[0].error.as_deref().unwrap().contains("上次退出"));
}

#[tokio::test]
async fn live_queue_persists_outcomes_and_bounds_memory_without_losing_audit_history() {
    let fixture = Fixture::start().await;
    let history = SessionTransferHistory::new(fixture.sessions.clone(), fixture.db.clone());
    for index in 0..205 {
        history
            .save_transfer(&Transfer {
                transfer_id: format!("audit-{index}"),
                session_id: "session".into(),
                server_id: "server".into(),
                direction: Direction::Upload,
                file_name: "file".into(),
                total_bytes: 1,
                transferred_bytes: 1,
                progress: 100.0,
                speed: 0.0,
                status: TransferStatus::Completed,
                error: None,
                updated_at: index,
                upload_batch_id: None,
            })
            .await
            .unwrap();
    }
    assert_eq!(history.list_transfers().await.unwrap().len(), 200);
    assert_eq!(fixture.db.list_transfers().await.unwrap().len(), 100);
    fixture.sessions.disconnect("session").await.unwrap();
    assert!(history.list_transfers().await.unwrap().is_empty());
    assert_eq!(fixture.db.list_transfers().await.unwrap().len(), 100);
    fixture.stop().await;
}

#[tokio::test]
async fn cancelled_channel_handoff_closes_unclaimed_channel_without_disconnecting_ssh() {
    let fixture = Fixture::start().await;
    let session = fixture.sessions.entry("session").await.unwrap();
    let handle = session.inner.lock().await.handle.clone().unwrap();
    let channel = handle.channel_open_session().await.unwrap();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    sender
        .send(OpeningChannel {
            channel: Some(channel),
            tasks: fixture.manager.tasks.clone(),
        })
        .ok()
        .unwrap();
    // Cancellation wins after send succeeds, before the consumer takes the channel.
    drop(receiver);
    tokio::time::timeout(Duration::from_secs(3), async {
        while fixture.state.closed.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        fixture.sessions.get("session").await.unwrap().status,
        SshConnectionStatus::Connected
    );
    assert!(fixture
        .manager
        .open("session", "after-cancel")
        .await
        .is_ok());
    fixture.stop().await;
}
