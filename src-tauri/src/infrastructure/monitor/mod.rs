mod linux;
mod macos;
#[cfg(test)]
pub(crate) mod tests;
mod windows;

use crate::{
    domain::{monitor::*, ssh::*},
    infrastructure::ssh::{
        session::{now, Session},
        session_manager::SessionManager,
    },
};
use async_trait::async_trait;
use russh::{client::Msg, ChannelMsg, ChannelWriteHalf};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::{RwLock, Semaphore};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

struct Entry {
    cancel: CancellationToken,
    done: CancellationToken,
    session_id: String,
}
#[derive(Clone)]
pub struct MonitorManager {
    sessions: Arc<SessionManager>,
    entries: Arc<RwLock<HashMap<String, Arc<Entry>>>>,
    tasks: TaskTracker,
    cancel: CancellationToken,
    open_slots: Arc<Semaphore>,
}
struct ClosingChannel {
    write: Option<ChannelWriteHalf<Msg>>,
    tasks: TaskTracker,
}
impl Drop for ClosingChannel {
    fn drop(&mut self) {
        if let Some(write) = self.write.take() {
            self.tasks.spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(1), write.close()).await;
            });
        }
    }
}
impl MonitorManager {
    pub fn new(sessions: Arc<SessionManager>) -> Self {
        Self {
            sessions,
            entries: Arc::default(),
            tasks: TaskTracker::new(),
            cancel: CancellationToken::new(),
            open_slots: Arc::new(Semaphore::new(16)),
        }
    }
    async fn collect(&self, session: &Session, cancel: &CancellationToken) -> Result<Sample> {
        let handle = {
            let inner = session.inner.lock().await;
            if inner.info.status != SshConnectionStatus::Connected {
                return Err(SshError::SessionClosed);
            }
            inner.handle.clone().ok_or(SshError::SessionClosed)?
        };
        let permit = self
            .open_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| SshError::MonitorError)?;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let shutdown = self.cancel.clone();
        let disconnected = session.cancel.clone();
        let tasks = self.tasks.clone();
        // Keep OPEN alive for late replies. Its channel ID is unknown until confirmed.
        // At most 16 pending OPENs; disconnect/shutdown releases stalled requests.
        self.tasks.spawn(async move {
            let _permit = permit;
            let opened = tokio::select! {
                biased;
                _ = shutdown.cancelled() => return,
                _ = disconnected.cancelled() => return,
                result = handle.channel_open_session() => result.map(|channel| {
                    let (read, write) = channel.split();
                    (read, ClosingChannel { write: Some(write), tasks })
                }).map_err(|_| SshError::MonitorError),
            };
            let _ = sender.send(opened);
        });
        let collect = async {
            let (mut read, remote) = receiver.await.map_err(|_| SshError::SessionClosed)??;
            remote
                .write
                .as_ref()
                .ok_or(SshError::MonitorError)?
                .exec(true, linux::COMMAND)
                .await
                .map_err(|_| SshError::MonitorError)?;
            let mut data = Vec::new();
            let mut stderr = Vec::new();
            let mut status = None;
            while let Some(message) = read.wait().await {
                match message {
                    ChannelMsg::Data { data: chunk } => {
                        if data.len() + chunk.len() > 1024 * 1024 {
                            return Err(SshError::MonitorError);
                        }
                        data.extend_from_slice(&chunk);
                    }
                    ChannelMsg::ExtendedData { data, .. } => {
                        let length = data.len().min(8192 - stderr.len());
                        stderr.extend_from_slice(&data[..length]);
                    }
                    ChannelMsg::Failure | ChannelMsg::ExitSignal { .. } => {
                        return Err(SshError::MonitorError)
                    }
                    ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                    ChannelMsg::Close => break,
                    _ => (),
                }
            }
            if status == Some(64) {
                return Err(SshError::MonitorUnsupported);
            }
            if status != Some(0) {
                // Remote stderr is untrusted and may include secrets or log control characters.
                tracing::warn!(
                    ?status,
                    stderr_bytes = stderr.len(),
                    "Remote monitor command failed"
                );
                return Err(SshError::MonitorError);
            }
            linux::parse(std::str::from_utf8(&data).map_err(|_| SshError::MonitorError)?)
        };
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(SshError::SessionClosed),
            _ = cancel.cancelled() => Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(10), collect) => result.unwrap_or(Err(SshError::ConnectionTimeout)),
        }
    }
}
#[async_trait]
impl Monitors for MonitorManager {
    async fn start(
        &self,
        session_id: &str,
        id: &str,
        output: Arc<dyn MonitorOutput>,
    ) -> Result<()> {
        let _task = self.tasks.token();
        let session = self.sessions.entry(session_id).await?;
        let server_id = {
            let inner = session.inner.lock().await;
            if inner.info.status != SshConnectionStatus::Connected || session.cancel.is_cancelled()
            {
                return Err(SshError::SessionClosed);
            }
            inner.info.server_id.clone()
        };
        let entry = Arc::new(Entry {
            cancel: session.cancel.child_token(),
            done: CancellationToken::new(),
            session_id: session_id.into(),
        });
        {
            let mut entries = self.entries.write().await;
            if self.cancel.is_cancelled()
                || entries.contains_key(id)
                || entries.values().any(|e| e.session_id == session_id)
            {
                return Err(SshError::MonitorError);
            }
            entries.insert(id.into(), entry.clone());
        }
        let manager = self.clone();
        let id = id.to_string();
        let session_id = session_id.to_string();
        self.tasks.spawn(async move {
            let mut previous = None;
            let mut interval = tokio::time::interval(Duration::from_secs(4));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let result: Result<()> = async {
                loop {
                    tokio::select! {
                        biased;
                        _ = manager.cancel.cancelled() => break,
                        _ = entry.cancel.cancelled() => break,
                        _ = interval.tick() => (),
                    }
                    let sample = manager.collect(&session, &entry.cancel).await?;
                    if entry.cancel.is_cancelled() || manager.cancel.is_cancelled() {
                        break;
                    }
                    let metrics =
                        sample.metrics(previous.as_ref(), &server_id, &session_id, now() * 1000);
                    output.send(MonitorPacket {
                        monitor_id: id.clone(),
                        session_id: session_id.clone(),
                        metrics: Some(metrics),
                        stopped: false,
                        error: None,
                    })?;
                    previous = Some(sample);
                }
                Ok(())
            }
            .await;
            let cancelled = entry.cancel.is_cancelled() || manager.cancel.is_cancelled();
            entry.cancel.cancel();
            let _ = output.send(MonitorPacket {
                monitor_id: id.clone(),
                session_id,
                metrics: None,
                stopped: true,
                error: if cancelled {
                    None
                } else {
                    result.err().map(|e| e.to_string())
                },
            });
            manager.entries.write().await.remove(&id);
            entry.done.cancel();
        });
        Ok(())
    }
    async fn stop(&self, id: &str) -> Result<()> {
        let entry = self.entries.read().await.get(id).cloned();
        if let Some(entry) = entry {
            entry.cancel.cancel();
            entry.done.cancelled().await;
        }
        Ok(())
    }
    async fn shutdown(&self) {
        self.cancel.cancel();
        self.tasks.close();
        self.tasks.wait().await;
    }
}
