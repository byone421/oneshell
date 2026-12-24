use crate::domain::ssh::*;
use async_trait::async_trait;
use std::{collections::HashMap, path::PathBuf, time::SystemTime};

pub struct NativeSshConfigStore;

fn path() -> Result<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or_else(|| SshError::ServiceError("无法确定用户主目录".into()))?;
    Ok(PathBuf::from(home).join(".ssh").join("config"))
}

fn timestamp() -> String { format!("{:?}", SystemTime::now()) }

#[derive(Default)]
struct Entry { alias: String, values: HashMap<String, String>, forwards: Vec<(String, String)> }

fn parse(content: &str) -> SshConfigImportResult {
    let mut entries = Vec::new();
    let mut current: Option<Entry> = None;
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        let mut parts = line.splitn(2, |c: char| c.is_whitespace() || c == '=').map(str::trim).filter(|part| !part.is_empty());
        let Some(key) = parts.next() else { continue; };
        let value = parts.next().unwrap_or("").trim().trim_start_matches('=').trim().trim_matches('"').to_owned();
        if key.eq_ignore_ascii_case("host") {
            if let Some(entry) = current.take() { entries.push(entry); }
            let alias = value.split_whitespace().next().unwrap_or("").to_owned();
            if alias.is_empty() || alias.contains('*') || alias.contains('?') || alias.starts_with('!') { current = None; } else { current = Some(Entry { alias, ..Default::default() }); }
            continue;
        }
        let Some(entry) = current.as_mut() else { continue; };
        if matches!(key.to_ascii_lowercase().as_str(), "localforward" | "remoteforward" | "dynamicforward") { entry.forwards.push((key.to_ascii_lowercase(), value)); } else { entry.values.insert(key.to_ascii_lowercase(), value); }
    }
    if let Some(entry) = current { entries.push(entry); }
    let aliases: HashMap<_, _> = entries.iter().map(|entry| (entry.alias.clone(), uuid::Uuid::new_v4().to_string())).collect();
    let now = timestamp();
    let mut warnings = Vec::new();
    let servers = entries.into_iter().map(|entry| {
        let host = entry.values.get("hostname").cloned().unwrap_or_else(|| entry.alias.clone());
        let port = entry.values.get("port").and_then(|value| value.parse().ok()).unwrap_or(22);
        let username = entry.values.get("user").cloned().unwrap_or_default();
        if username.is_empty() { warnings.push(format!("Host {} 缺少 User，已导入但连接前需要补充用户名", entry.alias)); }
        let private_key_path = entry.values.get("identityfile").cloned();
        let proxy_mode = if entry.values.contains_key("proxyjump") { ProxyMode::Jump } else if entry.values.contains_key("proxycommand") { ProxyMode::Command } else { ProxyMode::Direct };
        let jump_ids: Vec<String> = entry.values.get("proxyjump").map(|value| value.split(',').filter_map(|alias| aliases.get(alias.trim()).cloned()).collect()).unwrap_or_default();
        if entry.values.get("proxyjump").is_some() && jump_ids.is_empty() { warnings.push(format!("Host {} 的 ProxyJump 无法匹配 OneShell 服务器", entry.alias)); }
        let mut profiles = Vec::new();
        for (kind, value) in entry.forwards {
            let fields: Vec<_> = value.split_whitespace().collect();
            if kind == "dynamicforward" && fields.len() >= 1 { if let Some((address, port)) = split_bind(fields[0]) { profiles.push(ForwardSpec { id: uuid::Uuid::new_v4().to_string(), kind: ForwardKind::Dynamic, bind_address: address, bind_port: port, destination_host: None, destination_port: None, auto_start: true }); } }
            else if fields.len() >= 2 { if let (Some((address, bind_port)), Some((host, destination_port))) = (split_bind(fields[0]), split_destination(fields[1])) { let forward_kind = if kind == "localforward" { ForwardKind::Local } else { ForwardKind::Remote }; profiles.push(ForwardSpec { id: uuid::Uuid::new_v4().to_string(), kind: forward_kind, bind_address: address, bind_port, destination_host: Some(host), destination_port: Some(destination_port), auto_start: true }); } }
        }
        Server { id: aliases[&entry.alias].clone(), name: entry.alias.clone(), host, port, username, auth_type: if private_key_path.is_some() { AuthType::PrivateKey } else { AuthType::Password }, credential_ref: None, private_key_path, passphrase_ref: None, pending_credential_deletions: Vec::new(), group_id: None, remark: Some("从 ~/.ssh/config 导入".into()), sftp_local_paths: Vec::new(), sftp_remote_paths: Vec::new(), sort_order: 0, created_at: now.clone(), updated_at: now.clone(), ssh_options: SshAdvancedOptions { proxy_mode, proxy_jump_server_ids: jump_ids, proxy_command: entry.values.get("proxycommand").cloned(), forward_agent: entry.values.get("forwardagent").is_some_and(|value| value.eq_ignore_ascii_case("yes")), ssh_config_alias: Some(entry.alias), forwarding_profiles: profiles } }
    }).collect();
    SshConfigImportResult { servers, warnings }
}

