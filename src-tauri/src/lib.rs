mod application;
mod domain;
mod error;
mod infrastructure;
mod interfaces;
mod state;

async fn shutdown_component<F>(
    name: &'static str,
    timeout: std::time::Duration,
    shutdown: F,
) where
    F: std::future::Future<Output = ()>,
{
    if tokio::time::timeout(timeout, shutdown).await.is_err() {
        tracing::warn!(component = name, ?timeout, "Shutdown timed out");
    }
}

pub fn run() {
    use application::use_cases::monitor::MonitorApplication;
    use application::use_cases::sftp::SftpApplication;
    use application::use_cases::ssh::SshApplication;
    use application::use_cases::terminal::{LocalTerminalApplication, TerminalApplication};
    use std::sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    };
    use tauri::{Emitter, Manager};

    let mut context = tauri::generate_context!();
    context.set_default_window_icon(Some(tauri::include_image!("icons/128x128@2x.png")));
    let exiting = Arc::new(AtomicU8::new(0));

    let app = tauri::Builder::default()
        .manage(state::ExitState(exiting.clone()))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(state::AppState {
            app_name: "OneShell",
        })
        .setup(|app| {
            let logging = app
                .path()
                .app_log_dir()
                .map_err(std::io::Error::other)
                .and_then(|path| infrastructure::logging::initialize(&path));
            if let Err(error) = logging {
                eprintln!(
                    "OneShell log file unavailable ({:?}); using stderr",
                    error.kind()
                );
                infrastructure::logging::initialize_stderr();
            }
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let db = Arc::new(tauri::async_runtime::block_on(
                infrastructure::database::Database::open(&directory.join("oneshell.db")),
            )?);
            let events = Arc::new(infrastructure::ssh::TauriSshEvents(app.handle().clone()));
            app.manage(application::use_cases::server_groups::GroupApplication {
                groups: db.clone(),
            });
            let sessions = Arc::new(infrastructure::ssh::session_manager::SessionManager::new(
                db.clone(),
                events,
            ));
            let application = SshApplication::new(
                db.clone(),
                Arc::new(infrastructure::credential::OsCredentialStore),
                db.clone(),
                sessions.clone(),
                db.clone(),
            );
            app.manage(application::use_cases::ssh_config::SshConfigApplication {
                servers: db.clone(),
                config: Arc::new(infrastructure::ssh::config::NativeSshConfigStore),
            });
            let sftp_files = Arc::new(infrastructure::sftp::SftpManager::new(
                sessions.clone(),
                Arc::new(infrastructure::sftp::SessionTransferHistory::new(
                    sessions.clone(),
                    db.clone(),
                )),
                Arc::new(infrastructure::sftp::TauriTransferEvents(
                    app.handle().clone(),
                )),
            ));
            app.manage(Arc::new(
                application::use_cases::upload::UploadApplication::new(
                    sftp_files.clone(),
                    Arc::new(infrastructure::local_files::NativeLocalFiles {
                        home: app.path().home_dir()?,
                    }),
                    Arc::new(infrastructure::editors::TauriFileOpener(
                        app.handle().clone(),
                    )),
                    Arc::new(infrastructure::local_files::TauriUploadEvents(
                        app.handle().clone(),
                    )),
                ),
            ));
            let edit_dir = app.path().app_cache_dir()?.join("remote-edits");
            if edit_dir.exists() {
                std::fs::remove_dir_all(&edit_dir)?;
            }
            std::fs::create_dir_all(&edit_dir)?;
            app.manage(SftpApplication::new(
                sftp_files,
                Arc::new(infrastructure::sftp::NativeFilePicker),
                edit_dir,
                Arc::new(infrastructure::editors::TauriFileOpener(
                    app.handle().clone(),
                )),
            ));
            app.manage(TerminalApplication {
                terminals: Arc::new(infrastructure::ssh::terminal::TerminalManager::new(
                    sessions.clone(),
                )),
            });
            app.manage(application::use_cases::terminal::TextFileExportApplication {
                exporter: Arc::new(infrastructure::local_files::NativeTextFileExporter),
            });
            app.manage(LocalTerminalApplication {
                terminals: Arc::new(infrastructure::local_terminal::LocalTerminalManager::new()),
            });
            app.manage(application::use_cases::services::ServicesApplication {
                services: Arc::new(infrastructure::services::SshServiceManager::new(
                    sessions.clone(),
                )),
            });
            app.manage(MonitorApplication {
                monitors: Arc::new(infrastructure::monitor::MonitorManager::new(sessions)),
            });
            if tauri::async_runtime::block_on(application.retry_credential_cleanup(None)).is_err() {
                tracing::warn!("Pending credential cleanup will be retried on save/delete");
            }
            app.manage(application);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let has_sftp_window = window
                        .app_handle()
                        .webview_windows()
                        .keys()
                        .any(|label| label.starts_with("sftp-"));
                    api.prevent_close();
                    let event = if has_sftp_window {
                        "app://close-blocked"
                    } else {
                        "app://close-requested"
                    };
                    let _ = window.emit(event, ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            interfaces::commands::window::app_exit,
            interfaces::commands::server_groups::group_list,
            interfaces::commands::server_groups::group_create,
            interfaces::commands::server_groups::group_update,
            interfaces::commands::server_groups::group_delete,
            interfaces::commands::server_groups::group_reorder,
            interfaces::commands::monitor::monitor_start,
            interfaces::commands::monitor::monitor_stop,
            interfaces::commands::services::services_list,
            interfaces::commands::services::services_act,
            interfaces::commands::services::services_logs,
            interfaces::commands::ssh::server_list,
            interfaces::commands::ssh::connection_history_list,
            interfaces::commands::ssh::connection_history_clear,
            interfaces::commands::ssh::server_save,
            interfaces::commands::ssh::server_delete,
            interfaces::commands::ssh::server_reorder,
            interfaces::commands::ssh::ssh_connect,
            interfaces::commands::ssh::ssh_test_connection,
            interfaces::commands::ssh::ssh_disconnect,
            interfaces::commands::ssh::ssh_get_status,
            interfaces::commands::ssh::ssh_list_sessions,
            interfaces::commands::ssh::ssh_forward_start,
            interfaces::commands::ssh::ssh_forward_stop,
            interfaces::commands::ssh::ssh_forward_list,
            interfaces::commands::ssh_config::ssh_config_import,
            interfaces::commands::ssh_config::ssh_config_export,
            interfaces::commands::ssh::ssh_confirm_host_key,
            interfaces::commands::ssh::ssh_server_host_key,
            interfaces::commands::ssh::ssh_forget_host_key,
            interfaces::commands::terminal::terminal_open,
            interfaces::commands::terminal::terminal_write,
            interfaces::commands::terminal::terminal_resize,
            interfaces::commands::terminal::terminal_ack,
            interfaces::commands::terminal::terminal_close,
            interfaces::commands::terminal::terminal_export_text,
            interfaces::commands::terminal::local_terminal_open,
            interfaces::commands::terminal::local_terminal_write,
            interfaces::commands::terminal::local_terminal_resize,
            interfaces::commands::terminal::local_terminal_ack,
            interfaces::commands::terminal::local_terminal_close,
            interfaces::commands::sftp::sftp_open,
            interfaces::commands::sftp::sftp_close,
            interfaces::commands::sftp::sftp_list,
            interfaces::commands::sftp::sftp_stat,
            interfaces::commands::sftp::sftp_edit_read,
            interfaces::commands::sftp::sftp_edit_save,
            interfaces::commands::sftp::sftp_edit_external_open,
            interfaces::commands::sftp::sftp_edit_external_save,
            interfaces::commands::sftp::sftp_edit_external_reload,
            interfaces::commands::sftp::sftp_edit_external_discard,
            interfaces::commands::sftp::sftp_mkdir,
            interfaces::commands::sftp::sftp_create_file,
            interfaces::commands::sftp::sftp_change_permissions,
            interfaces::commands::sftp::sftp_remove,
            interfaces::commands::sftp::sftp_rename,
            interfaces::commands::sftp::sftp_pick_file,
            interfaces::commands::sftp::transfer_start,
            interfaces::commands::sftp::transfer_inspect,
            interfaces::commands::sftp::transfer_cancel,
            interfaces::commands::sftp::transfer_list,
            interfaces::commands::upload::local_list,
            interfaces::commands::upload::local_create,
            interfaces::commands::upload::local_rename,
            interfaces::commands::upload::local_remove,
            interfaces::commands::upload::local_read_text,
            interfaces::commands::upload::local_write_text,
            interfaces::commands::upload::local_open,
            interfaces::commands::upload::upload_create,
            interfaces::commands::upload::upload_list,
            interfaces::commands::upload::upload_items,
            interfaces::commands::upload::upload_decide,
            interfaces::commands::upload::upload_resolve,
            interfaces::commands::upload::upload_cancel,
        ])
        .build(context)
        .expect("error while building OneShell");
    app.run(move |app, event| {
        if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
            // Runtime exit requests share the title-bar confirmation. macOS system
            // termination bypasses ExitRequested and needs native integration before release.
            if code.is_none() && exiting.load(Ordering::SeqCst) == 0 {
                if let Some(window) = app.get_webview_window("main") {
                    api.prevent_exit();
                    let has_sftp_window = app
                        .webview_windows()
                        .keys()
                        .any(|label| label.starts_with("sftp-"));
                    let event = if has_sftp_window {
                        "app://close-blocked"
                    } else {
                        "app://close-requested"
                    };
                    let _ = window.show();
                    let _ = window.set_focus();
                    let _ = window.emit(event, ());
                    return;
                }
            }
            if exiting.load(Ordering::SeqCst) != 2 {
                api.prevent_exit();
            }
            if exiting
                .compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
            {
                let app = app.clone();
                let exiting = exiting.clone();
                tauri::async_runtime::spawn(async move {
                    let short_timeout = std::time::Duration::from_secs(1);
                    shutdown_component(
                        "monitor",
                        short_timeout,
                        async { app.state::<MonitorApplication>().monitors.shutdown().await },
                    )
                    .await;
                    shutdown_component(
                        "upload",
                        short_timeout,
                        async {
                            app.state::<Arc<application::use_cases::upload::UploadApplication>>()
                                .shutdown()
                                .await
                        },
                    )
                    .await;
                    shutdown_component(
                        "sftp",
                        short_timeout,
                        async { app.state::<SftpApplication>().files.shutdown().await },
                    )
                    .await;
                    shutdown_component(
                        "terminal",
                        short_timeout,
                        async {
                            app.state::<TerminalApplication>()
                                .terminals
                                .shutdown()
                                .await
                        },
                    )
                    .await;
                    shutdown_component(
                        "local_terminal",
                        short_timeout,
                        async { app.state::<LocalTerminalApplication>().shutdown().await },
                    )
                    .await;
                    shutdown_component(
                        "ssh",
                        std::time::Duration::from_secs(3),
                        async { app.state::<SshApplication>().sessions.shutdown().await },
                    )
                    .await;
                    exiting.store(2, Ordering::SeqCst);
                    app.exit(0);
                });
            }
        }
    });
}
