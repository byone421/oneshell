//! Mock application tests: credential plumbing, not real SSH authentication.
use super::ssh::*;
use crate::{
    domain::ssh::*,
    infrastructure::{database::Database, ssh::session_manager::SessionManager},
};
use async_trait::async_trait;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use zeroize::Zeroizing;

#[derive(Default)]
struct Credentials(Mutex<HashMap<String, String>>, AtomicBool, AtomicBool);
#[async_trait]
impl CredentialStore for Credentials {
    async fn read(&self, reference: &str) -> Result<Zeroizing<String>> {
        if self.2.load(Ordering::SeqCst) {
            return Err(SshError::CredentialUnavailable);
        }
        self.0
            .lock()
            .unwrap()
            .get(reference)
            .cloned()
            .map(Zeroizing::new)
            .ok_or(SshError::CredentialMissing)
    }
    async fn write(&self, reference: &str, secret: Zeroizing<String>) -> Result<()> {
        if self.2.load(Ordering::SeqCst) {
            return Err(SshError::CredentialUnavailable);
        }
        self.0
            .lock()
            .unwrap()
            .insert(reference.into(), secret.to_string());
        Ok(())
    }
    async fn delete(&self, reference: &str) -> Result<()> {
        if self.1.load(Ordering::SeqCst) {
            return Err(SshError::CredentialUnavailable);
        }
        self.0.lock().unwrap().remove(reference);
        Ok(())
    }
}
struct Events;
impl SshEvents for Events {
    fn emit(&self, _: &str, _: &SshSession) {}
}

struct FailingRepository {
    db: Arc<Database>,
    fail: AtomicBool,
}
#[async_trait]
impl ServerRepository for FailingRepository {
    async fn get(&self, id: &str) -> Result<Server> {
        self.db.get(id).await
    }
    async fn list(&self) -> Result<Vec<Server>> {
        self.db.list().await
    }
    async fn save(&self, server: &Server) -> Result<()> {
        if self.fail.load(Ordering::SeqCst) {
            Err(SshError::DatabaseError)
        } else {
            self.db.save(server).await
        }
    }
    async fn reorder(&self, ids: Vec<String>) -> Result<Vec<Server>> {
        self.db.reorder(ids).await
    }
    async fn delete(&self, id: &str) -> Result<()> {
        self.db.delete(id).await
    }
    async fn queue_credential_cleanup(&self, reference: &str) -> Result<()> {
        self.db.queue_credential_cleanup(reference).await
    }
    async fn pending_credential_cleanup(&self) -> Result<Vec<String>> {
        self.db.pending_credential_cleanup().await
    }
    async fn finish_credential_cleanup(&self, reference: &str) -> Result<()> {
        self.db.finish_credential_cleanup(reference).await
    }
}
fn server() -> Server {
    Server {
        id: uuid::Uuid::new_v4().to_string(),
        name: "Test".into(),
        host: "LOCALHOST".into(),
        port: 22,
        username: "test".into(),
        auth_type: AuthType::Password,
        credential_ref: None,
        private_key_path: None,
        passphrase_ref: None,
        pending_credential_deletions: Vec::new(),
        group_id: None,
        remark: None,
        sftp_local_paths: Vec::new(),
        sftp_remote_paths: Vec::new(),
        sort_order: 0,
        created_at: "test".into(),
        updated_at: "test".into(),
        ssh_options: SshAdvancedOptions::default(),
    }
}
fn save(server: Server, password: Option<&str>) -> SaveServer {
    SaveServer {
        server,
        password: password.map(String::from),
        passphrase: None,
        delete_password: false,
        delete_passphrase: false,
    }
}

