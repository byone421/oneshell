use super::handler::Handler;
use crate::domain::ssh::*;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

pub struct Session {
    pub inner: Mutex<SessionInner>,
    pub connection: Mutex<()>,
    pub cancel: CancellationToken,
    pub forwardings: Mutex<std::collections::HashMap<String, ForwardRuntime>>,
    pub forward_cancels: Mutex<std::collections::HashMap<String, CancellationToken>>,
    pub forward_agent: std::sync::atomic::AtomicBool,
}
pub struct SessionInner {
    pub info: SshSession,
    pub handle: Option<std::sync::Arc<russh::client::Handle<Handler>>>,
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Session {
    pub fn new(id: &str, server_id: &str, cancel: CancellationToken) -> Self {
        Self {
            cancel,
            connection: Mutex::new(()),
            inner: Mutex::new(SessionInner {
                handle: None,
                info: SshSession {
                    revision: 0,
                    session_id: id.into(),
                    server_id: server_id.into(),
                    status: SshConnectionStatus::Connecting,
                    connected_at: None,
                    last_activity_at: now(),
                    host_key: None,
                    error: None,
                },
            }),
            forwardings: Mutex::new(std::collections::HashMap::new()),
            forward_cancels: Mutex::new(std::collections::HashMap::new()),
            forward_agent: std::sync::atomic::AtomicBool::new(false),
        }
    }
    pub async fn publish(&self, status: SshConnectionStatus, events: &dyn SshEvents) {
        let mut inner = self.inner.lock().await;
        if self.cancel.is_cancelled() {
            return;
        }
        inner.info.status = status;
        inner.info.revision += 1;
        inner.info.last_activity_at = now();
        let event = match status {
            SshConnectionStatus::VerifyingHost => "ssh://host-key-required",
            SshConnectionStatus::Connected => "ssh://connected",
            SshConnectionStatus::Disconnected => "ssh://disconnected",
            SshConnectionStatus::Failed => "ssh://error",
            _ => "ssh://connecting",
        };
        events.emit(event, &inner.info);
    }
}
