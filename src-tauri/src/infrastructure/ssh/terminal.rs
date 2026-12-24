use super::session_manager::SessionManager;
use crate::domain::{ssh::*, terminal::*};
use async_trait::async_trait;
use russh::{client::Msg, ChannelMsg, ChannelReadHalf, ChannelWriteHalf};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use tokio::sync::{mpsc, Mutex, OwnedSemaphorePermit, RwLock, Semaphore};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

const BATCH: usize = 16384;
const WINDOW: usize = 262144;
struct ClosingChannel {
    inner: Option<ChannelWriteHalf<Msg>>,
    tasks: TaskTracker,
}
impl ClosingChannel {
    fn new(channel: ChannelWriteHalf<Msg>, tasks: TaskTracker) -> Self {
        Self {
            inner: Some(channel),
            tasks,
        }
    }
    fn channel(&self) -> &ChannelWriteHalf<Msg> {
        // The channel is only taken during Drop.
        self.inner.as_ref().expect("channel is owned until Drop")
    }
}
impl Drop for ClosingChannel {
    fn drop(&mut self) {
        if let Some(channel) = self.inner.take() {
            self.tasks.spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
            });
        }
    }
}
enum Input {
    Data(Vec<u8>),
    Resize(TerminalSize),
}
struct Entry {
    session_id: String,
    cancel: CancellationToken,
    input: mpsc::Sender<Input>,
    pending: Mutex<BTreeMap<u64, OwnedSemaphorePermit>>,
    credit: Arc<Semaphore>,
    done: CancellationToken,
}
pub struct TerminalManager {
    sessions: Arc<SessionManager>,
    entries: Arc<RwLock<HashMap<String, Arc<Entry>>>>,
    tasks: TaskTracker,
    cancel: CancellationToken,
}
impl TerminalManager {
    pub fn new(sessions: Arc<SessionManager>) -> Self {
        Self {
            sessions,
            entries: Arc::new(RwLock::new(HashMap::new())),
            tasks: TaskTracker::new(),
            cancel: CancellationToken::new(),
        }
    }
    async fn entry(&self, session_id: &str, id: &str) -> Result<Arc<Entry>> {
        let entry = self
            .entries
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or(SshError::TerminalError)?;
        if entry.session_id != session_id || entry.cancel.is_cancelled() {
            return Err(SshError::TerminalError);
        }
        Ok(entry)
    }
}

async fn installed_host_tools(
    handle: &Arc<russh::client::Handle<super::handler::Handler>>,
) -> Result<HashSet<RemoteSessionHostTool>> {
    let mut channel = tokio::time::timeout(Duration::from_secs(10), handle.channel_open_session())
        .await
        .map_err(|_| SshError::ConnectionTimeout)?
        .map_err(|_| SshError::TerminalError)?;
    channel
        .exec(true, "command -v tmux 2>/dev/null; command -v screen 2>/dev/null")
        .await
        .map_err(|_| SshError::TerminalError)?;
    let mut output = Vec::new();
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => {
                if output.len() + data.len() <= 4096 {
                    output.extend_from_slice(&data);
                }
            }
            ChannelMsg::Close | ChannelMsg::Eof => break,
            _ => (),
        }
    }
    Ok(parse_host_tools(&output))
}

fn parse_host_tools(output: &[u8]) -> HashSet<RemoteSessionHostTool> {
    let text = String::from_utf8_lossy(output);
    let mut installed = HashSet::new();
    for path in text.lines() {
        match path.rsplit('/').next().unwrap_or(path).trim() {
            "tmux" => { installed.insert(RemoteSessionHostTool::Tmux); }
            "screen" => { installed.insert(RemoteSessionHostTool::Screen); }
            _ => (),
        }
    }
    installed
}