#[tokio::test]
async fn sftp_directory_settings_round_trip_and_old_configs_keep_defaults() {
    let mut legacy = serde_json::to_value(server()).unwrap();
    legacy.as_object_mut().unwrap().remove("sftpLocalPaths");
    legacy.as_object_mut().unwrap().remove("sftpRemotePaths");
    legacy["sftpLocalPath"] = serde_json::Value::String("/local/legacy".into());
    legacy["sftpRemotePath"] = serde_json::Value::String("/srv/legacy".into());
    let mut config: Server = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(config.sftp_local_paths, vec!["/local/legacy"]);
    assert_eq!(config.sftp_remote_paths, vec!["/srv/legacy"]);
    legacy["sftpLocalPath"] = serde_json::Value::Null;
    legacy["sftpRemotePath"] = serde_json::Value::Null;
    let empty: Server = serde_json::from_value(legacy).unwrap();
    assert!(empty.sftp_local_paths.is_empty());
    assert!(empty.sftp_remote_paths.is_empty());
    config.sftp_local_paths = vec!["/local/中文 目录".into(), "/local/second".into()];
    config.sftp_remote_paths = vec!["/srv/中文 目录".into(), "/srv/second".into()];
    let (app, _, _) = setup().await;
    let saved = app.save_server(save(config, None)).await.unwrap();
    let restored = app.servers.get(&saved.id).await.unwrap();
    assert_eq!(restored.sftp_local_paths, saved.sftp_local_paths);
    assert_eq!(restored.sftp_remote_paths, saved.sftp_remote_paths);
    // Directory validation happens when opening SFTP, so unavailable paths can be saved.
    let mut config = restored;
    config.sftp_local_paths = vec![" relative/missing ".into(), "relative/missing".into()];
    config.sftp_remote_paths = vec!["/missing".into()];
    app.save_server(save(config, None)).await.unwrap();
}
async fn setup() -> (SshApplication, Arc<FailingRepository>, Arc<Credentials>) {
    // Each SQLite memory database is isolated; use a single connection (see Database::open).
    let db = Arc::new(
        Database::open(std::path::Path::new(":memory:"))
            .await
            .unwrap(),
    );
    let repository = Arc::new(FailingRepository {
        db: db.clone(),
        fail: AtomicBool::new(false),
    });
    let credentials = Arc::new(Credentials::default());
    let sessions = Arc::new(SessionManager::new(db.clone(), Arc::new(Events)));
    (
        SshApplication::new(
            repository.clone(),
            credentials.clone(),
            db.clone(),
            sessions,
            db,
        ),
        repository,
        credentials,
    )
}

#[tokio::test]
async fn credential_create_read_update_delete_and_database_contains_no_secrets() {
    let (app, repo, credentials) = setup().await;
    let saved = app
        .save_server(save(server(), Some("test-password-one")))
        .await
        .unwrap();
    assert_eq!(saved.host, "localhost");
    let reference = saved.credential_ref.clone().unwrap();
    assert_eq!(
        credentials.read(&reference).await.unwrap().as_str(),
        "test-password-one"
    );
    let changed = app
        .save_server(save(saved.clone(), Some("test-password-two")))
        .await
        .unwrap();
    assert!(matches!(
        credentials.read(&reference).await,
        Err(SshError::CredentialMissing)
    ));
    assert_ne!(changed.credential_ref, saved.credential_ref);
    let json = serde_json::to_string(&repo.get(&saved.id).await.unwrap()).unwrap();
    assert!(!json.contains("test-password-one") && !json.contains("test-password-two"));
    let mut input = save(changed, None);
    input.delete_password = true;
    assert!(app
        .save_server(input)
        .await
        .unwrap()
        .credential_ref
        .is_none());
    assert!(credentials.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn failed_configuration_save_preserves_old_credential() {
    let (app, repo, credentials) = setup().await;
    let saved = app
        .save_server(save(server(), Some("old-test-secret")))
        .await
        .unwrap();
    let original = saved.credential_ref.clone().unwrap();
    repo.fail.store(true, Ordering::SeqCst);
    assert!(matches!(
        app.save_server(save(saved.clone(), Some("new-test-secret")))
            .await,
        Err(SshError::DatabaseError)
    ));
    assert_eq!(
        credentials.read(&original).await.unwrap().as_str(),
        "old-test-secret"
    );
    assert_eq!(credentials.0.lock().unwrap().len(), 1);
    assert_eq!(
        repo.get(&saved.id).await.unwrap().credential_ref,
        saved.credential_ref
    );
}

#[tokio::test]
async fn failed_rollback_remains_in_durable_cleanup_journal() {
    let (app, repo, credentials) = setup().await;
    let original = app
        .save_server(save(server(), Some("old-test-secret")))
        .await
        .unwrap();
    repo.fail.store(true, Ordering::SeqCst);
    credentials.1.store(true, Ordering::SeqCst);
    assert!(app
        .save_server(save(original.clone(), Some("new-test-secret")))
        .await
        .is_err());
    assert_eq!(repo.pending_credential_cleanup().await.unwrap().len(), 1);
    assert_eq!(credentials.0.lock().unwrap().len(), 2);
    credentials.1.store(false, Ordering::SeqCst);
    app.retry_credential_cleanup(None).await.unwrap();
    assert!(repo.pending_credential_cleanup().await.unwrap().is_empty());
    assert_eq!(credentials.0.lock().unwrap().len(), 1);
    assert_eq!(
        credentials
            .read(original.credential_ref.as_deref().unwrap())
            .await
            .unwrap()
            .as_str(),
        "old-test-secret"
    );
}

#[tokio::test]
async fn missing_credentials_fail_before_network_connection() {
    let (app, _, _) = setup().await;
    let saved = app.save_server(save(server(), None)).await.unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        ConnectServerUseCase::execute(&app, &saved.id, &id).await,
        Err(SshError::CredentialMissing)
    ));
    assert_eq!(
        app.sessions.get(&id).await.unwrap().status,
        SshConnectionStatus::Failed
    );
    assert!(app.list_connection_history().await.unwrap().is_empty());
    app.sessions.shutdown().await;
}

