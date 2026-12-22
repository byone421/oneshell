import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ForwardRuntime, ForwardSpec, Server, SshConfigImportResult, SshConnectionTestInput, SshError, SshGateway, SshSession, SshForwardingGateway } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';

export const isDesktop = () => '__TAURI_INTERNALS__' in window;
function desktop() {
  if (!isDesktop()) throw new Error('SSH 和系统凭据库仅在桌面版可用，请运行 npm run tauri dev。');
}

export const sshGateway: SshGateway = {
  async testConnection(input: SshConnectionTestInput) { desktop(); return invoke<boolean>('ssh_test_connection', { input }); },
  async connect(serverId, sessionId) { desktop(); return invoke('ssh_connect', { serverId, sessionId }); },
  async disconnect(sessionId) { desktop(); return invoke('ssh_disconnect', { sessionId }); },
  async getStatus(sessionId) { desktop(); return invoke('ssh_get_status', { sessionId }); },
  async list() { desktop(); return invoke('ssh_list_sessions'); },
  async confirmHost(sessionId, accept) { desktop(); return invoke('ssh_confirm_host_key', { sessionId, accept }); },
  async serverHostKey(serverId) { desktop(); return invoke('ssh_server_host_key', { serverId }); },
  async forgetHostKey(key) { desktop(); return invoke('ssh_forget_host_key', { key }); },
  async subscribe(callback) {
    desktop();
    const unlisten: (() => void)[] = [];
    try {
      for (const event of ['ssh://connecting', 'ssh://host-key-required', 'ssh://connected', 'ssh://disconnected', 'ssh://error']) {
        unlisten.push(await listen<SshSession>(event, ({ payload }) => callback(payload)));
      }
    } catch (error) { unlisten.forEach((stop) => stop()); throw error; }
    return () => unlisten.forEach((stop) => stop());
  }
};

export const sshForwardingGateway: SshForwardingGateway = {
  async start(sessionId: string, spec: ForwardSpec) { desktop(); return invoke<ForwardRuntime>('ssh_forward_start', { sessionId, spec }); },
  async stop(sessionId: string, forwardId: string) { desktop(); return invoke<void>('ssh_forward_stop', { sessionId, forwardId }); },
  async list(sessionId: string) { desktop(); return invoke<ForwardRuntime[]>('ssh_forward_list', { sessionId }); }
};
export async function importSshConfig() { desktop(); return invoke<SshConfigImportResult>('ssh_config_import'); }
export async function exportSshConfig() { desktop(); return invoke<void>('ssh_config_export'); }

export const listServers = () => invoke<Server[]>('server_list');
export const deleteServer = (serverId: string) => invoke<void>('server_delete', { serverId });
export const reorderServers = (ids: string[]) => invoke<Server[]>('server_reorder', { ids });
export function saveServer(server: Server, values: ServerFormValues) {
  desktop();
  return invoke<Server>('server_save', { input: { server,
    password: values.password || null, passphrase: values.passphrase || null,
    deletePassword: values.deletePassword ?? false, deletePassphrase: values.deletePassphrase ?? false
  } });
}

const messages: Record<string, string> = {
  terminalError: '终端通道已关闭或请求被拒绝', sftpError: 'SFTP 操作失败，请检查权限、路径和连接',
  transferError: '文件传输失败，请检查连接、文件权限及可用磁盘空间', transferCancelled: '传输已取消',
  fileExists: '目标已存在，需要明确确认覆盖',
  monitorError: '监控采集失败，请检查 Linux 系统接口、命令权限和 SSH 连接', monitorUnsupported: '当前仅支持 Linux 远程服务器监控',
  serviceError: 'systemctl 服务操作失败，请检查服务状态和账户权限',
  serverNotFound: '服务器配置不存在', sessionClosed: '会话已关闭',
  connectionTimeout: '连接超时，请检查地址、端口和网络', networkError: '无法连接 SSH 服务器，请检查网络和 SSH 服务',
  authenticationFailed: 'SSH 认证失败，请检查用户名和凭据', invalidPrivateKey: '无法读取或解密私钥，请检查路径、格式和口令',
  hostKeyMismatch: '安全警告：主机密钥已变化，已阻止连接。请通过可信渠道核实服务器身份。',
  credentialMissing: '系统凭据不存在，请编辑服务器并保存凭据', credentialUnavailable: '系统凭据库不可用，未保存明文凭据',
  credentialCleanupPending: '系统凭据清理失败；已保留清理记录，请再次保存或删除服务器以重试',
  databaseError: '本地数据库操作失败', internalError: '内部任务失败',
  fileChanged: '远程文件已被修改，请先处理冲突。', editFileTooLarge: '文件超过内置编辑器的 2 MiB 限制。',
  editTargetUnavailable: '远程文件已删除或不再是普通文件，已阻止保存。', externalCopyChanged: '外部编辑副本在保存期间发生变化，请重试。',
  systemEditorError: '无法使用系统默认应用打开文件。'
};
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const e = error as SshError;
    if (e.code === 'serviceError' && typeof e.message === 'string') return e.message.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 500);
    return messages[e.code] ?? (e.code === 'invalidInput' ? e.message : undefined) ?? '操作失败，请稍后重试';
  }
  return '操作失败，请稍后重试';
}
