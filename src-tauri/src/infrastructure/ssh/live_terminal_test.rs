//! Explicit opt-in acceptance test against a user-selected, previously trusted Linux server.
use super::{session_manager::SessionManager, terminal::TerminalManager};
use crate::{
    application::use_cases::ssh::{ConnectServerUseCase, SshApplication},
    domain::{ssh::*, terminal::*},
    infrastructure::{credential::OsCredentialStore, database::Database},
};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

struct Events;
impl SshEvents for Events {
    fn emit(&self, _: &str, _: &SshSession) {}
}
struct Output(mpsc::UnboundedSender<TerminalPacket>);
impl TerminalOutput for Output {
    fn send(&self, packet: TerminalPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::TerminalError)
    }
}
async fn until(
    terminals: &TerminalManager,
    receiver: &mut mpsc::UnboundedReceiver<TerminalPacket>,
    marker: &[u8],
) -> Vec<u8> {
    println!("Awaiting {}", String::from_utf8_lossy(marker).trim());
    let mut bytes = Vec::new();
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let packet = receiver.recv().await.expect("output stream ended");
            assert!(!packet.closed, "terminal closed early: {:?}", packet.error);
            terminals
                .acknowledge(&packet.session_id, &packet.channel_id, packet.sequence)
                .await
                .unwrap();
            bytes.extend(packet.data);
            if bytes.windows(marker.len()).any(|part| part == marker) {
                return;
            }
        }
    })
    .await;
    assert!(
        result.is_ok(),
        "remote command timed out; tail: {:?}",
        String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(600)..])
    );
    bytes
}
async fn send(terminals: &TerminalManager, session: &str, id: &str, command: &str) {
    terminals
        .write(session, id, command.as_bytes().to_vec())
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ONESHELL_TEST_DB and ONESHELL_TEST_SERVER, an explicitly selected trusted Linux test host"]
async fn saved_linux_terminal_acceptance() {
    let db_path = std::env::var("ONESHELL_TEST_DB").expect("test database copy required");
    let server_id = std::env::var("ONESHELL_TEST_SERVER").expect("selected server ID required");
    let db = Arc::new(
        Database::open(std::path::Path::new(&db_path))
            .await
            .unwrap(),
    );
    let sessions = Arc::new(SessionManager::new(db.clone(), Arc::new(Events)));
    let app = SshApplication::new(
        db.clone(),
        Arc::new(OsCredentialStore),
        db.clone(),
        sessions.clone(),
        db,
    );
    let terminals = TerminalManager::new(sessions.clone());
    let session = uuid::Uuid::new_v4().to_string();
    let connected = ConnectServerUseCase::execute(&app, &server_id, &session)
        .await
        .unwrap();
    assert_eq!(
        connected.status,
        SshConnectionStatus::Connected,
        "host must already be explicitly trusted in OneShell"
    );
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    let (output1, mut receiver1) = mpsc::unbounded_channel();
    let (output2, mut receiver2) = mpsc::unbounded_channel();
    terminals
        .open(
            &session,
            &first,
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(Output(output1)),
        )
        .await
        .unwrap();
    send(&terminals, &session, &first, "pwd; ls -d /tmp; cd /tmp; cat /etc/os-release; printf '\\n中文终端✅\\n'; printf '\\n__ONE_BASIC__\\n'\r").await;
    let basic = until(&terminals, &mut receiver1, b"\r\n__ONE_BASIC__\r\n").await;
    let text = String::from_utf8_lossy(&basic);
    assert!(text.contains("/tmp") && text.contains("ID=") && text.contains("中文终端✅"));
    terminals
        .resize(
            &session,
            &first,
            TerminalSize {
                cols: 100,
                rows: 35,
            },
        )
        .await
        .unwrap();
    send(
        &terminals,
        &session,
        &first,
        "stty size; printf '\\n__ONE_SIZE__\\n'\r",
    )
    .await;
    let resized = until(&terminals, &mut receiver1, b"\r\n__ONE_SIZE__\r\n").await;
    assert!(String::from_utf8_lossy(&resized).contains("35 100"));
    send(
        &terminals,
        &session,
        &first,
        "printf 'arrow-yeX\x1b[D\x1b[3~s'\rprintf '\\n__ONE_ARROW__\\n'\r",
    )
    .await;
    assert!(String::from_utf8_lossy(
        &until(&terminals, &mut receiver1, b"\r\n__ONE_ARROW__\r\n").await
    )
    .contains("arrow-yes"));
    send(
        &terminals,
        &session,
        &first,
        "cd /tm\t\rpwd\rprintf '\\n__ONE_TAB__\\n'\r",
    )
    .await;
    let tab = until(&terminals, &mut receiver1, b"\r\n__ONE_TAB__\r\n").await;
    assert!(String::from_utf8_lossy(&tab).contains("\r\n/tmp\r\n"));
    send(&terminals, &session, &first, "sleep 30\r").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    send(&terminals, &session, &first, "\x03").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    send(
        &terminals,
        &session,
        &first,
        "printf '\\n__ONE_INTERRUPT__\\n'\r",
    )
    .await;
    until(&terminals, &mut receiver1, b"\r\n__ONE_INTERRUPT__\r\n").await;
    send(&terminals, &session, &first, "top -d 1\r").await;
    until(&terminals, &mut receiver1, b"load average:").await;
    send(&terminals, &session, &first, "\x03").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    send(&terminals, &session, &first, "printf '\\n__ONE_TOP__\\n'\r").await;
    until(&terminals, &mut receiver1, b"\r\n__ONE_TOP__\r\n").await;
    send(&terminals, &session, &first, "vim -Nu NONE -i NONE -n\r").await;
    until(&terminals, &mut receiver1, b"\x1b[?1049h").await;
    send(&terminals, &session, &first, "iOneShell中文").await;
    until(&terminals, &mut receiver1, "OneShell中文".as_bytes()).await;
    send(&terminals, &session, &first, "\x1b").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    send(&terminals, &session, &first, ":q!\r").await;
    until(&terminals, &mut receiver1, b"\x1b[?1049l").await;
    send(&terminals, &session, &first, "printf '\\n__ONE_VIM__\\n'\r").await;
    until(&terminals, &mut receiver1, b"\r\n__ONE_VIM__\r\n").await;
    let started = Instant::now();
    send(
        &terminals,
        &session,
        &first,
        "head -c 1048576 /dev/zero | tr '\\000' 'x'; printf '\\n__ONE_BULK__\\n'\r",
    )
    .await;
    let bulk = until(&terminals, &mut receiver1, b"\r\n__ONE_BULK__\r\n").await;
    assert!(bulk.iter().filter(|&&b| b == b'x').count() >= 1048576);
    println!(
        "1 MiB raw SSH output received with acknowledgements in {:?}",
        started.elapsed()
    );
    terminals
        .open(
            &session,
            &second,
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(Output(output2)),
        )
        .await
        .unwrap();
    terminals.close(&session, &first).await.unwrap();
    assert_eq!(
        sessions.get(&session).await.unwrap().status,
        SshConnectionStatus::Connected
    );
    send(
        &terminals,
        &session,
        &second,
        "printf '\\n__ONE_INDEPENDENT__\\n'\r",
    )
    .await;
    until(&terminals, &mut receiver2, b"\r\n__ONE_INDEPENDENT__\r\n").await;
    send(&terminals, &session, &second, "\x04").await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(packet) = receiver2.recv().await {
            if packet.closed {
                assert_eq!(packet.exit_code, Some(0));
                break;
            }
            let _ = terminals
                .acknowledge(&session, &second, packet.sequence)
                .await;
        }
    })
    .await
    .unwrap();
    let third = uuid::Uuid::new_v4().to_string();
    let (output3, mut receiver3) = mpsc::unbounded_channel();
    terminals
        .open(
            &session,
            &third,
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(Output(output3)),
        )
        .await
        .unwrap();
    sessions.disconnect(&session).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(packet) = receiver3.recv().await {
            if packet.closed {
                break;
            }
        }
    })
    .await
    .unwrap();
    terminals.shutdown().await;
    sessions.shutdown().await;
    println!("Linux shell, commands, UTF-8, arrows, Ctrl+C/D, resize, top, vim, channel isolation and disconnect cleanup passed");
}
