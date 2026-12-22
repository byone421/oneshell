use super::{
    client,
    session::{now, Session},
};
use crate::domain::ssh::*;
use async_trait::async_trait;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::{io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt}, net::{TcpListener, TcpStream}, sync::RwLock};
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

    async fn forward_handle(&self, session_id: &str) -> Result<(Arc<Session>, Arc<russh::client::Handle<super::handler::Handler>>)> {
        let session = self.entry(session_id).await?;
        let handle = session.inner.lock().await.handle.clone().ok_or(SshError::SessionClosed)?;
        Ok((session, handle))
    }
}

async fn socks5(mut socket: TcpStream, handle: Arc<russh::client::Handle<super::handler::Handler>>, origin: String) -> Result<()> {
    let version = socket.read_u8().await.map_err(|_| SshError::ForwardError)?;
    if version != 5 { return Err(SshError::ForwardInvalid("仅支持 SOCKS5".into())); }
    let methods = socket.read_u8().await.map_err(|_| SshError::ForwardError)? as usize;
    let mut offered = vec![0u8; methods];
    socket.read_exact(&mut offered).await.map_err(|_| SshError::ForwardError)?;
    if !offered.contains(&0) { socket.write_all(&[5, 0xff]).await.ok(); return Err(SshError::ForwardInvalid("SOCKS5 客户端不支持无认证模式".into())); }
    socket.write_all(&[5, 0]).await.map_err(|_| SshError::ForwardError)?;
    let mut request = [0u8; 4]; socket.read_exact(&mut request).await.map_err(|_| SshError::ForwardError)?;
    if request[0] != 5 || request[1] != 1 { socket.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await.ok(); return Err(SshError::ForwardInvalid("仅支持 SOCKS5 CONNECT".into())); }
    let (host, port) = match request[3] {
        1 => { let mut bytes = [0u8; 4]; socket.read_exact(&mut bytes).await.map_err(|_| SshError::ForwardError)?; (std::net::Ipv4Addr::from(bytes).to_string(), socket.read_u16().await.map_err(|_| SshError::ForwardError)?) },
        3 => { let len = socket.read_u8().await.map_err(|_| SshError::ForwardError)? as usize; let mut bytes = vec![0u8; len]; socket.read_exact(&mut bytes).await.map_err(|_| SshError::ForwardError)?; (String::from_utf8(bytes).map_err(|_| SshError::ForwardInvalid("SOCKS5 主机名无效".into()))?, socket.read_u16().await.map_err(|_| SshError::ForwardError)?) },
        4 => { let mut bytes = [0u8; 16]; socket.read_exact(&mut bytes).await.map_err(|_| SshError::ForwardError)?; (std::net::Ipv6Addr::from(bytes).to_string(), socket.read_u16().await.map_err(|_| SshError::ForwardError)?) },
        _ => { socket.write_all(&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0]).await.ok(); return Err(SshError::ForwardInvalid("SOCKS5 地址类型无效".into())); }
    };
    let channel = handle.channel_open_direct_tcpip(host, u32::from(port), origin, 0).await.map_err(|_| SshError::ForwardError)?;
    socket.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.map_err(|_| SshError::ForwardError)?;
    let mut remote = channel.into_stream();
    copy_bidirectional(&mut socket, &mut remote).await.map_err(|_| SshError::ForwardError)?;
    Ok(())
}

async fn direct_forward(mut socket: TcpStream, handle: Arc<russh::client::Handle<super::handler::Handler>>, spec: ForwardSpec) -> Result<()> {
    let host = spec.destination_host.ok_or_else(|| SshError::ForwardInvalid("缺少目标主机".into()))?;
    let port = spec.destination_port.ok_or_else(|| SshError::ForwardInvalid("缺少目标端口".into()))?;
    let channel = handle.channel_open_direct_tcpip(host, u32::from(port), spec.bind_address, u32::from(spec.bind_port)).await.map_err(|_| SshError::ForwardError)?;
    let mut remote = channel.into_stream();
    copy_bidirectional(&mut socket, &mut remote).await.map_err(|_| SshError::ForwardError)?;
    Ok(())
}

