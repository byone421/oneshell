import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import { SftpPanel } from './SftpPanel';

type Position = 'right' | 'bottom';
export function SftpWorkspace({ children, open, sessionId, serverName, servers, onClose }: {
  children: ReactNode; open: boolean; sessionId: string | null; serverName?: string; servers: Server[]; onClose: () => void;
}) {
  const workspace = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [height, setHeight] = useState(40);
  const [queueHeight, setQueueHeight] = useState(35);
  const [position, setPosition] = useState<Position>(() => {
    try { return localStorage.getItem('oneshell-sftp-position') === 'bottom' ? 'bottom' : 'right'; }
    catch { return 'right'; }
  });
  useEffect(() => {
    try { localStorage.setItem('oneshell-sftp-position', position); }
    catch { /* Layout remains usable when browser storage is unavailable. */ }
  }, [position]);

  const resize = (x: number, y: number) => {
    const box = workspace.current?.getBoundingClientRect();
    if (!box) return;
    if (position === 'right') setWidth(Math.max(Math.min(160, box.width * 0.5), Math.min(box.right - x, box.width * 0.8)));
    else setHeight(Math.max(20, Math.min(75, (box.bottom - y) / box.height * 100)));
  };
  return <div ref={workspace} className="workspace-split" data-sftp-position={open ? position : undefined}
    style={{ '--sftp-width': width === null ? '480px' : `${width}px`, '--sftp-max-width': width === null ? '50%' : '80%', '--sftp-height': `${height}%` } as CSSProperties}>
    <div className="workspace-content">{children}</div>
    {open && <aside className="sftp-dock" aria-label="SFTP 文件管理">
      <div className="sftp-resizer" role="separator" tabIndex={0} aria-label="调整文件面板大小"
        aria-orientation={position === 'right' ? 'vertical' : 'horizontal'}
        aria-valuemin={position === 'right' ? 0 : 20} aria-valuemax={position === 'right' ? 80 : 75}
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
      <div className="panel-heading"><span className="panel-title" title={serverName}><span>文件{serverName ? ` · ${serverName}` : ''}</span></span><div className="sftp-dock-controls">
        <div className="sftp-position" role="group" aria-label="文件面板位置">
          <button aria-pressed={position === 'right'} onClick={() => setPosition('right')}>右侧</button>
          <button aria-pressed={position === 'bottom'} onClick={() => setPosition('bottom')}>下方</button>
        </div>
        <button className="icon-button" title="关闭文件面板" aria-label="关闭文件面板" onClick={onClose}><X size={15} /></button>
      </div></div>
      <SftpPanel key={sessionId ?? 'no-terminal'} sessionId={sessionId} servers={servers} queueHeight={queueHeight} onQueueHeight={setQueueHeight} />
    </aside>}
  </div>;
}
