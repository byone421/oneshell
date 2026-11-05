import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { windowApi } from '@/infrastructure/api/window-api';
import { isDesktop } from '@/infrastructure/api/ssh-api';

export function WindowControls({ onError }: { onError: (error: unknown) => void }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const update = () => {
      void windowApi.isMaximized().then((value) => { if (!disposed) setMaximized(value); }).catch(onError);
    };
    update();
    void windowApi.onResize(update).then((unlisten) => {
      if (disposed) unlisten(); else stop = unlisten;
    }).catch(onError);
    return () => { disposed = true; stop?.(); };
  }, [onError]);
  if (!isDesktop()) return null;
  return <div className="window-controls" role="group" aria-label="窗口控制">
    <button title="最小化" aria-label="最小化" onClick={() => void windowApi.minimize().catch(onError)}><Minus size={14} /></button>
    <button title={maximized ? '还原窗口' : '最大化'} aria-label={maximized ? '还原窗口' : '最大化'} onClick={() => void windowApi.toggleMaximize().catch(onError)}>{maximized ? <Copy size={12} /> : <Square size={12} />}</button>
    <button className="window-close" title="关闭窗口" aria-label="关闭窗口" onClick={() => void windowApi.close().catch(onError)}><X size={16} /></button>
  </div>;
}
