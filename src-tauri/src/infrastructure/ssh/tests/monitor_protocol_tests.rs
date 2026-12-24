//! Real loopback SSH protocol and Linux-format fixtures, not a remote Linux acceptance run.
use super::{protocol_tests::*, *};
use crate::{
    domain::{monitor::*, terminal::*},
    infrastructure::{monitor::MonitorManager, ssh::terminal::TerminalManager},
};
use std::sync::atomic::Ordering;
use tokio::sync::mpsc;

struct Output(mpsc::UnboundedSender<MonitorPacket>);
impl MonitorOutput for Output {
    fn send(&self, packet: MonitorPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::MonitorError)
    }
}
struct TerminalOut(mpsc::UnboundedSender<TerminalPacket>);
impl TerminalOutput for TerminalOut {
    fn send(&self, packet: TerminalPacket) -> Result<()> {
        self.0.send(packet).map_err(|_| SshError::TerminalError)
    }
}
async fn connect(fixture: &TestServer) -> Arc<SessionManager> {
    let hosts = Arc::new(Hosts::default());
    hosts.trust(&fixture.host_key()).await.unwrap();
    let sessions = Arc::new(SessionManager::new(hosts, Arc::new(Events::default())));
    sessions.reserve("session", "server").await.unwrap();
    sessions
        .establish("session", fixture.options(), secrets())
        .await
        .unwrap();
    sessions
}
async fn packet(rx: &mut mpsc::UnboundedReceiver<MonitorPacket>) -> MonitorPacket {
    tokio::time::timeout(Duration::from_secs(6), rx.recv())
        .await
        .unwrap()
        .unwrap()
}
#[tokio::test]
async fn monitor_samples_every_four_seconds_stop_and_disconnect_leave_terminal_independent() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    let sessions = connect(&fixture).await;
    let monitor = MonitorManager::new(sessions.clone());
    let terminals = TerminalManager::new(sessions.clone());
    let (tx, mut rx) = mpsc::unbounded_channel();
    monitor
        .start("session", "monitor", Arc::new(Output(tx)))
        .await
        .unwrap();
    let first = packet(&mut rx).await;
    assert_eq!(first.monitor_id, "monitor");
    assert_eq!(first.metrics.unwrap().cpu.usage_percent, None);
    let (term_tx, mut term_rx) = mpsc::unbounded_channel();
    terminals
        .open(
            "session",
            "pty",
            TerminalSize { cols: 80, rows: 24 },
            None,
            Arc::new(TerminalOut(term_tx)),
        )
        .await
        .unwrap();
    terminals
        .write("session", "pty", b"during-monitor".to_vec())
        .await
        .unwrap();
    let output = tokio::time::timeout(Duration::from_secs(2), term_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(output.data, b"during-monitor");
    terminals
        .acknowledge("session", "pty", output.sequence)
        .await
        .unwrap();
    let second = packet(&mut rx).await.metrics.unwrap();
    assert_eq!(second.cpu.usage_percent, Some(50.0));
    assert_eq!(second.network[0].receive_rate, Some(100.0));
    assert_eq!(fixture.execs.load(Ordering::SeqCst), 2);
    monitor.stop("monitor").await.unwrap();
    assert!(packet(&mut rx).await.stopped);
    tokio::time::sleep(Duration::from_millis(4200)).await;
    assert_eq!(fixture.execs.load(Ordering::SeqCst), 2);
    let (tx, mut rx) = mpsc::unbounded_channel();
    monitor
        .start("session", "monitor-2", Arc::new(Output(tx)))
        .await
        .unwrap();
    assert!(packet(&mut rx).await.metrics.is_some());
    sessions.disconnect("session").await.unwrap();
    assert!(packet(&mut rx).await.stopped);
    assert!(monitor
        .start(
            "session",
            "closed",
            Arc::new(Output(mpsc::unbounded_channel().0))
        )
        .await
        .is_err());
    monitor.shutdown().await;
    terminals.shutdown().await;
    sessions.shutdown().await;
    fixture.stop().await;
}
#[tokio::test]
async fn unsupported_rejected_malformed_and_cancelled_exec_close_without_breaking_ssh() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    let sessions = connect(&fixture).await;
    let monitor = MonitorManager::new(sessions.clone());
    for mode in [11, 12, 14, 13, 3] {
        let closed_before = fixture.closed.load(Ordering::SeqCst);
        fixture.terminal_mode.store(mode, Ordering::SeqCst);
        let (tx, mut rx) = mpsc::unbounded_channel();
        monitor
            .start("session", "monitor", Arc::new(Output(tx)))
            .await
            .unwrap();
        if mode == 13 || mode == 3 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            monitor.stop("monitor").await.unwrap();
        }
        let stopped = packet(&mut rx).await;
        assert!(stopped.stopped && stopped.metrics.is_none());
        assert_eq!(stopped.error.is_some(), mode != 13 && mode != 3);
        if mode == 11 {
            assert_eq!(
                stopped.error,
                Some(SshError::MonitorUnsupported.to_string())
            );
        }
        if mode == 13 || mode == 3 {
            tokio::time::timeout(Duration::from_secs(3), async {
                while fixture.closed.load(Ordering::SeqCst) <= closed_before {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        assert_eq!(
            sessions.get("session").await.unwrap().status,
            SshConnectionStatus::Connected
        );
    }
    monitor.shutdown().await;
    sessions.shutdown().await;
    fixture.stop().await;
}

#[tokio::test]
async fn command_timeout_and_application_shutdown_cancel_collectors() {
    let fixture = TestServer::start(new_key().public_key().clone()).await;
    fixture.terminal_mode.store(13, Ordering::SeqCst);
    let sessions = connect(&fixture).await;
    let monitor = MonitorManager::new(sessions.clone());
    let (tx, mut rx) = mpsc::unbounded_channel();
    monitor
        .start("session", "timeout", Arc::new(Output(tx)))
        .await
        .unwrap();
    let stopped = tokio::time::timeout(Duration::from_secs(12), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(stopped.stopped);
    assert_eq!(stopped.error, Some(SshError::ConnectionTimeout.to_string()));
    assert_eq!(fixture.execs.load(Ordering::SeqCst), 1);
    assert_eq!(
        sessions.get("session").await.unwrap().status,
        SshConnectionStatus::Connected
    );
    let (tx, mut rx) = mpsc::unbounded_channel();
    monitor
        .start("session", "shutdown", Arc::new(Output(tx)))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    tokio::time::timeout(Duration::from_secs(2), monitor.shutdown())
        .await
        .unwrap();
    assert!(packet(&mut rx).await.stopped);
    sessions.shutdown().await;
    fixture.stop().await;
}
