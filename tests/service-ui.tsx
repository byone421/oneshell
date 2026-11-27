// Development-only fixture with labeled sample service data. It never calls a server.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ServiceAction, ServiceUnit } from '../src/domain/entities/service';
import { serviceGateway } from '../src/infrastructure/api/service-api';
import { ServicePanel } from '../src/presentation/components/ServicePanel';
import { I18nProvider, useI18n } from '../src/presentation/i18n';
import '../src/presentation/styles/index.css';

let services: ServiceUnit[] = [
  { name: 'nginx.service', load: 'loaded', active: 'active', sub: 'running', description: 'A high performance web server and reverse proxy' },
  { name: 'postgresql.service', load: 'loaded', active: 'active', sub: 'running', description: 'PostgreSQL database server' },
  { name: 'redis-server.service', load: 'loaded', active: 'inactive', sub: 'dead', description: 'Advanced key-value store' },
  { name: 'worker@queue.service', load: 'loaded', active: 'failed', sub: 'failed', description: 'Background task worker instance' },
  { name: 'backup.service', load: 'unloaded', active: 'unloaded', sub: '', description: '' }
];
Object.assign(serviceGateway, {
  async list() { return services.map((service) => ({ ...service })); },
  async act(_sessionId: string, action: ServiceAction, serviceName: string) {
    services = services.map((service) => service.name === serviceName
      ? { ...service, load: 'loaded', active: action === 'stop' ? 'inactive' : 'active', sub: action === 'stop' ? 'dead' : 'running' }
      : service);
  }
});

function Fixture() {
  const { language, setLanguage, t } = useI18n();
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [standalone, setStandalone] = useState(false);
  return <div className="app-shell" data-theme={theme}>
    <header className="topbar"><strong>OneShell</strong><small className="service-fixture-note">{t('测试夹具 · 以下服务状态为模拟数据')}</small><span className="topbar-spacer" /><button className="secondary-button" onClick={() => setLanguage(language === 'zh-CN' ? 'en-US' : 'zh-CN')}>{language === 'zh-CN' ? 'English' : '中文'}</button><button className="secondary-button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? '暗色' : '浅色'}</button><button className="secondary-button" onClick={() => setStandalone(!standalone)}>{standalone ? '返回右侧面板' : '预览独立窗口'}</button></header>
    {standalone
      ? <div className="service-window-shell" data-theme={theme}><ServicePanel sessionId="fixture-session" serverName="API 网关 · 生产环境" onClose={() => setStandalone(false)} /></div>
      : <div className="monitor-layout"><section className="service-fixture-terminal"><h1>SSH 终端</h1><p>服务默认停靠在右侧，可使用面板按钮弹出独立窗口。</p></section><ServicePanel sessionId="fixture-session" serverName="API 网关 · 生产环境" onClose={() => {}} onDetach={async () => setStandalone(true)} /></div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<I18nProvider><Fixture /></I18nProvider>);