fn hosted_command(host: &RemoteSessionHost) -> String {
    let name = format!("'{}'", host.name);
    match host.tool {
        RemoteSessionHostTool::Tmux => format!("tmux new-session -A -s {name}"),
        RemoteSessionHostTool::Screen => format!("screen -xRR -S {name}"),
    }
}

#[cfg(test)]
mod hosting_tests {
    use super::*;

    #[test]
    fn detects_installed_host_tools_from_command_paths() {
        let installed = parse_host_tools(b"/usr/bin/tmux\n/usr/local/bin/screen\n");
        assert!(installed.contains(&RemoteSessionHostTool::Tmux));
        assert!(installed.contains(&RemoteSessionHostTool::Screen));
        assert!(parse_host_tools(b"").is_empty());
    }

    #[test]
    fn creates_attach_commands_for_each_host_tool() {
        assert_eq!(
            hosted_command(&RemoteSessionHost { tool: RemoteSessionHostTool::Tmux, name: "job_1".into() }),
            "tmux new-session -A -s 'job_1'"
        );
        assert_eq!(
            hosted_command(&RemoteSessionHost { tool: RemoteSessionHostTool::Screen, name: "job_1".into() }),
            "screen -xRR -S 'job_1'"
        );
    }
}

#[async_trait]
impl Terminals for TerminalManager {
    async fn open(
        &self,
        session_id: &str,
        id: &str,
        size: TerminalSize,
        hosted_session: Option<RemoteSessionHost>,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo> {
        size.validate()?;
        let session = self.sessions.entry(session_id).await?;
        let cancel = session.cancel.child_token();
        let (input, receiver) = mpsc::channel(32);
        let entry = Arc::new(Entry {
            session_id: session_id.into(),
            cancel,
            input,
            pending: Mutex::new(BTreeMap::new()),
            credit: Arc::new(Semaphore::new(WINDOW)),
            done: CancellationToken::new(),
        });
        let token = self.tasks.token();
        {
            let mut entries = self.entries.write().await;
            if self.cancel.is_cancelled() || entries.contains_key(id) {
                return Err(SshError::TerminalError);
            }
            entries.insert(id.into(), entry.clone());
        }
        let setup = async {
            let handle = {
                let inner = session.inner.lock().await;
                if inner.info.status != SshConnectionStatus::Connected {
                    return Err(SshError::SessionClosed);
                }
                inner
                    .handle
                    .as_ref()
                    .ok_or(SshError::SessionClosed)?
                    .clone()
            };
            let (hosted_session, hosting_warning) = if let Some(requested) = hosted_session {
                match installed_host_tools(&handle).await {
                    Ok(installed) if installed.contains(&requested.tool) => (Some(requested), None),
                    Ok(installed) => {
                        let tool = match requested.tool { RemoteSessionHostTool::Tmux => "tmux", RemoteSessionHostTool::Screen => "screen" };
                        let warning = if installed.is_empty() {
                            "服务器没有安装可用的 tmux 或 screen，已打开普通 SSH shell。".into()
                        } else {
                            format!("服务器未安装所选的 {tool} 托管工具，已打开普通 SSH shell。")
                        };
                        (None, Some(warning))
                    }
                    Err(_) => (None, Some("无法检查服务器上的 tmux/screen，已打开普通 SSH shell。".into())),
                }
            } else {
                (None, None)
            };
            let tasks = self.tasks.clone();
            let sessions = self.sessions.clone();
            let session_id = session_id.to_string();
            // Keep OPEN alive after caller cancellation, so a late confirmation is closed.
            // russh exposes no channel ID until confirmation; an unresponsive OPEN must
            // disconnect the transport at the deadline to release its protocol state.
            let opener = self.tasks.spawn(async move {
                match tokio::time::timeout(Duration::from_secs(15), handle.channel_open_session())
                    .await
                {
                    Ok(Ok(channel)) => {
                        let (read, write) = channel.split();
                        Ok((read, ClosingChannel::new(write, tasks)))
                    }
                    Ok(Err(_)) => Err(SshError::TerminalError),
                    Err(_) => {
                        let _ = sessions.disconnect(&session_id).await;
                        Err(SshError::ConnectionTimeout)
                    }
                }
            });
            let (mut read, channel) = opener.await.map_err(|_| SshError::TerminalError)??;
            if session.forward_agent.load(std::sync::atomic::Ordering::Acquire) {
                channel.channel().agent_forward(true).await.map_err(|_| SshError::TerminalError)?;
                let mut early_agent = Vec::new();
                wait_reply(&mut read, &mut early_agent).await?;
            }
            channel
                .channel()
                .request_pty(true, "xterm-256color", size.cols, size.rows, 0, 0, &[])
                .await
                .map_err(|_| SshError::TerminalError)?;
            let mut early = Vec::new();
            wait_reply(&mut read, &mut early).await?;
            if let Some(host) = &hosted_session {
                channel.channel().exec(true, hosted_command(host)).await.map_err(|_| SshError::TerminalError)?;
            } else {
                channel.channel().request_shell(true).await.map_err(|_| SshError::TerminalError)?;
            }
            wait_reply(&mut read, &mut early).await?;
            Ok((read, channel, early, hosted_session, hosting_warning))
        };
        let prepared = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(SshError::TerminalError),
            _ = entry.cancel.cancelled() => Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(15), setup) => result.unwrap_or(Err(SshError::ConnectionTimeout)),
        };
        let (read, channel, early, hosted_session, hosting_warning) = match prepared {
            Ok(value) => value,
            Err(error) => {
                entry.cancel.cancel();
                self.entries.write().await.remove(id);
                entry.done.cancel();
                return Err(error);
            }
        };
        let info = TerminalInfo {
            session_id: session_id.into(),
            channel_id: id.into(),
            hosted_session,
            hosting_warning,
        };
        let channel_id = id.to_string();
        let entries = self.entries.clone();
        let entry_for_task = entry.clone();
        self.tasks.spawn(async move {
            let entry = entry_for_task;
            let result = pump(
                read,
                channel,
                receiver,
                &entry,
                &channel_id,
                &*output,
                early,
            )
            .await;
            entry.cancel.cancel();
            entry.pending.lock().await.clear();
            let _ = output.send(TerminalPacket {
                session_id: entry.session_id.clone(),
                channel_id: channel_id.clone(),
                sequence: 0,
                data: Vec::new(),
                closed: true,
                exit_code: result.as_ref().ok().copied().flatten(),
                error: result.err().map(|e| e.to_string()),
            });
            entries.write().await.remove(&channel_id);
            entry.done.cancel();
        });
        drop(token);
        Ok(info)
    }
    async fn write(&self, session_id: &str, id: &str, bytes: Vec<u8>) -> Result<()> {
        if bytes.len() > BATCH {
            return Err(SshError::InvalidInput("输入过大".into()));
        }
        let entry = self.entry(session_id, id).await?;
        tokio::select! { _ = entry.cancel.cancelled() => Err(SshError::TerminalError), result = entry.input.send(Input::Data(bytes)) => result.map_err(|_| SshError::TerminalError) }
    }
    async fn resize(&self, session_id: &str, id: &str, size: TerminalSize) -> Result<()> {
        let entry = self.entry(session_id, id).await?;
        tokio::select! { _ = entry.cancel.cancelled() => Err(SshError::TerminalError), result = entry.input.send(Input::Resize(size.validate()?)) => result.map_err(|_| SshError::TerminalError) }
    }
    async fn acknowledge(&self, session_id: &str, id: &str, sequence: u64) -> Result<()> {
        let entry = self.entry(session_id, id).await?;
        entry.pending.lock().await.remove(&sequence);
        Ok(())
    }
    async fn close(&self, session_id: &str, id: &str) -> Result<()> {
        let entry = self.entries.read().await.get(id).cloned();
        if let Some(entry) = entry {
            if entry.session_id != session_id {
                return Err(SshError::TerminalError);
            }
            entry.cancel.cancel();
            let _ = tokio::time::timeout(Duration::from_secs(3), entry.done.cancelled()).await;
        }
        Ok(())
    }
    async fn shutdown(&self) {
        self.cancel.cancel();
        let entries: Vec<_> = self.entries.read().await.values().cloned().collect();
        for entry in entries {
            entry.cancel.cancel();
        }
        self.tasks.close();
        self.tasks.wait().await;
    }
}
async fn wait_reply(channel: &mut ChannelReadHalf, early: &mut Vec<u8>) -> Result<()> {
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Success => return Ok(()),
            ChannelMsg::Failure | ChannelMsg::Close | ChannelMsg::Eof => {
                return Err(SshError::TerminalError)
            }
            ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                if early.len() + data.len() > WINDOW {
                    return Err(SshError::TerminalError);
                }
                early.extend_from_slice(&data);
            }
            _ => (),
        }
    }
    Err(SshError::TerminalError)
}
async fn flush(
    buffer: &mut Vec<u8>,
    entry: &Entry,
    id: &str,
    output: &dyn TerminalOutput,
    sequence: &mut u64,
) -> Result<()> {
    while !buffer.is_empty() {
        let length = buffer.len().min(BATCH);
        let permit = tokio::select! {
            _ = entry.cancel.cancelled() => return Err(SshError::TerminalError),
            permit = entry.credit.clone().acquire_many_owned(length as u32) => permit.map_err(|_| SshError::TerminalError)?,
        };
        *sequence += 1;
        let data: Vec<_> = buffer.drain(..length).collect();
        entry.pending.lock().await.insert(*sequence, permit);
        output.send(TerminalPacket {
            session_id: entry.session_id.clone(),
            channel_id: id.into(),
            sequence: *sequence,
            data,
            closed: false,
            exit_code: None,
            error: None,
        })?;
    }
    Ok(())
}
async fn pump(
    mut channel_read: ChannelReadHalf,
    channel: ClosingChannel,
    mut input: mpsc::Receiver<Input>,
    entry: &Entry,
    id: &str,
    output: &dyn TerminalOutput,
    mut buffer: Vec<u8>,
) -> Result<Option<u32>> {
    let read = async {
        let mut sequence = 0;
        let mut exit_code = None;
        let mut tick = tokio::time::interval(Duration::from_millis(8));
        loop {
            if buffer.len() >= BATCH {
                flush(&mut buffer, entry, id, output, &mut sequence).await?;
            }
            tokio::select! {
                biased;
                _ = entry.cancel.cancelled() => break,
                _ = tick.tick(), if !buffer.is_empty() => flush(&mut buffer, entry, id, output, &mut sequence).await?,
                message = channel_read.wait() => match message {
                    Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => buffer.extend_from_slice(&data),
                    Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = Some(exit_status),
                    Some(ChannelMsg::Eof) => flush(&mut buffer, entry, id, output, &mut sequence).await?,
                    Some(ChannelMsg::Close) | None => { flush(&mut buffer, entry, id, output, &mut sequence).await?; break; },
                    _ => (),
                },
            }
        }
        Ok(exit_code)
    };
    let write = async {
        while let Some(item) = input.recv().await {
            match item {
                Input::Data(bytes) => channel
                    .channel()
                    .data_bytes(bytes)
                    .await
                    .map_err(|_| SshError::TerminalError)?,
                Input::Resize(size) => {
                    channel
                        .channel()
                        .window_change(size.cols, size.rows, 0, 0)
                        .await
                        .map_err(|_| SshError::TerminalError)?;
                }
            }
        }
        Ok(None)
    };
    let result = tokio::select! { biased; _ = entry.cancel.cancelled() => Ok(None), result = read => result, result = write => result };
    let _ = tokio::time::timeout(Duration::from_secs(1), channel.channel().close()).await;
    result
}
