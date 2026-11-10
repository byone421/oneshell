use super::tests::Fixture;
use super::*;
use crate::{
    application::use_cases::upload::UploadApplication, domain::upload::*,
    infrastructure::local_files::NativeLocalFiles,
};
use std::path::Path;

struct BatchEvents;
impl UploadEvents for BatchEvents {
    fn emit(&self, batch: &UploadBatch) {
        assert_eq!(
            batch.changed_root_id.is_some(),
            batch.changed_item_id.is_some()
        );
        if let Some(root_id) = &batch.changed_root_id {
            assert!(batch.roots.iter().any(|root| &root.id == root_id));
            assert!(!batch.changed_item_id.as_ref().unwrap().is_empty());
        }
    }
}
struct TestOpener;
impl LocalFileOpener for TestOpener {
    fn open(&self, _: &str) -> crate::domain::ssh::Result<()> {
        Ok(())
    }
}
fn application(fixture: &Fixture, home: &Path) -> Arc<UploadApplication> {
    Arc::new(UploadApplication::new(
        Arc::new(fixture.manager.clone()),
        Arc::new(NativeLocalFiles {
            home: home.to_owned(),
        }),
        Arc::new(TestOpener),
        Arc::new(BatchEvents),
    ))
}
async fn wait(
    app: &UploadApplication,
    id: &str,
    predicate: impl Fn(&UploadBatch) -> bool,
) -> UploadBatch {
    tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let batch = app.snapshots().into_iter().find(|b| b.id == id).unwrap();
            if predicate(&batch) {
                return batch;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap()
}
fn done(batch: &UploadBatch) -> bool {
    batch.roots.iter().all(|r| {
        matches!(
            r.status.as_str(),
            "completed" | "failed" | "skipped" | "cancelled"
        )
    })
}

#[tokio::test]
async fn mixed_batch_uploads_over_200_files_with_complete_pagination_and_independent_errors() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let tree = local.path().join("项目 文件");
    std::fs::create_dir_all(tree.join("子目录")).unwrap();
    std::fs::create_dir_all(tree.join("空目录")).unwrap();
    for index in 0..205 {
        std::fs::write(
            tree.join("子目录").join(format!("{index:03}.txt")),
            [index as u8],
        )
        .unwrap();
    }
    std::fs::write(tree.join(".hidden"), b"hidden").unwrap();
    let single = local.path().join("单独.txt");
    std::fs::write(&single, b"single").unwrap();
    let app = application(&fixture, local.path());
    let batch = app
        .create(UploadRequest {
            overwrite: false,
            session_id: "session".into(),
            remote_directory: "/".into(),
            local_paths: vec![
                tree.to_str().unwrap().into(),
                single.to_str().unwrap().into(),
                local.path().join("missing").to_str().unwrap().into(),
            ],
        })
        .await
        .unwrap();
    assert!(batch.roots.iter().all(|r| r.progress.is_none()));
    let finished = wait(&app, &batch.id, done).await;
    let folder = finished
        .roots
        .iter()
        .find(|r| r.name == "项目 文件")
        .unwrap();
    assert_eq!(folder.status, "completed");
    assert_eq!(folder.total_files, 206);
    assert_eq!(folder.completed_files, 206);
    assert_eq!(folder.total_bytes, 211);
    assert_eq!(folder.transferred_bytes, 211);
    assert_eq!(folder.progress, Some(100.0));
    assert_eq!(
        app.details(&batch.id, &folder.id, 0).unwrap().items.len(),
        100
    );
    assert_eq!(
        app.details(&batch.id, &folder.id, 100).unwrap().items.len(),
        100
    );
    assert_eq!(
        app.details(&batch.id, &folder.id, 200).unwrap().items.len(),
        6
    );
    assert_eq!(app.details(&batch.id, &folder.id, 200).unwrap().total, 206);
    assert_eq!(
        std::fs::read(fixture.state.root.join("单独.txt")).unwrap(),
        b"single"
    );
    assert!(fixture.state.root.join("项目 文件/空目录").is_dir());
    assert_eq!(
        std::fs::read(fixture.state.root.join("项目 文件/子目录/204.txt")).unwrap(),
        [204]
    );
    assert_eq!(
        finished
            .roots
            .iter()
            .find(|r| r.name == "missing")
            .unwrap()
            .status,
        "failed"
    );
    app.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn conflict_resolutions_support_individual_and_batch_actions_and_safe_names() {
    use crate::domain::{sftp::ConflictAction, upload::UploadResolution};
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let folder = local.path().join("folder");
    std::fs::create_dir(&folder).unwrap();
    std::fs::create_dir(fixture.state.root.join("folder")).unwrap();
    for name in ["a.txt", "b.txt"] {
        std::fs::write(folder.join(name), b"prefix-tail").unwrap();
    }
    let app = application(&fixture, local.path());
    for action in [
        ConflictAction::Skip,
        ConflictAction::Overwrite,
        ConflictAction::Resume,
        ConflictAction::Rename,
    ] {
        for name in ["a.txt", "b.txt"] {
            std::fs::write(fixture.state.root.join("folder").join(name), b"prefix").unwrap();
        }
        let batch = app
            .create(UploadRequest {
                session_id: "session".into(),
                remote_directory: "/".into(),
                local_paths: vec![folder.to_str().unwrap().into()],
                overwrite: false,
            })
            .await
            .unwrap();
        let waiting = wait(&app, &batch.id, |batch| batch.roots[0].conflicts == 2).await;
        let root = &waiting.roots[0];
        let item = app.details(&batch.id, &root.id, 0).unwrap().items[0].clone();
        assert!(item.source.as_ref().unwrap().modified_at.is_some());
        assert_eq!(item.target.as_ref().unwrap().size, Some(6));
        if action == ConflictAction::Rename {
            let invalid = UploadResolution {
                root_id: root.id.clone(),
                item_id: item.id.clone(),
                action,
                apply_all: false,
                new_name: Some("../escape".into()),
            };
            assert!(app.resolve(&batch.id, invalid).await.is_err());
        }
        app.resolve(
            &batch.id,
            UploadResolution {
                root_id: root.id.clone(),
                item_id: item.id.clone(),
                action,
                apply_all: false,
                new_name: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            app.snapshots()
                .into_iter()
                .find(|b| b.id == batch.id)
                .unwrap()
                .roots[0]
                .conflicts,
            1
        );
        let remaining = app
            .details(&batch.id, &root.id, 0)
            .unwrap()
            .items
            .into_iter()
            .find(|item| item.status == "awaitingConfirmation")
            .unwrap();
        app.resolve(
            &batch.id,
            UploadResolution {
                root_id: root.id.clone(),
                item_id: remaining.id,
                action,
                apply_all: true,
                new_name: None,
            },
        )
        .await
        .unwrap();
        let finished = wait(&app, &batch.id, done).await;
        assert_eq!(finished.roots[0].failed_files, 0, "{:?}", finished);
        for name in ["a.txt", "b.txt"] {
            let original = fixture.state.root.join("folder").join(name);
            if action == ConflictAction::Skip || action == ConflictAction::Rename {
                assert_eq!(std::fs::read(original).unwrap(), b"prefix");
            } else {
                assert_eq!(std::fs::read(original).unwrap(), b"prefix-tail");
            }
            if action == ConflictAction::Rename {
                assert_eq!(
                    std::fs::read(
                        fixture
                            .state
                            .root
                            .join("folder")
                            .join(name.replace(".txt", " (1).txt"))
                    )
                    .unwrap(),
                    b"prefix-tail"
                );
            }
        }
    }
    app.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn batch_conflicts_survive_browser_close_and_support_skip_overwrite_and_cancellation() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("exists.txt");
    std::fs::write(&source, b"new").unwrap();
    std::fs::write(fixture.state.root.join("exists.txt"), b"original").unwrap();
    let empty = local.path().join("empty");
    std::fs::create_dir(&empty).unwrap();
    let app = application(&fixture, local.path());
    let request = || UploadRequest {
        overwrite: false,
        session_id: "session".into(),
        remote_directory: "/".into(),
        local_paths: vec![
            source.to_str().unwrap().into(),
            empty.to_str().unwrap().into(),
        ],
    };
    let batch = app.create(request()).await.unwrap();
    let waiting = wait(&app, &batch.id, |b| {
        b.roots.iter().any(|r| r.conflicts == 1)
    })
    .await;
    fixture
        .manager
        .open("session", "temporary-browser")
        .await
        .unwrap();
    fixture.manager.close("temporary-browser").await.unwrap();
    let root = waiting.roots.iter().find(|r| r.conflicts > 0).unwrap();
    assert_eq!(
        app.details(&batch.id, &root.id, 0).unwrap().items[0].status,
        "awaitingConfirmation"
    );
    assert_eq!(
        std::fs::read(fixture.state.root.join("exists.txt")).unwrap(),
        b"original"
    );
    app.decide(&batch.id, Some(&root.id), "skip").unwrap();
    let skipped = wait(&app, &batch.id, done).await;
    assert_eq!(
        skipped
            .roots
            .iter()
            .find(|r| r.id == root.id)
            .unwrap()
            .skipped_files,
        1
    );
    assert_eq!(
        skipped
            .roots
            .iter()
            .find(|r| r.name == "empty")
            .unwrap()
            .progress,
        Some(100.0)
    );
    let overwrite = app.create(request()).await.unwrap();
    wait(&app, &overwrite.id, |b| {
        b.roots.iter().any(|r| r.conflicts > 0)
    })
    .await;
    app.decide(&overwrite.id, None, "overwrite").unwrap();
    assert!(wait(&app, &overwrite.id, done)
        .await
        .roots
        .iter()
        .all(|r| r.status == "completed"));
    assert_eq!(
        std::fs::read(fixture.state.root.join("exists.txt")).unwrap(),
        b"new"
    );
    std::fs::write(&source, b"batch-authorized").unwrap();
    let authorized = app
        .create(UploadRequest {
            overwrite: true,
            ..request()
        })
        .await
        .unwrap();
    assert!(wait(&app, &authorized.id, done)
        .await
        .roots
        .iter()
        .all(|root| root.status == "completed" && root.conflicts == 0));
    assert_eq!(
        std::fs::read(fixture.state.root.join("exists.txt")).unwrap(),
        b"batch-authorized"
    );
    let cancelled = app.create(request()).await.unwrap();
    wait(&app, &cancelled.id, |b| {
        b.roots.iter().any(|r| r.conflicts > 0)
            && b.roots
                .iter()
                .any(|r| r.name == "empty" && r.status == "completed")
    })
    .await;
    app.cancel(&cancelled.id, None, None).unwrap();
    let cancelled = wait(&app, &cancelled.id, done).await;
    assert!(cancelled.roots.iter().any(|r| r.status == "cancelled"));
    assert_eq!(
        cancelled
            .roots
            .iter()
            .find(|r| r.name == "empty")
            .unwrap()
            .status,
        "completed"
    );
    app.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn pending_batch_cancel_and_disconnect_stop_queue_waiters() {
    let fixture = Fixture::start().await;
    let local = tempfile::tempdir().unwrap();
    let source = local.path().join("file");
    std::fs::write(&source, b"data").unwrap();
    let reserved = fixture
        .manager
        .queue_slots
        .clone()
        .acquire_many_owned(100)
        .await
        .unwrap();
    let app = application(&fixture, local.path());
    let request = || UploadRequest {
        overwrite: false,
        session_id: "session".into(),
        remote_directory: "/".into(),
        local_paths: vec![source.to_str().unwrap().into()],
    };
    let batch = app.create(request()).await.unwrap();
    let queued = wait(&app, &batch.id, |b| b.roots[0].status == "running").await;
    let item = app
        .details(&batch.id, &queued.roots[0].id, 0)
        .unwrap()
        .items[0]
        .id
        .clone();
    app.cancel(&batch.id, Some(&queued.roots[0].id), Some(&item))
        .unwrap();
    assert_eq!(
        wait(&app, &batch.id, done).await.roots[0].cancelled_files,
        1
    );
    let second = app.create(request()).await.unwrap();
    wait(&app, &second.id, |b| b.roots[0].status == "running").await;
    fixture.sessions.disconnect("session").await.unwrap();
    assert_ne!(
        wait(&app, &second.id, done).await.roots[0].status,
        "completed"
    );
    assert!(!fixture.state.root.join("file").exists());
    drop(reserved);
    app.shutdown().await;
    fixture.stop().await;
}
