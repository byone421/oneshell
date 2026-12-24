//! Real loopback SSH protocol; the fixture is an echo service, not a Linux shell.
use super::protocol_tests::*;
use super::*;
use crate::domain::terminal::*;
use crate::infrastructure::ssh::terminal::TerminalManager;
use std::sync::atomic::Ordering;
use tokio::sync::mpsc;

struct Output(mpsc::UnboundedSender<TerminalPacket>);
impl TerminalOutput for Output {
    fn send(&self, packet: TerminalPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::TerminalError)
    }
}

#[tokio::test]
async fn rejected_and_cancelled_channel_setup_is_closed_without_disconnecting_ssh() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    let hosts = Arc::new(Hosts::default());
    hosts.trust(&fixture.host_key()).await.unwrap();
    let sessions = Arc::new(SessionManager::new(hosts, Arc::new(Events::default())));
    sessions.reserve("session", "server").await.unwrap();
    sessions
        .establish("session", fixture.options(), secrets())
        .await
        .unwrap();
    let terminals = Arc::new(TerminalManager::new(sessions.clone()));
    for mode in 1..=3 {
        fixture.terminal_mode.store(mode, Ordering::SeqCst);
        let (sender, _receiver) = mpsc::unbounded_channel();
        let manager = terminals.clone();
        let opening = tokio::spawn(async move {
            manager
                .open(
                    "session",
                    "channel",
                    TerminalSize { cols: 80, rows: 24 },
                    None,
                    Arc::new(Output(sender)),
                )
                .await
        });
        if mode == 3 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            terminals.close("session", "channel").await.unwrap();
        }
        assert!(opening.await.unwrap().is_err());
        tokio::time::timeout(Duration::from_secs(3), async {
            while fixture.closed.load(Ordering::SeqCst) < mode {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            sessions.get("session").await.unwrap().status,
            SshConnectionStatus::Connected
        );
    }
    terminals.shutdown().await;
    sessions.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn duplex_output_resize_backpressure_and_eof_preserve_bytes_and_exit_status() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    let hosts = Arc::new(Hosts::default());
    hosts.trust(&fixture.host_key()).await.unwrap();
    let sessions = Arc::new(SessionManager::new(hosts, Arc::new(Events::default())));
    sessions.reserve("session", "server").await.unwrap();
    sessions
        .establish("session", fixture.options(), secrets())
        .await
        .unwrap();
    let terminals = Arc::new(TerminalManager::new(sessions.clone()));
    let (sender, mut receiver) = mpsc::unbounded_channel();
    terminals
        .open(
            "session",
            "channel",
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(Output(sender)),
        )
        .await
        .unwrap();
    let manager = terminals.clone();
    let writing = tokio::spawn(async move {
        for _ in 0..128 {
            manager
                .write("session", "channel", vec![b'x'; 16384])
                .await
                .unwrap();
            manager
                .resize(
                    "session",
                    "channel",
                    TerminalSize {
                        cols: 100,
                        rows: 35,
                    },
                )
                .await
                .unwrap();
        }
        manager
            .write("session", "channel", b"exit".to_vec())
            .await
            .unwrap();
    });
    // Deliberately let renderer credit fill before draining; the stream must resume.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let mut bytes = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let packet = receiver.recv().await.unwrap();
            assert_eq!(packet.session_id, "session");
            assert_eq!(packet.channel_id, "channel");
            if packet.closed {
                assert_eq!(packet.exit_code, Some(7));
                assert_eq!(packet.error, None);
                break;
            }
            assert!(packet.data.len() <= 16384);
            bytes.extend(packet.data);
            let _ = terminals
                .acknowledge("session", "channel", packet.sequence)
                .await;
        }
    })
    .await
    .unwrap();
    writing.await.unwrap();
    assert_eq!(bytes.iter().filter(|&&b| b == b'x').count(), 128 * 16384);
    assert_eq!(
        String::from_utf8_lossy(&bytes)
            .matches("size:100:35")
            .count(),
        128
    );
    terminals.shutdown().await;
    sessions.shutdown().await;
    fixture.stop().await;
}
