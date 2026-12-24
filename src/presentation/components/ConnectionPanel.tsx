import { useEffect, useRef, useState } from 'react';
import type { Server } from '@/domain/entities/server';
import { useSshStore, statusLabels, activeSession } from '@/presentation/stores/ssh-store';
import { errorMessage, isDesktop, sshGateway } from '@/infrastructure/api/ssh-api';
import { createSshUseCases } from '@/application/use-cases/ssh';
import { Terminal } from 'lucide-react';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { useI18n } from '@/presentation/i18n';
import { getSessionHostingPreference, saveSessionHostingPreference, type SessionHostingPreference } from '@/presentation/stores/session-hosting-preferences';

const useCases = createSshUseCases(sshGateway);

function ForgetHostKey({ server }: { server: Server }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return <><button className="secondary-button" disabled={busy} onClick={() => {
    setBusy(true); setMessage(null);
    void useCases.serverHostKey(server.id).then(async (key) => {
      if (!key) { setMessage('此主机和端口没有已保存的信任记录。'); return; }
      if (!window.confirm(t('删除 {host}:{port} 的信任记录？\n算法：{algorithm}\n指纹：{fingerprint}\n后续连接需重新核对指纹；现有连接不受影响。', { host: key.host, port: key.port, algorithm: key.algorithm, fingerprint: key.fingerprint }))) return;
      await useCases.forgetHostKey(key);
      setMessage('信任记录已删除，后续连接需重新核对指纹。');
    }).catch((e: unknown) => setMessage(errorMessage(e))).finally(() => setBusy(false));
  }}>{t('删除主机信任记录')}</button>{message && <p role="status">{t(message)}</p>}</>;
}

