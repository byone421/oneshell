import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { X } from 'lucide-react';
import { ExitConfirmation } from '@/presentation/components/ExitConfirmation';
import { windowApi } from '@/infrastructure/api/window-api';
import { sshGateway } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import type { Server, SshSession } from '@/domain/entities/server';
import appIcon from '@/assets/app-icon.png';
import '@/presentation/styles/index.css';

// Isolated preview: all sessions and exit calls below are explicitly simulated.
Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
const servers: Server[] = [
  { id: 'production', name: '生产服务器', host: '192.0.2.10', username: 'deploy', port: 22 },
  { id: 'staging', name: '测试服务器', host: '192.0.2.20', username: 'ubuntu', port: 22 },
  { id: 'development', name: '开发服务器', host: '192.0.2.30', username: 'dev', port: 2222 }
].map((item) => ({ ...item, authType: 'password', groupId: null, sortOrder: 0, createdAt: '', updatedAt: '' }));
const sample: SshSession[] = servers.map((server, index) => ({ serverId: server.id, sessionId: `preview-${index}`, revision: 1, status: index === 2 ? 'verifyingHost' : 'connected', connectedAt: null, lastActivityAt: 0, hostKey: null, error: null }));
useServerStore.setState({ servers });
let request: (() => void) | undefined;
let mode = 'connections';
const calls: boolean[] = [];
windowApi.onAppCloseRequested = async (listener) => { request = listener; return () => { if (request === listener) request = undefined; }; };
windowApi.exit = async (force = false) => {
  calls.push(force);
  if (mode === 'slow' && !force) return;
  window.dispatchEvent(new Event('preview-exited'));
};
sshGateway.list = async () => {
  if (mode === 'error') throw new Error('示例：无法读取会话状态，请重试。');
  return Object.values(useSshStore.getState().sessions);
};

function Preview() {
  const [theme, setTheme] = useState('light');
  const [scenario, setScenario] = useState('connections');
  const [notice, setNotice] = useState('');
  const [version, setVersion] = useState(0);
  const reset = (next: string) => {
    mode = next; calls.length = 0; setScenario(next); setNotice('');
    useSshStore.setState({ sessions: Object.fromEntries((next === 'empty' ? [] : sample).map((item) => [item.sessionId, item])) });
    useTransferStore.setState({ transfers: next === 'transfers' ? [{ transferId: 'preview', sessionId: sample[0].sessionId, serverId: servers[0].id, direction: 'download', fileName: 'backup.tar.gz', totalBytes: 100, transferredBytes: 50, progress: 50, speed: 10, status: 'running', error: null, updatedAt: 0 }] : [], downloads: [] });
    setVersion((current) => current + 1);
  };
  useEffect(() => { reset('connections'); }, []);
  useEffect(() => {
    const done = () => setNotice('已完成模拟退出，预览窗口不会关闭。');
    window.addEventListener('preview-exited', done);
    return () => window.removeEventListener('preview-exited', done);
  }, []);
  useEffect(() => { const timer = setTimeout(() => request?.(), 30); return () => clearTimeout(timer); }, [version]);
  return <div className="app-shell" data-theme={theme}>
    <header className="topbar"><div className="brand"><img className="brand-mark" src={appIcon} alt="" width={21} height={21} /><span>OneShell</span></div><div className="topbar-spacer" /><button className="icon-button" aria-label="关闭窗口" onClick={() => request?.()}><X size={17} /></button></header>
    <div className="app-body"><aside className="sidebar" style={{ padding: 20 }}><span className="sidebar-brand-label">服务器连接 · 示例</span>{servers.map((server) => <p key={server.id} style={{ fontSize: 12, marginTop: 24, color: 'var(--text-secondary)' }}>{server.name}</p>)}</aside><main style={{ padding: 40 }}><h1 style={{ fontSize: 20, fontWeight: 500 }}>退出交互预览</h1><p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>这里的会话均为示例，不会发起真实 SSH 连接。</p><button className="secondary-button" onClick={() => request?.()}>再次退出</button></main></div>
    <ExitConfirmation key={version} />
    <aside aria-label="预览控制" style={{ position: 'fixed', zIndex: 110, bottom: 16, left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 6, padding: '9px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--panel-background)', boxShadow: 'var(--floating-shadow)', fontSize: 11, whiteSpace: 'nowrap' }}>
      <span style={{ color: 'var(--text-muted)', marginRight: 8 }}>交互预览 · 示例数据</span>
      {Object.entries({ connections: '活动连接', transfers: '传输中', empty: '无连接', error: '查询失败', slow: '退出超时' }).map(([value, label]) => <button className="secondary-button" key={value} aria-pressed={scenario === value} onClick={() => reset(value)}>{label}</button>)}
      <button className="secondary-button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>切换主题</button>
      {notice && <span role="status" style={{ color: 'var(--success)' }}>{notice}</span>}
    </aside>
  </div>;
}

declare global { interface Window { exitPreview: { calls: boolean[]; request: () => void; disconnectAll: () => void } } }
window.exitPreview = { calls, request: () => request?.(), disconnectAll: () => useSshStore.setState({ sessions: {} }) };
createRoot(document.getElementById('root')!).render(<Preview />);
