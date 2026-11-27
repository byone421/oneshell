import { useEffect, useRef, useState } from 'react';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { windowApi } from '@/infrastructure/api/window-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { ServicePanel } from './ServicePanel';
import { useI18n } from '@/presentation/i18n';

export function ServiceWindow({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const session = useSshStore((state) => state.sessions[sessionId]);
  const server = useServerStore((state) => state.servers.find((item) => item.id === session?.serverId));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState(() => localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light');
  const shown = useRef(false);
  const showing = useRef(false);

  useEffect(() => {
    if (!isDesktop()) { setError(t('独立服务窗口需要桌面版。')); return; }
    let disposed = false;
    let stopSsh: (() => void) | undefined;
    void useSshStore.getState().initialize().then((cleanup) => {
      if (disposed) { cleanup(); return; }
      stopSsh = cleanup;
      return useServerStore.getState().load().then(() => {
        if (disposed) return;
        setReady(true);
      });
    }).catch((reason: unknown) => { if (!disposed) setError(errorMessage(reason)); });
    return () => { disposed = true; stopSsh?.(); };
  }, [t]);

  useEffect(() => {
    if ((!ready && !error) || shown.current || showing.current || !isDesktop()) return;
    showing.current = true;
    void windowApi.show().then(() => { shown.current = true; }).catch((reason: unknown) => {
      setError(errorMessage(reason));
    }).finally(() => { showing.current = false; });
  }, [ready, error]);

  useEffect(() => {
    const syncTheme = (event: StorageEvent) => { if (event.key === 'oneshell-theme') setTheme(event.newValue === 'dark' ? 'dark' : 'light'); };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  return <main className="service-window-shell" data-theme={theme}>
    {error ? <section className="service-window-state" role="alert"><strong>{t('无法打开服务管理')}</strong><p>{t(error)}</p><button className="secondary-button" onClick={() => void windowApi.close()}>{t('关闭窗口')}</button></section>
      : !ready ? <section className="service-window-state" role="status"><span className="service-window-spinner" /><strong>{t('正在连接服务器会话…')}</strong></section>
        : session?.status !== 'connected' ? <section className="service-window-state" role="alert"><strong>{t('SSH 会话已断开')}</strong><p>{t('请回到主窗口重新连接后，再打开服务管理。')}</p><button className="secondary-button" onClick={() => void windowApi.close()}>{t('关闭窗口')}</button></section>
          : <ServicePanel sessionId={sessionId} serverName={server?.name} onClose={() => void windowApi.close()} />}
  </main>;
}
