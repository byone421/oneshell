use super::{
    client,
    session::{now, Session},
};
use crate::domain::ssh::*;
use async_trait::async_trait;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::RwLock;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

pub struct SessionManager {
    entries: RwLock<HashMap<String, Arc<Session>>>,
    cancel: CancellationToken,
    tasks: TaskTracker,
    hosts: Arc<dyn HostKeyRepository>,
    events: Arc<dyn SshEvents>,
}

impl SessionManager {
    pub fn new(hosts: Arc<dyn HostKeyRepository>, events: Arc<dyn SshEvents>) -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
            cancel: CancellationToken::new(),
            tasks: TaskTracker::new(),
            hosts,
            events,
        }
    }
    pub(crate) async fn entry(&self, id: &str) -> Result<Arc<Session>> {
        self.entries
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or(SshError::SessionClosed)
    }
}

#[async_trait]
impl SshSessions for SessionManager {
    async fn reserve(&self, id: &str, server_id: &str) -> Result<()> {
        let mut entries = self.entries.write().await;
        if self.cancel.is_cancelled() {
            return Err(SshError::SessionClosed);
        }
        if entries.contains_key(id) {
            return Err(SshError::InvalidInput("会话 ID 已存在".into()));
        }
        // Keep a bounded status history; live sessions are never evicted.
        let mut closed: Vec<_> = entries
            .iter()
            .filter_map(|(id, entry)| {
                let inner = entry.inner.try_lock().ok()?;
                matches!(
                    inner.info.status,
                    SshConnectionStatus::Failed | SshConnectionStatus::Disconnected
                )
                .then(|| (inner.info.last_activity_at, id.clone()))
            })
            .collect();
        closed.sort();
        let remove_count = closed.len().saturating_sub(100);
        for (_, id) in closed.into_iter().take(remove_count) {
            entries.remove(&id);
        }
        let entry = Arc::new(Session::new(id, server_id, self.cancel.child_token()));
        // Registry lock only guards insertion/removal, never network operations.
        entries.insert(id.into(), entry.clone());
        drop(entries);
        entry
            .publish(SshConnectionStatus::Connecting, self.events.as_ref())
            .await;
        Ok(())
    }

    async fn establish(
        &self,
        id: &str,
        options: SshConnectionOptions,
        secrets: SshSecrets,
    ) -> Result<SshSession> {
        let entry = self.entry(id).await?;
        let _connection = entry.connection.lock().await;
        if entry.cancel.is_cancelled() {
            return Err(SshError::SessionClosed);
        }
        if entry.inner.lock().await.info.status != SshConnectionStatus::Connecting {
            return Err(SshError::InvalidInput("连接正在使用或等待主机确认".into()));
        }
        // Track the complete handshake so exit waits for cancellation and stream drop.
        let token = self.tasks.token();
        let result = client::connect(
            options,
            secrets,
            entry.clone(),
            self.hosts.clone(),
            self.events.clone(),
        )
        .await;
        let handle = match result {
            Ok(handle) => handle,
            Err(error) => {
                tracing::warn!(%error, "SSH connection attempt failed");
                self.fail(id, error.clone()).await;
                return Err(error);
            }
        };
        if let Some(handle) = handle {
            {
                let mut inner = entry.inner.lock().await;
                if entry.cancel.is_cancelled() {
                    return Err(SshError::SessionClosed);
                }
                inner.handle = Some(Arc::new(handle));
                inner.info.connected_at = Some(now());
            }
            entry
                .publish(SshConnectionStatus::Connected, self.events.as_ref())
                .await;
            let monitor = entry.clone();
            let events = self.events.clone();
            self.tasks.spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_secs(1));
                loop {
                    tokio::select! {
                        _ = monitor.cancel.cancelled() => break,
                        _ = interval.tick() => {
                            let mut inner = monitor.inner.lock().await;
                            if inner.handle.as_ref().is_none_or(|h| h.is_closed()) {
                                inner.handle.take();
                                inner.info.status = SshConnectionStatus::Disconnected;
                                inner.info.revision += 1;
                                inner.info.last_activity_at = now();
                                events.emit("ssh://disconnected", &inner.info);
                                monitor.cancel.cancel();
                                break;
                            }
                        }
                    }
                }
            });
        }
        if entry.inner.lock().await.info.host_key.is_some() {
            entry
                .publish(SshConnectionStatus::VerifyingHost, self.events.as_ref())
                .await;
        }
        let result = self.get(id).await;
        drop(token);
        result
    }

    async fn take_pending_host(&self, id: &str) -> Result<HostKey> {
        let entry = self.entry(id).await?;
        let _connection = entry.connection.lock().await;
        let mut inner = entry.inner.lock().await;
        if entry.cancel.is_cancelled() || inner.info.status != SshConnectionStatus::VerifyingHost {
            return Err(SshError::SessionClosed);
        }
        let key = inner.info.host_key.take().ok_or(SshError::SessionClosed)?;
        inner.info.status = SshConnectionStatus::Connecting;
        inner.info.revision += 1;
        self.events.emit("ssh://connecting", &inner.info);
        Ok(key)
    }
    async fn fail(&self, id: &str, error: SshError) {
        if let Ok(entry) = self.entry(id).await {
            let mut inner = entry.inner.lock().await;
            if entry.cancel.is_cancelled() {
                return;
            }
            inner.handle.take();
            inner.info.status = SshConnectionStatus::Failed;
            inner.info.revision += 1;
            inner.info.host_key = None;
            inner.info.error = Some(error);
            inner.info.last_activity_at = now();
            self.events.emit("ssh://error", &inner.info);
            entry.cancel.cancel();
        }
    }
    async fn disconnect(&self, id: &str) -> Result<()> {
        let entry = self.entry(id).await?;
        entry.cancel.cancel();
        let handle = {
            let mut inner = entry.inner.lock().await;
            if inner.info.status == SshConnectionStatus::Disconnected {
                return Ok(());
            }
            inner.info.status = SshConnectionStatus::Disconnected;
            inner.info.revision += 1;
            inner.info.host_key = None;
            inner.info.last_activity_at = now();
            let handle = inner.handle.take();
            self.events.emit("ssh://disconnected", &inner.info);
            handle
        };
        if let Some(handle) = handle {
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                handle.disconnect(russh::Disconnect::ByApplication, "Client disconnect", ""),
            )
            .await;
        }
        Ok(())
    }
    async fn get(&self, id: &str) -> Result<SshSession> {
        Ok(self.entry(id).await?.inner.lock().await.info.clone())
    }
    async fn list(&self) -> Vec<SshSession> {
        let entries: Vec<_> = self.entries.read().await.values().cloned().collect();
        let mut result = Vec::with_capacity(entries.len());
        for entry in entries {
            result.push(entry.inner.lock().await.info.clone());
        }
        result.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        result
    }
    async fn shutdown(&self) {
        self.cancel.cancel();
        let ids: Vec<_> = self.entries.read().await.keys().cloned().collect();
        for id in ids {
            let _ = self.disconnect(&id).await;
        }
        self.tasks.close();
        self.tasks.wait().await;
    }
}
