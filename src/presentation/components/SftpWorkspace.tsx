import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import { SftpPanel } from './SftpPanel';
import { useSftpSettings } from '@/presentation/stores/sftp-settings-store';
import { openSftpWindow } from '@/infrastructure/api/window-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { useI18n } from '@/presentation/i18n';

export function SftpWorkspace({ children, open, sessionId, serverName, servers, onClose }: {
  children: ReactNode; open: boolean; sessionId: string | null; serverName?: string; servers: Server[]; onClose: () => void;
}) {
  const { t } = useI18n();
  const workspace = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [height, setHeight] = useState(40);
  const [queueHeight, setQueueHeight] = useState(35);
  const { position: preferredPosition, setPosition, paneView, cyclePaneView } = useSftpSettings();
  const position = preferredPosition === 'bottom' ? 'bottom' : 'right';
  const [windowError, setWindowError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [opening, setOpening] = useState(false);
  const downloads = useTransferStore((state) => state.downloads);
  const detach = async () => {
    if (!sessionId || opening || locked) return;
    if (downloads.length) { setWindowError('有待处理的下载冲突或失败任务，请先完成处理再打开新窗口。'); return; }
    setOpening(true); setWindowError(null);
    try { await openSftpWindow(sessionId, serverName); setPosition('window'); onClose(); }
    catch (error) { setWindowError(errorMessage(error)); }
    finally { setOpening(false); }
  };

  const resize = (x: number, y: number) => {
    const box = workspace.current?.getBoundingClientRect();
    if (!box) return;
    // Keep a small edge available so a collapsed panel can be dragged open again.
    if (position === 'right') setWidth(Math.max(Math.min(8, box.width * 0.8), Math.min(box.right - x, box.width * 0.8)));
    else if (box.height) setHeight(Math.max(Math.min(8 / box.height * 100, 75), Math.min(75, (box.bottom - y) / box.height * 100)));
  };
  return <div ref={workspace} className="workspace-split" data-sftp-position={open ? position : undefined}
    style={{ '--sftp-width': width === null ? '480px' : `${width}px`, '--sftp-max-width': width === null ? '50%' : '80%', '--sftp-height': `${height}%` } as CSSProperties}>
    <div className="workspace-content">{children}</div>
    {open && <aside className="sftp-dock" aria-label={t('SFTP 文件管理')}>
      <div className="sftp-resizer" role="separator" tabIndex={0} aria-label={t('调整文件面板大小')}
        aria-orientation={position === 'right' ? 'vertical' : 'horizontal'}
        aria-valuemin={0} aria-valuemax={position === 'right' ? 80 : 75}
        aria-valuenow={position === 'right' ? Math.round((width ?? Math.min(480, (workspace.current?.clientWidth ?? 960) * 0.5)) / (workspace.current?.clientWidth || 960) * 100) : Math.round(height)}
        onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX, e.clientY); }}
        onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
        onKeyDown={(e) => {
          if (e.key === 'Home') { e.preventDefault(); setWidth(null); setHeight(40); return; }
          const box = workspace.current?.getBoundingClientRect();
          if (!box) return;
          if (position === 'right' && ['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); resize(box.right - (width ?? Math.min(480, box.width * 0.5)) + (e.key === 'ArrowLeft' ? -20 : 20), 0); }
          if (position === 'bottom' && ['ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); resize(0, box.bottom - box.height * height / 100 + (e.key === 'ArrowUp' ? -20 : 20)); }
        }} />
      <div className="panel-heading"><span className="panel-title" title={serverName}><span>{t('文件')}{serverName ? ` · ${serverName}` : ''}</span></span><div className="sftp-dock-controls">
        <button className="tool-toggle sftp-local-toggle" disabled={locked || opening} onClick={cyclePaneView}>
          {paneView === 'both' ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
          {t(paneView === 'both' ? '仅远程' : paneView === 'remote' ? '仅本地' : '全部')}
        </button>
        <div className="sftp-position" role="group" aria-label={t('文件面板位置')}>
          <button aria-pressed={position === 'right'} onClick={() => setPosition('right')}>{t('右侧')}</button>
          <button aria-pressed={position === 'bottom'} onClick={() => setPosition('bottom')}>{t('下方')}</button>
          <button aria-pressed={false} disabled={!sessionId || opening || locked || downloads.length > 0} title={downloads.length ? t('请先处理待确认或失败的下载') : t('在新窗口打开 SFTP')} onClick={() => void detach()}>{t('新窗口')}</button>
        </div>
        <button className="icon-button" title={t('关闭文件面板')} aria-label={t('关闭文件面板')} disabled={locked} onClick={onClose}><X size={15} /></button>
      </div></div>
      {windowError && <p className="sftp-error" role="alert">{windowError}</p>}
      <SftpPanel onInteractionLockChange={setLocked} key={sessionId ?? 'no-terminal'} sessionId={sessionId} servers={servers} queueHeight={queueHeight} onQueueHeight={setQueueHeight} />
    </aside>}
  </div>;
}