fn split_bind(value: &str) -> Option<(String, u16)> { let (address, port) = value.rsplit_once(':')?; Some((if address.is_empty() { "127.0.0.1".into() } else { address.into() }, port.parse().ok()?)) }
fn split_destination(value: &str) -> Option<(String, u16)> { let (host, port) = value.rsplit_once(':')?; Some((host.into(), port.parse().ok()?)) }

fn export_content(servers: &[Server]) -> String {
    let aliases: HashMap<_, _> = servers.iter().map(|server| (server.id.as_str(), server.ssh_options.ssh_config_alias.as_deref().unwrap_or(&server.name))).collect();
    let mut output = String::from("# BEGIN ONESHELL MANAGED\n");
    for server in servers {
        let alias = server.ssh_options.ssh_config_alias.as_deref().unwrap_or(&server.name);
        output.push_str(&format!("\nHost {alias}\n  HostName {}\n  Port {}\n  User {}\n", server.host, server.port, server.username));
        if let Some(path) = &server.private_key_path { output.push_str(&format!("  IdentityFile {path}\n")); }
        match server.ssh_options.proxy_mode { ProxyMode::Jump => { let jumps: Vec<_> = server.ssh_options.proxy_jump_server_ids.iter().filter_map(|id| aliases.get(id.as_str())).copied().collect(); if !jumps.is_empty() { output.push_str(&format!("  ProxyJump {}\n", jumps.join(","))); } }, ProxyMode::Command => if let Some(command) = &server.ssh_options.proxy_command { output.push_str(&format!("  ProxyCommand {command}\n")); }, ProxyMode::Direct => {} }
        if server.ssh_options.forward_agent { output.push_str("  ForwardAgent yes\n"); }
        for forward in &server.ssh_options.forwarding_profiles { let bind = format!("{}:{}", forward.bind_address, forward.bind_port); match forward.kind { ForwardKind::Dynamic => output.push_str(&format!("  DynamicForward {bind}\n")), ForwardKind::Local => if let (Some(host), Some(port)) = (&forward.destination_host, forward.destination_port) { output.push_str(&format!("  LocalForward {bind} {host}:{port}\n")); }, ForwardKind::Remote => if let (Some(host), Some(port)) = (&forward.destination_host, forward.destination_port) { output.push_str(&format!("  RemoteForward {bind} {host}:{port}\n")); } } }
    }
    output.push_str("\n# END ONESHELL MANAGED\n"); output
}

#[async_trait]
impl SshConfigStore for NativeSshConfigStore {
    async fn import_default(&self) -> Result<SshConfigImportResult> {
        let content = tokio::fs::read_to_string(path()?).await
            .map_err(|error| SshError::ServiceError(format!("无法读取 ~/.ssh/config：{error}")))?;
        Ok(parse(&content))
    }
    async fn export_default(&self, servers: Vec<Server>) -> Result<()> {
        let file = path()?;
        if let Some(parent) = file.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|error| SshError::ServiceError(format!("无法创建 ~/.ssh 目录：{error}")))?;
        }
        let existing = match tokio::fs::read_to_string(&file).await {
            Ok(content) => content,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(SshError::ServiceError(format!("无法读取 ~/.ssh/config：{error}"))),
        };
        let begin = "# BEGIN ONESHELL MANAGED";
        let end = "# END ONESHELL MANAGED";
        let preserved = match (existing.find(begin), existing.find(end)) {
            (Some(start), Some(stop)) if start < stop => format!("{}{}", &existing[..start], &existing[stop + end.len()..]),
            (None, None) => existing,
            _ => return Err(SshError::ServiceError("~/.ssh/config 中的 OneShell 标记不完整或顺序错误".into())),
        };
        let separator = if preserved.trim().is_empty() { "" } else { "\n\n" };
        tokio::fs::write(file, format!("{}{separator}{}", preserved.trim_end(), export_content(&servers)))
            .await.map_err(|error| SshError::ServiceError(format!("无法写入 ~/.ssh/config：{error}")))
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn imports_equals_and_whitespace_directives() {
        let result = parse("Host=example\nHostName = example.com\nUser=alice\nPort 2222\n");
        assert_eq!(result.servers.len(), 1);
        let server = &result.servers[0];
        assert_eq!(server.name, "example");
        assert_eq!(server.host, "example.com");
        assert_eq!(server.username, "alice");
        assert_eq!(server.port, 2222);
    }
}