export function ConnectionPanel({ selected, onConfigure }: { selected: Server | null; onConfigure: () => void }) {
  const { t } = useI18n();
  const { sessions, error, connect, disconnect } = useSshStore();
  const [hosting, setHosting] = useState<SessionHostingPreference>(() => getSessionHostingPreference(selected?.id ?? ''));
  const pendingSessionIds = useRef<Set<string> | null>(null);
  useEffect(() => { setHosting(getSessionHostingPreference(selected?.id ?? '')); }, [selected?.id]);
  const serverSessions = Object.values(sessions).filter((s) => s.serverId === selected?.id);
  const updateHosting = (next: SessionHostingPreference) => {
    setHosting(next);
    if (selected) saveSessionHostingPreference(selected.id, next);
  };
  useEffect(() => {
    if (!selected || !pendingSessionIds.current) return;
    const newSession = serverSessions.find((session) => !pendingSessionIds.current?.has(session.sessionId));
    if (!newSession) return;
    if (newSession.status === 'connected') {
      pendingSessionIds.current = null;
      useTerminalStore.getState().focusSession(newSession.sessionId, newSession.serverId, selected.name);
    } else if (newSession.status === 'failed' || newSession.status === 'disconnected') {
      pendingSessionIds.current = null;
    }
  }, [serverSessions, selected?.id, selected?.name]);
  return <div className="terminal-welcome connection-panel">
    <div className="welcome-icon"><Terminal size={20} /></div>
    <h1>{selected?.name ?? t('开始连接服务器')}</h1>
    <p>{selected ? `${selected.username}@${selected.host}:${selected.port}` : t('从左侧选择或添加服务器。')}</p>
    <div className="connection-actions">
      {selected && <button className="primary-button" disabled={hosting.enabled && !/^[A-Za-z0-9_.-]{1,64}$/.test(hosting.name)} onClick={() => {
        const previousSessionIds = new Set(Object.keys(sessions));
        pendingSessionIds.current = previousSessionIds;
        void connect(selected.id, undefined, hosting.enabled ? { tool: hosting.tool, name: hosting.name } : null).then(() => {
          if (pendingSessionIds.current !== previousSessionIds) return;
          const newSession = Object.values(useSshStore.getState().sessions).find((session) => session.serverId === selected.id && !previousSessionIds.has(session.sessionId));
          if (!newSession || newSession.status === 'failed' || newSession.status === 'disconnected') pendingSessionIds.current = null;
        });
      }}>{t('连接 SSH / 新建独立会话')}</button>}
      <button className="secondary-button" onClick={onConfigure}>{t(selected ? '编辑服务器与凭据' : '添加服务器')}</button>
      {selected && isDesktop() && <ForgetHostKey key={`${selected.id}:${selected.host}:${selected.port}`} server={selected} />}
    </div>
    {selected && <fieldset className="session-hosting-options">
      <label><input type="checkbox" checked={hosting.enabled} onChange={(event) => updateHosting({ ...hosting, enabled: event.target.checked })} />{t('托管远程会话')}</label>
      <label>{t('托管工具')}<select disabled={!hosting.enabled} value={hosting.tool} onChange={(event) => updateHosting({ ...hosting, tool: event.target.value as SessionHostingPreference['tool'] })}><option value="tmux">tmux</option><option value="screen">screen</option></select></label>
      <label>{t('会话名称')}<input disabled={!hosting.enabled} maxLength={64} pattern="[A-Za-z0-9_.-]{1,64}" value={hosting.name} onChange={(event) => updateHosting({ ...hosting, name: event.target.value })} /></label>
    </fieldset>}
    {!isDesktop() && <p className="form-note">{t('浏览器仅提供界面预览；连接与凭据库需要桌面版。')}</p>}
    {error && <p className="connection-error" role="alert">{t(error)}</p>}
    <div className="session-list" aria-live="polite">
      {serverSessions.map((session) => <div className="session-row" key={session.sessionId}>
        <span className={`status-dot ${session.status}`} />
        <div><strong>{t(statusLabels[session.status])}</strong><small>{t('会话')} {session.sessionId.slice(0, 8)}</small>
          {session.error && <p className="connection-error">{t(errorMessage(session.error))}</p>}</div>
        {session.status === 'connected' && <button className="secondary-button" onClick={() => useTerminalStore.getState().focusSession(session.sessionId, session.serverId, selected?.name ?? 'SSH')}>{t('回到终端')}</button>}
        {activeSession(session) && <button className="secondary-button" onClick={() => void disconnect(session.sessionId)}>{t(session.status === 'connected' ? '断开连接' : '取消连接')}</button>}
      </div>)}
    </div>
  </div>;
}

export function HostKeyDialog() {
  const { t } = useI18n();
  const { sessions, confirm } = useSshStore();
  const pending = Object.values(sessions).find((s) => s.status === 'verifyingHost' && s.hostKey);
  if (!pending?.hostKey) return null;
  const key = pending.hostKey;
  return <div className="modal-backdrop"><section className="dialog host-key-dialog" role="dialog" aria-modal="true" aria-labelledby="host-key-title">
    <h2 id="host-key-title">{t('首次连接：确认服务器身份')}</h2>
    <p>{t('请通过可信渠道向管理员核对以下 SHA256 指纹。确认后才会保存信任记录并继续认证。')}</p>
    <dl><dt>{t('主机')}</dt><dd>{key.host}:{key.port}</dd><dt>{t('算法')}</dt><dd>{key.algorithm}</dd><dt>{t('指纹')}</dt><dd><code>{key.fingerprint}</code></dd><dt>{t('会话')}</dt><dd>{pending.sessionId.slice(0, 8)}</dd></dl>
    <div className="dialog-footer"><button autoFocus className="secondary-button" onClick={() => void confirm(pending.sessionId, false)}>{t('拒绝并断开')}</button><span className="dialog-spacer" /><button className="primary-button" onClick={() => void confirm(pending.sessionId, true)}>{t('指纹一致，信任并连接')}</button></div>
  </section></div>;
}
