use super::*;
use crate::domain::sftp::{TransferHistory, TransferStatus};

fn key(fingerprint: &str) -> HostKey {
    HostKey {
        host: "example.com".into(),
        port: 22,
        algorithm: "ssh-ed25519".into(),
        fingerprint: fingerprint.into(),
        public_key: fingerprint.into(),
    }
}

#[tokio::test]
async fn concurrent_first_trust_and_stale_deletion_do_not_replace_trust() {
    let db = Database::open(Path::new(":memory:")).await.unwrap();
    let first = key("first");
    let second = key("second");
    let (a, b) = tokio::join!(db.trust(&first), db.trust(&second));
    assert_ne!(a.is_ok(), b.is_ok());
    let saved = db.get_host_key("example.com", 22).await.unwrap().unwrap();
    let rejected = if saved == first { second } else { first };
    db.forget(&rejected).await.unwrap();
    assert_eq!(
        db.get_host_key("example.com", 22).await.unwrap(),
        Some(saved.clone())
    );
    let mut alternate_port = saved.clone();
    alternate_port.port = 2222;
    db.trust(&alternate_port).await.unwrap();
    db.forget(&saved).await.unwrap();
    db.forget(&saved).await.unwrap();
    assert!(db.get_host_key("example.com", 22).await.unwrap().is_none());
    assert_eq!(
        db.get_host_key("example.com", 2222).await.unwrap(),
        Some(alternate_port)
    );
}

#[tokio::test]
async fn legacy_migration_and_reopening_preserve_all_user_tables() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("legacy.db");
    let db = Database::open(&path).await.unwrap();
    db.trust(&key("trusted")).await.unwrap();
    db.queue_credential_cleanup("orphan-ref").await.unwrap();
    sqlx::query("INSERT INTO servers VALUES ('legacy', '{\"name\":\"kept\"}')")
        .execute(&db.pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM server_groups")
        .execute(&db.pool)
        .await
        .unwrap();
    sqlx::query("PRAGMA user_version = 0")
        .execute(&db.pool)
        .await
        .unwrap();
    db.pool.close().await;
    for _ in 0..2 {
        let reopened = Database::open(&path).await.unwrap();
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&reopened.pool)
            .await
            .unwrap();
        assert_eq!(version, 1);
        assert!(reopened
            .get_host_key("example.com", 22)
            .await
            .unwrap()
            .is_some());
        assert_eq!(
            reopened.pending_credential_cleanup().await.unwrap(),
            vec!["orphan-ref"]
        );
        let config: String = sqlx::query_scalar("SELECT config FROM servers WHERE id = 'legacy'")
            .fetch_one(&reopened.pool)
            .await
            .unwrap();
        assert_eq!(config, "{\"name\":\"kept\"}");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM server_groups")
            .fetch_one(&reopened.pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "deleted groups must not be reseeded");
        reopened.pool.close().await;
    }
}

#[tokio::test]
async fn failed_migration_rolls_back_and_newer_schema_is_not_modified() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("schema.db");
    let db = Database::open(&path).await.unwrap();
    sqlx::query("DROP TABLE server_groups")
        .execute(&db.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO servers VALUES ('broken', 'invalid-json')")
        .execute(&db.pool)
        .await
        .unwrap();
    sqlx::query("PRAGMA user_version = 0")
        .execute(&db.pool)
        .await
        .unwrap();
    assert!(db.migrate().await.is_err());
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(version, 0);
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name = 'server_groups'")
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(exists, 0);
    sqlx::query("PRAGMA user_version = 99")
        .execute(&db.pool)
        .await
        .unwrap();
    assert!(db.migrate().await.is_err());
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(version, 99);
    db.pool.close().await;
}

#[tokio::test]
async fn restart_recovers_unfinished_transfers_outside_the_history_window() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("transfers.db");
    let db = Database::open(&path).await.unwrap();
    let template = serde_json::json!({
        "transferId": "old", "sessionId": "session", "serverId": "server", "direction": "upload",
        "fileName": "file", "localPath": "/local", "remotePath": "/remote", "totalBytes": 100,
        "transferredBytes": 0, "progress": 0, "speed": 0, "status": "running", "error": null,
        "updatedAt": 0
    });
    let mut transfer: crate::domain::sftp::Transfer = serde_json::from_value(template).unwrap();
    db.save_transfer(&transfer).await.unwrap();
    for index in 1..105 {
        transfer.transfer_id = index.to_string();
        transfer.updated_at = index;
        transfer.status = TransferStatus::Completed;
        db.save_transfer(&transfer).await.unwrap();
    }
    db.pool.close().await;
    let reopened = Database::open(&path).await.unwrap();
    let data: String = sqlx::query_scalar("SELECT data FROM transfer_history WHERE id = 'old'")
        .fetch_one(&reopened.pool)
        .await
        .unwrap();
    let old: crate::domain::sftp::Transfer = serde_json::from_str(&data).unwrap();
    assert_eq!(old.status, TransferStatus::Failed);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transfer_history")
        .fetch_one(&reopened.pool)
        .await
        .unwrap();
    assert_eq!(count, 105, "recovery must preserve history");
    reopened.pool.close().await;
}