impl SessionManager {
    async fn forward_start(&self, session_id: &str, spec: ForwardSpec) -> Result<ForwardRuntime> {
        if spec.id.trim().is_empty() || spec.bind_address.trim().is_empty() || (spec.kind != ForwardKind::Dynamic && (spec.destination_host.as_deref().unwrap_or("").is_empty() || spec.destination_port.is_none())) {
            return Err(SshError::ForwardInvalid("端口转发配置无效".into()));
        }
        let (session, handle) = self.forward_handle(session_id).await?;
        if session.forwardings.lock().await.contains_key(&spec.id) { return Err(SshError::ForwardInvalid("转发 ID 已存在".into())); }
        let token = session.cancel.child_token();
        let mut runtime = ForwardRuntime { id: spec.id.clone(), session_id: session_id.into(), kind: spec.kind.clone(), bind_address: spec.bind_address.clone(), bind_port: spec.bind_port, destination_host: spec.destination_host.clone(), destination_port: spec.destination_port, auto_start: spec.auto_start, status: "starting".into(), error: None };
        match spec.kind {
            ForwardKind::Local | ForwardKind::Dynamic => {
                let listener = TcpListener::bind((spec.bind_address.as_str(), spec.bind_port)).await.map_err(|_| SshError::ForwardError)?;
                runtime.bind_port = listener.local_addr().map_err(|_| SshError::ForwardError)?.port();
                runtime.status = "running".into();
                session.forwardings.lock().await.insert(runtime.id.clone(), runtime.clone());
                session.forward_cancels.lock().await.insert(runtime.id.clone(), token.clone());
                let id = runtime.id.clone(); let origin = runtime.bind_address.clone();
                let dynamic = spec.kind == ForwardKind::Dynamic;
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            _ = token.cancelled() => break,
                            accepted = listener.accept() => {
                                let Ok((socket, _)) = accepted else { break; };
                                let h = handle.clone(); let origin = origin.clone(); let spec = spec.clone();
                                tokio::spawn(async move { let _ = if dynamic { socks5(socket, h, origin).await } else { direct_forward(socket, h, spec).await }; });
                            }
                        }
                    }
                    let mut forwardings = session.forwardings.lock().await;
                    if let Some(item) = forwardings.get_mut(&id) { item.status = "stopped".into(); }
                });
            }
            ForwardKind::Remote => {
                let port = handle.tcpip_forward(spec.bind_address.clone(), u32::from(spec.bind_port)).await.map_err(|_| SshError::ForwardError)?;
                runtime.bind_port = u16::try_from(port).map_err(|_| SshError::ForwardError)?;
                runtime.status = "running".into();
                session.forwardings.lock().await.insert(runtime.id.clone(), runtime.clone());
                session.forward_cancels.lock().await.insert(runtime.id.clone(), token);
            }
        }
        Ok(runtime)
    }

    async fn forward_stop(&self, session_id: &str, forward_id: &str) -> Result<()> {
        let (session, handle) = self.forward_handle(session_id).await?;
        let runtime = session.forwardings.lock().await.remove(forward_id).ok_or(SshError::ForwardInvalid("转发不存在".into()))?;
        if let Some(token) = session.forward_cancels.lock().await.remove(forward_id) { token.cancel(); }
        if runtime.kind == ForwardKind::Remote { let _ = handle.cancel_tcpip_forward(runtime.bind_address, u32::from(runtime.bind_port)).await; }
        Ok(())
    }

    async fn forward_list(&self, session_id: &str) -> Result<Vec<ForwardRuntime>> {
        let session = self.entry(session_id).await?;
        let values = session.forwardings.lock().await.values().cloned().collect();
        Ok(values)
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
        let auto_forwards = options.ssh_options.forwarding_profiles.clone();
        let forward_agent = options.ssh_options.forward_agent;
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
                entry.forward_agent.store(forward_agent, std::sync::atomic::Ordering::Release);
            }
            entry
                .publish(SshConnectionStatus::Connected, self.events.as_ref())
                .await;
            for spec in auto_forwards.into_iter().filter(|spec| spec.auto_start) {
                if let Err(error) = self.forward_start(id, spec).await {
                    tracing::warn!(%error, "Automatic SSH forwarding failed");
                }
            }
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

    async fn test_connection(
        &self,
        options: SshConnectionOptions,
        secrets: SshSecrets,
    ) -> Result<bool> {
        let _task = self.tasks.token();
        let id = uuid::Uuid::new_v4().to_string();
        let session = Arc::new(Session::new(
            &id,
            "connection-test",
            self.cancel.child_token(),
        ));
        let _cancel = session.cancel.clone().drop_guard();
        match client::connect(
            options,
            secrets,
            session,
            self.hosts.clone(),
            self.events.clone(),
        )
        .await?
        {
            Some(handle) => {
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "Connection test complete", "")
                    .await;
                Ok(true)
            }
            None => Ok(false),
        }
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
    async fn forward_start(&self, session_id: &str, spec: ForwardSpec) -> Result<ForwardRuntime> {
        SessionManager::forward_start(self, session_id, spec).await
    }
    async fn forward_stop(&self, session_id: &str, forward_id: &str) -> Result<()> {
        SessionManager::forward_stop(self, session_id, forward_id).await
    }
    async fn forward_list(&self, session_id: &str) -> Result<Vec<ForwardRuntime>> {
        SessionManager::forward_list(self, session_id).await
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
