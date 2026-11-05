import type { Server } from '@/domain/entities/server';
import { useSshStore, statusLabels, activeSession } from '@/presentation/stores/ssh-store';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { Terminal } from 'lucide-react';
import { useTerminalStore } from '@/presentation/stores/terminal-store';

export function ConnectionPanel({ selected, onConfigure }: { selected: Server | null; onConfigure: () => void }) {
  const { sessions, error, ready, connect, disconnect } = useSshStore();
  const serverSessions = Object.values(sessions).filter((s) => s.serverId === selected?.id);
  return <div className="terminal-welcome connection-panel">
    <div className="welcome-icon"><Terminal size={20} /></div>
    <h1>{selected?.name ?? '开始连接服务器'}</h1>
    <p>{selected ? `${selected.username}@${selected.host}:${selected.port}` : '从左侧选择或添加服务器。'}</p>
    <div className="connection-actions">
      {selected && <button className="primary-button" disabled={isDesktop() && !ready} onClick={() => void connect(selected.id)}>连接 SSH / 新建独立会话</button>}
      <button className="secondary-button" onClick={onConfigure}>{selected ? '编辑服务器与凭据' : '添加服务器'}</button>
    </div>
    {!isDesktop() && <p className="form-note">浏览器仅提供界面预览；连接与凭据库需要桌面版。</p>}
    {error && <p className="connection-error" role="alert">{error}</p>}
    <div className="session-list" aria-live="polite">
      {serverSessions.map((session) => <div className="session-row" key={session.sessionId}>
        <span className={`status-dot ${session.status}`} />
        <div><strong>{statusLabels[session.status]}</strong><small>会话 {session.sessionId.slice(0, 8)}</small>
          {session.error && <p className="connection-error">{errorMessage(session.error)}</p>}</div>
        {session.status === 'connected' && <button className="secondary-button" onClick={() => useTerminalStore.getState().open(session.sessionId, session.serverId, selected?.name ?? 'SSH')}>新建终端</button>}
        {activeSession(session) && <button className="secondary-button" onClick={() => void disconnect(session.sessionId)}>{session.status === 'connected' ? '断开连接' : '取消连接'}</button>}
      </div>)}
    </div>
    <p className="form-note">连接成功后自动打开终端。SFTP 和监控尚未实现。</p>
  </div>;
}

export function HostKeyDialog() {
  const { sessions, confirm } = useSshStore();
  const pending = Object.values(sessions).find((s) => s.status === 'verifyingHost' && s.hostKey);
  if (!pending?.hostKey) return null;
  const key = pending.hostKey;
  return <div className="modal-backdrop"><section className="dialog host-key-dialog" role="dialog" aria-modal="true" aria-labelledby="host-key-title">
    <h2 id="host-key-title">首次连接：确认服务器身份</h2>
    <p>请通过可信渠道向管理员核对以下 SHA256 指纹。确认后才会保存信任记录并继续认证。</p>
    <dl><dt>主机</dt><dd>{key.host}:{key.port}</dd><dt>算法</dt><dd>{key.algorithm}</dd><dt>指纹</dt><dd><code>{key.fingerprint}</code></dd><dt>会话</dt><dd>{pending.sessionId.slice(0, 8)}</dd></dl>
    <div className="dialog-footer"><button autoFocus className="secondary-button" onClick={() => void confirm(pending.sessionId, false)}>拒绝并断开</button><span className="dialog-spacer" /><button className="primary-button" onClick={() => void confirm(pending.sessionId, true)}>指纹一致，信任并连接</button></div>
  </section></div>;
}
