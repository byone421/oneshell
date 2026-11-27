import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './app/App';
import { SftpWindow } from './presentation/components/SftpWindow';
import { ServiceWindow } from './presentation/components/ServiceWindow';
import { MonitorWindow } from './presentation/components/MonitorWindow';
import { I18nProvider } from './presentation/i18n';
import './presentation/styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>{new URLSearchParams(window.location.search).get('sftpSession') ? <SftpWindow sessionId={new URLSearchParams(window.location.search).get('sftpSession')!} /> : new URLSearchParams(window.location.search).get('servicesSession') ? <ServiceWindow sessionId={new URLSearchParams(window.location.search).get('servicesSession')!} /> : new URLSearchParams(window.location.search).get('monitorSession') ? <MonitorWindow sessionId={new URLSearchParams(window.location.search).get('monitorSession')!} /> : <App />}</I18nProvider>
    </BrowserRouter>
  </StrictMode>
);
