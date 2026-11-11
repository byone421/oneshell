import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, LoaderCircle, LogOut, X } from 'lucide-react';
import type { Server, SshSession } from '@/domain/entities/server';
import { inspectExit } from '@/application/use-cases/exit';
import { errorMessage, isDesktop, sshGateway } from '@/infrastructure/api/ssh-api';
import { windowApi } from '@/infrastructure/api/window-api';
import { activeSession, statusLabels, useSshStore } from '@/presentation/stores/ssh-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { useUploadStore } from '@/presentation/stores/upload-store';
import { useI18n } from '@/presentation/i18n';

type ExitPhase = 'checking' | 'confirming' | 'closing';
interface ExitDialogProps {
  sessions: SshSession[];
  servers: Server[];
  phase: ExitPhase;
  hasTransfers: boolean;
  error: string | null;
  slow: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onForce: () => void;
}

export function ExitDialog({ sessions, servers, phase, hasTransfers, error, slow, onCancel, onConfirm, onForce }: ExitDialogProps) {
  const { t } = useI18n();
  const dialog = useRef<HTMLElement>(null);
  const busy = phase !== 'confirming';
  useEffect(() => {
    const previous = document.activeElement;
    const containFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target)) {
        (dialog.current?.querySelector<HTMLElement>('[data-exit-cancel]:not(:disabled)') ?? dialog.current)?.focus();
      }
    };
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('focusin', containFocus);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    // Keep keyboard focus inside the modal when action buttons change during shutdown.
    const target = dialog.current?.querySelector<HTMLElement>('[data-exit-cancel]:not(:disabled)') ?? dialog.current;
    target?.focus();
  }, [phase]);

  return <div className="modal-backdrop exit-backdrop" onClick={(event) => event.stopPropagation()}>
    <section ref={dialog} className="dialog exit-dialog" role="alertdialog" aria-modal="true" tabIndex={-1} aria-labelledby="exit-title" aria-describedby="exit-description" aria-busy={busy} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); if (!busy) onCancel(); }
      if (event.key === 'Tab') {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), summary'));
        if (!controls.length) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === dialog.current)) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && (document.activeElement === controls.at(-1) || document.activeElement === dialog.current)) { event.preventDefault(); controls[0]?.focus(); }
      }
    }}>
      <header className="exit-heading">
        <span className="exit-symbol" aria-hidden="true">{busy ? <LoaderCircle size={22} className="exit-spinner" /> : <LogOut size={22} />}</span>
        {!busy && <button className="icon-button" type="button" aria-label={t('取消退出')} onClick={onCancel}><X size={17} /></button>}
      </header>
      <h2 id="exit-title">{t(phase === 'checking' ? '正在检查连接…' : phase === 'closing' ? '正在断开连接并退出…' : sessions.length ? '断开全部连接并退出？' : '退出 OneShell？')}</h2>
      <p id="exit-description" className="exit-description">{t(phase === 'checking' ? '正在确认当前 SSH 会话状态。' : phase === 'closing' ? '正在结束文件传输、关闭终端并释放 SSH 连接。' : sessions.length ? '当前有 SSH 会话，退出将关闭连接并可能中断前台命令。' : error ? '暂时无法完成退出。请重试或返回应用。' : '当前没有活动的 SSH 连接。')}</p>
      {sessions.length > 0 && phase === 'confirming' && <details className="exit-connections" open>
        <summary>{t('当前连接')} <span>{sessions.length}</span><ChevronDown size={14} aria-hidden="true" /></summary>
        <ul>{sessions.map((session) => {
          const server = servers.find((item) => item.id === session.serverId);
          return <li key={session.sessionId}><span className={`status-dot ${session.status}`} aria-hidden="true" /><div><strong>{server?.name ?? t('未命名服务器')}</strong><span>{server ? `${server.username}@${server.host}:${server.port}` : `${t('会话')} ${session.sessionId}`}</span></div><small>{t(statusLabels[session.status])}</small></li>;
        })}</ul>
      </details>}
      {hasTransfers && phase === 'confirming' && <p className="exit-transfer-warning"><AlertTriangle size={16} aria-hidden="true" /><span>{t('还有文件传输或待处理任务。退出会中断传输并取消队列。')}</span></p>}
      {phase === 'confirming' && sessions.length > 0 && <p className="exit-note">{t('tmux、screen 及后台任务可能继续在服务器上运行。')}</p>}
      {error && <p className="connection-error" role="alert">{t(error)}</p>}
      {slow && <p className="exit-transfer-warning" role="status"><AlertTriangle size={16} aria-hidden="true" /><span>{t('清理耗时较长，你可以继续等待。强制退出可能留下未完成的文件。')}</span></p>}
      <footer className="dialog-footer">
        <span className="dialog-spacer" />
        {phase !== 'closing' && <button data-exit-cancel className="secondary-button" type="button" disabled={busy} onClick={onCancel}>{t('取消')}</button>}
        {slow && <button className="danger-button" type="button" onClick={onForce}>{t('强制退出')}</button>}
        <button className="primary-button exit-confirm" type="button" disabled={busy} onClick={onConfirm}>{busy ? <><LoaderCircle size={14} className="exit-spinner" />{t(phase === 'checking' ? '检查中…' : '正在断开…')}</> : t(error ? '重试退出' : sessions.length ? '断开全部并退出' : '退出应用')}</button>
      </footer>
    </section>
  </div>;
}

