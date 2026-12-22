use crate::{
    domain::{services::systemd::*, ssh::*},
    infrastructure::ssh::session_manager::SessionManager,
};
use async_trait::async_trait;
use russh::ChannelMsg;
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tokio::sync::{oneshot, Semaphore};

const UNIT_FILES_MARKER: &str = "\n__ONESHELL_UNIT_FILES__\n";

fn parse_units(stdout: &str) -> Result<Vec<ServiceUnit>> {
    let (loaded, installed) = stdout
        .split_once(UNIT_FILES_MARKER)
        .ok_or_else(|| SshError::ServiceError("无法读取 systemctl 服务列表。".into()))?;
    let mut units: BTreeMap<_, _> = loaded
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let name = fields.next()?;
            if !name.ends_with(".service") {
                return None;
            }
            let load = fields.next()?;
            let active = fields.next()?;
            let sub = fields.next()?;
            let description = fields.collect::<Vec<_>>().join(" ");
            let unit = ServiceUnit {
                name: name.into(),
                load: load.into(),
                active: active.into(),
                sub: sub.into(),
                description,
            };
            Some((name, unit))
        })
        .collect();
    for name in installed
        .lines()
        .filter_map(|line| line.split_whitespace().next())
    {
        if name.ends_with(".service") && !name.ends_with("@.service") {
            units.entry(name).or_insert_with(|| ServiceUnit {
                name: name.into(),
                load: "unloaded".into(),
                active: "unloaded".into(),
                sub: String::new(),
                description: String::new(),
            });
        }
    }
    Ok(units.into_values().collect())
}

pub struct SshServiceManager {
    sessions: Arc<SessionManager>,
    open_slots: Arc<Semaphore>,
}

impl SshServiceManager {
    pub fn new(sessions: Arc<SessionManager>) -> Self {
        Self {
            sessions,
            open_slots: Arc::new(Semaphore::new(16)),
        }
    }

    async fn run(&self, session_id: &str, command: String) -> Result<(String, String, u32)> {
        let session = self.sessions.entry(session_id).await?;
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
            .map_err(|_| SshError::ServiceError("服务连接繁忙，请稍后重试。".into()))?;
        let (sender, receiver) = oneshot::channel();
        let disconnected = session.cancel.clone();
        // Retain channel ownership until OPEN is confirmed, even if the caller times out.
        tokio::spawn(async move {
            let _permit = permit;
            let opened = tokio::select! {
                biased;
                _ = disconnected.cancelled() => return,
                result = handle.channel_open_session() => result.map_err(|_| SshError::TerminalError),
            };
            if let Err(Ok(channel)) = sender.send(opened) {
                let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
            }
        });
        let mut channel = tokio::time::timeout(Duration::from_secs(10), receiver)
            .await
            .map_err(|_| SshError::ConnectionTimeout)?
            .map_err(|_| SshError::SessionClosed)??;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut status = None;
        let read = async {
            channel
                .exec(true, command)
                .await
                .map_err(|_| SshError::TerminalError)?;
            while let Some(message) = channel.wait().await {
                match message {
                    ChannelMsg::Data { data } => {
                        if stdout.len() + data.len() > 1024 * 1024 {
                            return Err(SshError::TerminalError);
                        }
                        stdout.extend_from_slice(&data);
                    }
                    ChannelMsg::ExtendedData { data, .. } => {
                        let count = data.len().min(8192usize.saturating_sub(stderr.len()));
                        stderr.extend_from_slice(&data[..count]);
                    }
                    ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                    ChannelMsg::Failure | ChannelMsg::ExitSignal { .. } => {
                        return Err(SshError::TerminalError)
                    }
                    ChannelMsg::Close => break,
                    _ => (),
                }
            }
            status.ok_or(SshError::TerminalError)
        };
        let result = tokio::select! {
            biased;
            _ = session.cancel.cancelled() => Err(SshError::SessionClosed),
            result = tokio::time::timeout(Duration::from_secs(45), read) => result.unwrap_or(Err(SshError::ConnectionTimeout)),
        };
        if result.is_err() {
            let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
        }
        Ok((
            String::from_utf8_lossy(&stdout).into_owned(),
            String::from_utf8_lossy(&stderr).into_owned(),
            result?,
        ))
    }
}

#[async_trait]
impl ServiceManager for SshServiceManager {
    async fn list(&self, session_id: &str) -> Result<Vec<ServiceUnit>> {
        let (stdout, stderr, status) = self
            .run(
                session_id,
                concat!("/bin/sh -c 'set -e; export LC_ALL=C; ",
                    "[ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1 || exit 64; ",
                    "systemctl list-units --type=service --all --no-legend --no-pager --plain --full; ",
                    "printf \"\\n%s\\n\" __ONESHELL_UNIT_FILES__; ",
                    "exec systemctl list-unit-files --type=service --no-legend --no-pager --full'").into(),
            )
            .await?;
        if matches!(status, 64 | 127) {
            return Err(SshError::ServiceError(
                "当前服务器未运行 Linux systemd。".into(),
            ));
        }
        if status != 0 {
            return Err(SshError::ServiceError(if stderr.trim().is_empty() {
                "systemctl 服务查询失败".into()
            } else {
                stderr.trim().to_string()
            }));
        }
        parse_units(&stdout)
    }

    async fn act(&self, session_id: &str, action: &str, service: &str) -> Result<()> {
        let (stdout, stderr, status) = self
            .run(
                session_id,
                format!("/bin/sh -c 'export LC_ALL=C; exec systemctl --no-ask-password {action} -- \"{service}\"'"),
            )
            .await?;
        if status == 0 {
            Ok(())
        } else {
            let message = if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            };
            Err(SshError::ServiceError(if message.is_empty() {
                "systemctl 服务操作失败".into()
            } else {
                message.into()
            }))
        }
    }

    async fn logs(&self, session_id: &str, service: &str) -> Result<String> {
        let (stdout, stderr, status) = self.run(
            session_id,
            format!("/bin/sh -c 'exec journalctl --no-pager --output=short-iso --lines=500 --unit=\"{service}\"'"),
        ).await?;
        if status != 0 {
            return Err(SshError::ServiceError(if stderr.trim().is_empty() {
                "无法读取服务日志。".into()
            } else {
                stderr.trim().into()
            }));
        }
        Ok(if stderr.trim().is_empty() { stdout } else { format!("{stderr}\n{stdout}") })
    }
}

#[cfg(test)]
mod tests {
    use super::parse_units;

    #[test]
    fn lists_loaded_and_installed_units_without_duplicates_or_templates() {
        let services = parse_units(concat!(
            "\nsshd.service loaded active running OpenSSH server daemon\n",
            "__ONESHELL_UNIT_FILES__\nsshd.service enabled\ncron.service disabled\nworker@.service static\n"
        )).unwrap();
        assert_eq!(services.len(), 2);
        assert_eq!(services[0].name, "cron.service");
        assert_eq!(services[0].active, "unloaded");
        assert_eq!(services[1].active, "active");
        assert_eq!(services[1].description, "OpenSSH server daemon");
    }
}
