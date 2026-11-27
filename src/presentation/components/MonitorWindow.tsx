import { useEffect, useRef, useState } from 'react';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { windowApi } from '@/infrastructure/api/window-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { useI18n } from '@/presentation/i18n';
import { MonitorPanel } from './MonitorPanel';

export function MonitorWindow({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const session = useSshStore((state) => state.sessions[sessionId]);
  const server = useServerStore((state) => state.servers.find((item) => item.id === session?.serverId));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState(() => localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light');
  const shown = useRef(false);

  useEffect(() => {
    if (!isDesktop()) { setError(t('独立监控窗口需要桌面版。')); return; }
    let disposed = false;
    let stopSsh: (() => void) | undefined;
    void useSshStore.getState().initialize().then((cleanup) => {
      if (disposed) { cleanup(); return; }
      stopSsh = cleanup;
      return useServerStore.getState().load().then(() => {
        if (!disposed) setReady(true);
      });
    }).catch((reason: unknown) => { if (!disposed) setError(errorMessage(reason)); });
    return () => { disposed = true; stopSsh?.(); };
  }, [t]);

  useEffect(() => {
    if ((!ready && !error) || shown.current || !isDesktop()) return;
    shown.current = true;
    void windowApi.show().catch((reason: unknown) => setError(errorMessage(reason)));
  }, [ready, error]);

  useEffect(() => {
    const syncTheme = (event: StorageEvent) => { if (event.key === 'oneshell-theme') setTheme(event.newValue === 'dark' ? 'dark' : 'light'); };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  return <main className="monitor-window-shell" data-theme={theme}>
    {error ? <section className="service-window-state" role="alert"><strong>{t('无法打开服务器监控')}</strong><p>{t(error)}</p><button className="secondary-button" onClick={() => void windowApi.close()}>{t('关闭窗口')}</button></section>
      : !ready ? <section className="service-window-state" role="status"><span className="service-window-spinner" /><strong>{t('正在连接服务器会话…')}</strong></section>
        : session?.status !== 'connected' ? <section className="service-window-state" role="alert"><strong>{t('SSH 会话已断开')}</strong><p>{t('请回到主窗口重新连接后，再打开服务器监控。')}</p><button className="secondary-button" onClick={() => void windowApi.close()}>{t('关闭窗口')}</button></section>
          : <MonitorPanel sessionId={sessionId} serverName={server?.name} onClose={() => void windowApi.close()} />}
  </main>;
}