export function ExitConfirmation() {
  const [phase, setPhase] = useState<ExitPhase | null>(null);
  const [snapshot, setSnapshot] = useState<SshSession[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const requested = useRef(false);
  const sessions = useSshStore((state) => state.sessions);
  const servers = useServerStore((state) => state.servers);
  const transfers = useTransferStore((state) => state.transfers);
  const downloads = useTransferStore((state) => state.downloads);
  const batches = useUploadStore((state) => state.batches);
  const hasTransfers = transfers.some((item) => ['queued', 'running'].includes(item.status)) || downloads.some((item) => item.status !== 'failed') || batches.some((batch) => batch.roots.some((root) => ['scanning', 'preparing', 'pending', 'queued', 'running', 'awaitingConfirmation'].includes(root.status)));

  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const request = async () => {
      if (requested.current) return;
      requested.current = true;
      setError(null); setSlow(false); setSnapshot([]); setPhase('checking');
      try {
        const current = await inspectExit(sshGateway);
        if (disposed) return;
        setSnapshot(current);
        if (current.length) setPhase('confirming');
        else { setPhase('closing'); await windowApi.exit(); }
      } catch (cause) {
        if (!disposed) { setError(errorMessage(cause)); setPhase('confirming'); }
      }
    };
    void windowApi.onAppCloseRequested(() => { void request(); }).then((cleanup) => { if (disposed) cleanup(); else stop = cleanup; }).catch((cause: unknown) => {
      if (!disposed) { setError(errorMessage(cause)); setPhase('confirming'); }
    });
    return () => { disposed = true; stop?.(); };
  }, []);
  useEffect(() => {
    if (phase !== 'closing') return;
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, [phase]);

  if (!phase) return null;
  return <ExitDialog sessions={snapshot.map((item) => sessions[item.sessionId]?.revision > item.revision ? sessions[item.sessionId] : item).filter(activeSession)} servers={servers} phase={phase} hasTransfers={hasTransfers} error={error} slow={slow}
    onCancel={() => { requested.current = false; setPhase(null); }}
    onConfirm={() => {
      setError(null); setSlow(false); setPhase('closing');
      void inspectExit(sshGateway).then(async (current) => {
        // A connection created while the dialog was opening needs its own confirmation.
        if (current.some((item) => !snapshot.some((known) => known.sessionId === item.sessionId))) {
          setSnapshot(current); setPhase('confirming'); return;
        }
        await windowApi.exit();
      }).catch((cause: unknown) => { setError(errorMessage(cause)); setPhase('confirming'); });
    }}
    onForce={() => { void windowApi.exit(true).catch((cause: unknown) => setError(errorMessage(cause))); }} />;
}