#[tokio::test]
async fn concurrent_trust_records_never_replace_an_existing_key() {
    let (app, _, _) = setup().await;
    let key = HostKey {
        host: "localhost".into(),
        port: 22,
        algorithm: "ssh-ed25519".into(),
        fingerprint: "SHA256:first".into(),
        public_key: "public-first".into(),
    };
    app.hosts.trust(&key).await.unwrap();
    let mut changed = key.clone();
    changed.fingerprint = "SHA256:other".into();
    assert!(matches!(
        app.hosts.trust(&changed).await,
        Err(SshError::HostKeyMismatch)
    ));
    assert_eq!(
        app.hosts.get_host_key("localhost", 22).await.unwrap(),
        Some(key)
    );
    assert!(app
        .hosts
        .get_host_key("localhost", 2222)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn private_key_passphrase_update_cleanup_and_delete_retry() {
    let (app, repo, credentials) = setup().await;
    let mut config = server();
    config.auth_type = AuthType::PrivateKey;
    let mut input = save(config, None);
    input.passphrase = Some("old-passphrase".into());
    let original = app.save_server(input).await.unwrap();
    let mut input = save(original.clone(), None);
    input.passphrase = Some("new-passphrase".into());
    credentials.1.store(true, Ordering::SeqCst);
    assert!(matches!(
        app.save_server(input).await,
        Err(SshError::CredentialCleanupPending)
    ));
    assert_eq!(repo.pending_credential_cleanup().await.unwrap().len(), 1);
    assert!(app.delete_server(&original.id).await.is_err());
    assert!(
        repo.get(&original.id).await.is_ok(),
        "failed deletion preserves retry information"
    );
    credentials.1.store(false, Ordering::SeqCst);
    app.retry_credential_cleanup(None).await.unwrap();
    assert!(credentials
        .read(original.passphrase_ref.as_deref().unwrap())
        .await
        .is_err());
    let updated = repo.get(&original.id).await.unwrap();
    assert_eq!(
        credentials
            .read(updated.passphrase_ref.as_deref().unwrap())
            .await
            .unwrap()
            .as_str(),
        "new-passphrase"
    );
    app.delete_server(&original.id).await.unwrap();
    assert!(credentials.0.lock().unwrap().is_empty());
    assert!(repo.get(&original.id).await.is_err());
}

#[tokio::test]
async fn unavailable_keyring_never_falls_back_to_database_or_network() {
    let (app, repo, credentials) = setup().await;
    let config = server();
    credentials.2.store(true, Ordering::SeqCst);
    assert!(matches!(
        app.save_server(save(config.clone(), Some("unavailable-secret")))
            .await,
        Err(SshError::CredentialUnavailable)
    ));
    assert!(repo.get(&config.id).await.is_err());
    assert!(repo.pending_credential_cleanup().await.unwrap().is_empty());
    assert!(credentials.0.lock().unwrap().is_empty());
    credentials.2.store(false, Ordering::SeqCst);
    let saved = app
        .save_server(save(config, Some("stored-secret")))
        .await
        .unwrap();
    credentials.2.store(true, Ordering::SeqCst);
    let id = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        ConnectServerUseCase::execute(&app, &saved.id, &id).await,
        Err(SshError::CredentialUnavailable)
    ));
    assert_eq!(
        app.sessions.get(&id).await.unwrap().status,
        SshConnectionStatus::Failed
    );
    assert!(app.list_connection_history().await.unwrap().is_empty());
    app.sessions.shutdown().await;
}

#[tokio::test]
async fn concurrent_credential_updates_preserve_only_the_committed_reference() {
    let (app, repo, credentials) = setup().await;
    let config = server();
    let (first, second) = tokio::join!(
        app.save_server(save(config.clone(), Some("first-secret"))),
        app.save_server(save(config.clone(), Some("second-secret"))),
    );
    first.unwrap();
    second.unwrap();
    let current = repo.get(&config.id).await.unwrap();
    let reference = current.credential_ref.unwrap();
    assert!(credentials.0.lock().unwrap().contains_key(&reference));
    assert_eq!(credentials.0.lock().unwrap().len(), 1);
    assert!(repo.pending_credential_cleanup().await.unwrap().is_empty());
    app.delete_server(&config.id).await.unwrap();
    assert!(credentials.0.lock().unwrap().is_empty());
}
