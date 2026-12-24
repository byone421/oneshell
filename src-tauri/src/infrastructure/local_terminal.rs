use crate::domain::{ssh::*, terminal::*};
use async_trait::async_trait;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::{BTreeMap, HashMap},
    io::{Read, Write},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

struct Entry {
    session_id: String,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    cancel: CancellationToken,
    pending: Mutex<(BTreeMap<u64, usize>, usize, u64)>,
    output_ready: Condvar,
}

pub struct LocalTerminalManager {
    entries: Arc<Mutex<HashMap<String, Arc<Entry>>>>,
    tasks: TaskTracker,
    cancel: CancellationToken,
}

impl LocalTerminalManager {
    pub fn new() -> Self {
        Self {
            entries: Arc::new(Mutex::new(HashMap::new())),
            tasks: TaskTracker::new(),
            cancel: CancellationToken::new(),
        }
    }

    fn entry(&self, session_id: &str, channel_id: &str) -> Result<Arc<Entry>> {
        self.entries
            .lock()
            .map_err(|_| SshError::TerminalError)?
            .get(channel_id)
            .filter(|entry| entry.session_id == session_id)
            .cloned()
            .ok_or(SshError::TerminalError)
    }
}

#[async_trait]
impl LocalTerminals for LocalTerminalManager {
    async fn open_local(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
        shell: LocalShell,
        output: Arc<dyn TerminalOutput>,
    ) -> Result<TerminalInfo> {
        size.validate()?;
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: size.rows as u16,
                cols: size.cols as u16,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| SshError::ServiceError(e.to_string()))?;
        {
            let entries = self.entries.lock().map_err(|_| SshError::TerminalError)?;
            if entries.contains_key(channel_id) || self.cancel.is_cancelled() {
                return Err(SshError::TerminalError);
            }
        }
        let mut child = pair
            .slave
            .spawn_command(CommandBuilder::new(local_shell(shell)?))
            .map_err(|e| SshError::ServiceError(e.to_string()))?;
        drop(pair.slave);
        let reader = match pair.master.try_clone_reader() {
            Ok(reader) => reader,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SshError::ServiceError(error.to_string()));
            }
        };
        let writer = match pair.master.take_writer() {
            Ok(writer) => writer,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SshError::ServiceError(error.to_string()));
            }
        };
        let entry = Arc::new(Entry {
            session_id: session_id.into(),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            cancel: self.cancel.child_token(),
            pending: Mutex::new((BTreeMap::new(), 0, 0)),
            output_ready: Condvar::new(),
        });
        {
            let mut entries = self.entries.lock().map_err(|_| SshError::TerminalError)?;
            if entries.contains_key(channel_id) || self.cancel.is_cancelled() {
                entry.cancel.cancel();
                if let Ok(mut child) = entry.child.lock() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                return Err(SshError::TerminalError);
            }
            entries.insert(channel_id.into(), entry.clone());
        }
        let entries = self.entries.clone();
        let channel_id = channel_id.to_string();
        let returned_channel_id = channel_id.clone();
        let output_session_id = session_id.to_string();
        let returned_session_id = session_id.to_string();
        let token = entry.cancel.clone();
        let output_error = output.clone();
        self.tasks.spawn_blocking(move || {
            let mut reader = reader;
            let mut buffer = [0; 8192];
            loop {
                if token.is_cancelled() {
                    break;
                }
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(length) => {
                        let mut pending = match entry.pending.lock() {
                            Ok(pending) => pending,
                            Err(_) => break,
                        };
                        while pending.1 + length > 262144 && !token.is_cancelled() {
                            pending = match entry
                                .output_ready
                                .wait_timeout(pending, Duration::from_millis(100))
                            {
                                Ok((pending, _)) => pending,
                                Err(_) => return,
                            };
                        }
                        if token.is_cancelled() {
                            break;
                        }
                        pending.2 += 1;
                        let sequence = pending.2;
                        pending.0.insert(sequence, length);
                        pending.1 += length;
                        drop(pending);
                        if output
                            .send(TerminalPacket {
                                session_id: output_session_id.clone(),
                                channel_id: channel_id.clone(),
                                sequence,
                                data: buffer[..length].to_vec(),
                                closed: false,
                                exit_code: None,
                                error: None,
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            let _ = entry.child.lock().map(|mut child| {
                let _ = child.kill();
                child.wait()
            });
            let _ = output_error.send(TerminalPacket {
                session_id: output_session_id,
                channel_id: channel_id.clone(),
                sequence: 0,
                data: Vec::new(),
                closed: true,
                exit_code: None,
                error: None,
            });
            if let Ok(mut entries) = entries.lock() {
                entries.remove(&channel_id);
            }
        });
        Ok(TerminalInfo {
            session_id: returned_session_id,
            channel_id: returned_channel_id,
            hosted_session: None,
            hosting_warning: None,
        })
    }

    async fn write_local(&self, session_id: &str, channel_id: &str, bytes: Vec<u8>) -> Result<()> {
        let entry = self.entry(session_id, channel_id)?;
        let result = entry
            .writer
            .lock()
            .map_err(|_| SshError::TerminalError)?
            .write_all(&bytes)
            .map_err(|_| SshError::TerminalError);
        result
    }
    async fn resize_local(
        &self,
        session_id: &str,
        channel_id: &str,
        size: TerminalSize,
    ) -> Result<()> {
        let entry = self.entry(session_id, channel_id)?;
        let size = size.validate()?;
        let result = entry
            .master
            .lock()
            .map_err(|_| SshError::TerminalError)?
            .resize(PtySize {
                rows: size.rows as u16,
                cols: size.cols as u16,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| SshError::TerminalError);
        result
    }
    async fn acknowledge_local(
        &self,
        session_id: &str,
        channel_id: &str,
        sequence: u64,
    ) -> Result<()> {
        let entry = self.entry(session_id, channel_id)?;
        let mut pending = entry.pending.lock().map_err(|_| SshError::TerminalError)?;
        if let Some(length) = pending.0.remove(&sequence) {
            pending.1 -= length;
            entry.output_ready.notify_one();
        }
        Ok(())
    }
    async fn close_local(&self, session_id: &str, channel_id: &str) -> Result<()> {
        let entry = {
            let mut entries = self.entries.lock().map_err(|_| SshError::TerminalError)?;
            if entries
                .get(channel_id)
                .is_some_and(|entry| entry.session_id != session_id)
            {
                return Err(SshError::TerminalError);
            }
            entries.remove(channel_id)
        };
        if let Some(entry) = entry {
            entry.cancel.cancel();
            entry.output_ready.notify_all();
            let _ = entry.child.lock().map(|mut child| {
                let _ = child.kill();
                child.wait()
            });
        }
        Ok(())
    }
    async fn shutdown_local(&self) {
        self.cancel.cancel();
        let entries = if let Ok(mut entries) = self.entries.lock() {
            let active: Vec<_> = entries.values().cloned().collect();
            entries.clear();
            active
        } else {
            Vec::new()
        };
        for entry in &entries {
            entry.cancel.cancel();
            entry.output_ready.notify_all();
        }
        self.tasks.close();
        let _ = tokio::task::spawn_blocking(move || {
            for entry in entries {
                let _ = entry.child.lock().map(|mut child| {
                    let _ = child.kill();
                    child.wait()
                });
            }
        })
        .await;
        self.tasks.wait().await;
    }
}

fn local_shell(shell: LocalShell) -> Result<&'static str> {
    #[cfg(target_os = "windows")]
    {
        match shell {
            LocalShell::Cmd => Ok("cmd.exe"),
            LocalShell::PowerShell => Ok("powershell.exe"),
            LocalShell::Default => Ok("powershell.exe"),
        }
    }
    #[cfg(target_os = "macos")]
    {
        match shell {
            LocalShell::Default => Ok("/bin/zsh"),
            _ => Err(SshError::InvalidInput("此 shell 仅适用于 Windows".into())),
        }
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        match shell {
            LocalShell::Default => Ok("/bin/bash"),
            _ => Err(SshError::InvalidInput("此 shell 仅适用于 Windows".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    struct TestOutput(mpsc::Sender<TerminalPacket>);
    impl TerminalOutput for TestOutput {
        fn send(&self, packet: TerminalPacket) -> Result<()> {
            self.0.send(packet).map_err(|_| SshError::TerminalError)
        }
    }

    #[tokio::test]
    async fn local_pty_runs_a_command_and_closes() {
        let manager = LocalTerminalManager::new();
        let session_id = uuid::Uuid::new_v4().to_string();
        let channel_id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::channel();
        manager
            .open_local(
                &session_id,
                &channel_id,
                TerminalSize { cols: 80, rows: 24 },
                LocalShell::Default,
                Arc::new(TestOutput(sender)),
            )
            .await
            .unwrap();
        manager
            .write_local(&session_id, &channel_id, b"echo ONESHELL_PTY_OK\r".to_vec())
            .await
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut text = String::new();
        while Instant::now() < deadline && !text.contains("ONESHELL_PTY_OK") {
            let Ok(packet) = receiver.recv_timeout(Duration::from_millis(250)) else {
                continue;
            };
            text.push_str(&String::from_utf8_lossy(&packet.data));
            if packet.sequence != 0 {
                manager
                    .acknowledge_local(&session_id, &channel_id, packet.sequence)
                    .await
                    .unwrap();
            }
        }
        manager.close_local(&session_id, &channel_id).await.unwrap();
        manager.shutdown_local().await;
        assert!(
            text.contains("ONESHELL_PTY_OK"),
            "shell output was {text:?}"
        );
    }
}
