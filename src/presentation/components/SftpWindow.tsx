import { useEffect, useRef, useState } from 'react';
import { useServerStore } from '@/presentation/stores/server-store';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { useLocalStore, useUploadStore } from '@/presentation/stores/upload-store';
import { useRemoteDirectoryStore } from '@/presentation/stores/remote-directory-store';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { emit } from '@tauri-apps/api/event';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useSftpSettings, type SftpPosition } from '@/presentation/stores/sftp-settings-store';
import { exchangeSftpWorkspace, windowApi } from '@/infrastructure/api/window-api';
import { restoreSftpWorkspace } from '@/presentation/stores/sftp-directory-workspace';
import { SftpPanel, type SftpPanelHandle } from './SftpPanel';
import { useI18n } from '@/presentation/i18n';
import { useTheme } from '@/presentation/use-theme';

export function SftpWindow({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const servers = useServerStore((s) => s.servers);
  const session = useSshStore((s) => s.sessions[sessionId]);
  const [queueHeight, setQueueHeight] = useState(35);
  const panel = useRef<SftpPanelHandle>(null);
  const [ready, setReady] = useState(false);
  const shown = useRef(false);
  const [locked, setLocked] = useState(false);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [theme] = useTheme();
  const { position, setPosition, paneView, cyclePaneView } = useSftpSettings();
  const move = async (next: SftpPosition) => {
    if (next === 'window' || locked || moving || !ready) return;
    if (useTransferStore.getState().downloads.length) { setError(t('请先处理待确认或失败的下载，再移动窗口。')); return; }
    setMoving(true); setError(null);
    try {
      if (!await panel.current?.prepareClose()) return;
      await emit('sftp://dock', { sessionId, position: next });
      setPosition(next);
      await getCurrentWindow().destroy();
    } catch (error) { panel.current?.resume(); setError(errorMessage(error)); }
    finally { setMoving(false); }
  };
  useEffect(() => {
    if ((!ready && !error) || shown.current || !isDesktop()) return;
    shown.current = true;
    // Effects run after the restored workspace (or its startup error) is rendered.
    void windowApi.show().catch((error: unknown) => setError(errorMessage(error)));
  }, [ready, error]);
  useEffect(() => {
    if (!isDesktop()) { setError(t('独立 SFTP 窗口需要桌面版。')); return; }
    let disposed = false;
    const stops: (() => void)[] = [];
    const initialize = async () => {
      const snapshot = await exchangeSftpWorkspace(sessionId);
      if (disposed) return;
      restoreSftpWorkspace(sessionId, snapshot);
      await useServerStore.getState().load();
      // Load connection state first so stale queue snapshots cannot revive a closed session.
      for (const store of [useSshStore, useTransferStore, useUploadStore]) {
        if (disposed) return;
        const stop = await store.getState().initialize();
        if (disposed) stop(); else stops.push(stop);
      }
      if (disposed) return;
      const session = useSshStore.getState().sessions[sessionId];
      const server = useServerStore.getState().servers.find((server) => server.id === session?.serverId);
      await useLocalStore.getState().open(sessionId, server?.sftpLocalPath ?? undefined);
      if (disposed) return;
      useRemoteDirectoryStore.getState().openContext(sessionId, server?.sftpRemotePath ?? undefined);
      setReady(true);
    };
    void initialize().catch((error: unknown) => { if (!disposed) setError(errorMessage(error)); });
    return () => { disposed = true; stops.forEach((stop) => stop()); };
  }, []);
  const server = servers.find((server) => server.id === session?.serverId);
  return <div className="app-shell sftp-window" data-theme={theme} onContextMenuCapture={(event) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('input, textarea, select, [contenteditable="true"]')) event.preventDefault();
  }}>
    <div className="panel-heading"><span className="panel-title">{t('文件')} · {server?.name ?? 'SFTP'}</span><div className="sftp-dock-controls">
      <button className="tool-toggle sftp-local-toggle" disabled={!ready || locked || moving} onClick={cyclePaneView}>
        {paneView === 'both' ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
        {t(paneView === 'both' ? '仅远程' : paneView === 'remote' ? '仅本地' : '全部')}
      </button>
      <div className="sftp-position" role="group" aria-label={t('文件面板位置')}>
        <button aria-pressed={position === 'right'} disabled={!ready || locked || moving} onClick={() => void move('right')}>{t('右侧')}</button>
        <button aria-pressed={position === 'bottom'} disabled={!ready || locked || moving} onClick={() => void move('bottom')}>{t('下方')}</button>
        <button aria-pressed={position === 'window'} disabled={!ready || locked || moving} onClick={() => void move('window')}>{t('新窗口')}</button>
      </div>
    </div></div>
    {error && <p className="sftp-error" role="alert">{t(error)}</p>}
    {ready && <SftpPanel closeRef={panel} onInteractionLockChange={setLocked} standalone sessionId={sessionId} servers={servers} queueHeight={queueHeight} onQueueHeight={setQueueHeight} />}
  </div>;
}
