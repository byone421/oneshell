use super::*;
use crate::{
    application::use_cases::server_groups::GroupApplication,
    domain::ssh::{AuthType, Server, ServerRepository, SshAdvancedOptions},
};
use std::{path::Path, sync::Arc};

fn input(name: &str, color: &str) -> GroupInput {
    GroupInput {
        name: name.into(),
        color: color.into(),
    }
}
fn server(id: &str, group_id: &str) -> Server {
    Server {
        id: id.into(),
        name: "测试服务器".into(),
        host: "localhost".into(),
        port: 22,
        username: "root".into(),
        auth_type: AuthType::Password,
        credential_ref: Some("credential-reference".into()),
        private_key_path: None,
        passphrase_ref: Some("passphrase-reference".into()),
        pending_credential_deletions: vec!["cleanup-reference".into()],
        group_id: Some(group_id.into()),
        remark: Some("保留备注".into()),
        sftp_local_paths: Vec::new(),
        sftp_remote_paths: Vec::new(),
        sort_order: 3,
        created_at: "original-created".into(),
        updated_at: "original-updated".into(),
        ssh_options: SshAdvancedOptions::default(),
    }
}

#[tokio::test]
async fn group_order_persists_and_rejects_stale_lists() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("order.db");
    let db = Database::open(&path).await.unwrap();
    let ids = vec!["personal".to_string(), "production".to_string()];
    let reordered = db.reorder_groups(ids.clone()).await.unwrap();
    assert_eq!(
        reordered.iter().map(|g| &g.id).collect::<Vec<_>>(),
        ids.iter().collect::<Vec<_>>()
    );
    assert!(db
        .reorder_groups(vec!["personal".into(), "personal".into()])
        .await
        .is_err());
    db.pool.close().await;
    let reopened = Database::open(&path).await.unwrap();
    assert_eq!(
        reopened
            .list_groups()
            .await
            .unwrap()
            .iter()
            .map(|g| g.id.clone())
            .collect::<Vec<_>>(),
        ids
    );
}

#[tokio::test]
async fn groups_validate_deduplicate_update_and_remain_deleted_after_restart() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("groups.db");
    let db = Arc::new(Database::open(&path).await.unwrap());
    let app = GroupApplication { groups: db.clone() };
    assert_eq!(app.list().await.unwrap().len(), 2);
    let group = app.create(input("  测试环境  ", "#A855F7")).await.unwrap();
    assert_eq!(group.name, "测试环境");
    assert_eq!(group.color, "#a855f7");
    assert!(app.create(input("测试环境", "#22c55e")).await.is_err());
    for invalid in [
        input(" ", "#22c55e"),
        input("未分组", "#22c55e"),
        input(&"中".repeat(51), "#22c55e"),
        input("bad\nname", "#22c55e"),
        input("有效名称", "red"),
    ] {
        assert!(app.create(invalid).await.is_err());
    }
    let updated = app
        .update(&group.id, input("预发布", "#22c55e"))
        .await
        .unwrap();
    assert_eq!(updated.created_at, group.created_at);
    assert_eq!(updated.color, "#22c55e");
    for item in app.list().await.unwrap() {
        app.delete(&item.id).await.unwrap();
    }
    db.pool.close().await;
    let reopened = Database::open(&path).await.unwrap();
    assert!(reopened.list_groups().await.unwrap().is_empty());
    reopened.pool.close().await;
}

#[tokio::test]
async fn group_deletion_preserves_servers_credentials_and_other_groups() {
    let db = Database::open(Path::new(":memory:")).await.unwrap();
    let group = db.create_group(input("待删除", "#ef4444")).await.unwrap();
    let original = server("server-a", &group.id);
    db.save(&original).await.unwrap();
    db.save(&server("server-b", "production")).await.unwrap();
    db.delete_group(&group.id).await.unwrap();
    let saved = db.get("server-a").await.unwrap();
    assert!(saved.group_id.is_none());
    let mut expected = serde_json::to_value(&original).unwrap();
    expected["groupId"] = serde_json::Value::Null;
    expected["updatedAt"] = saved.updated_at.clone().into();
    assert_eq!(serde_json::to_value(saved).unwrap(), expected);
    assert_eq!(
        db.get("server-b").await.unwrap().group_id.as_deref(),
        Some("production")
    );
    assert_eq!(db.list().await.unwrap().len(), 2);
    assert!(
        db.save(&original).await.is_err(),
        "stale saves must not restore deleted group assignments"
    );
}

#[tokio::test]
async fn deletion_failure_rolls_back_group_and_server_changes() {
    let db = Database::open(Path::new(":memory:")).await.unwrap();
    let original = server("server-a", "production");
    db.save(&original).await.unwrap();
    sqlx::query("CREATE TRIGGER fail_group_delete BEFORE DELETE ON server_groups BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        .execute(&db.pool).await.unwrap();
    assert!(db.delete_group("production").await.is_err());
    assert_eq!(
        serde_json::to_value(db.get("server-a").await.unwrap()).unwrap(),
        serde_json::to_value(original).unwrap()
    );
    assert_eq!(db.list_groups().await.unwrap().len(), 2);
}

#[tokio::test]
async fn migration_keeps_existing_default_assignments_and_recovers_orphans() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("legacy.db");
    let db = Database::open(&path).await.unwrap();
    db.save(&server("legacy", "production")).await.unwrap();
    sqlx::query("INSERT INTO servers(id, config) VALUES (?, ?)")
        .bind("orphan")
        .bind(serde_json::to_string(&server("orphan", "unknown")).unwrap())
        .execute(&db.pool)
        .await
        .unwrap();
    sqlx::query("DROP TABLE server_groups")
        .execute(&db.pool)
        .await
        .unwrap();
    // Reproduce the actual pre-migration database, which did not carry a schema version.
    sqlx::query("PRAGMA user_version = 0")
        .execute(&db.pool)
        .await
        .unwrap();
    db.pool.close().await;
    let migrated = Database::open(&path).await.unwrap();
    assert_eq!(
        migrated.get("legacy").await.unwrap().group_id.as_deref(),
        Some("production")
    );
    assert!(migrated.get("orphan").await.unwrap().group_id.is_none());
    assert_eq!(migrated.list_groups().await.unwrap().len(), 2);
    migrated.pool.close().await;
}
