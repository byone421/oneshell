import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './app/App';
import { SftpWindow } from './presentation/components/SftpWindow';
import { I18nProvider } from './presentation/i18n';
import './presentation/styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>{new URLSearchParams(window.location.search).get('sftpSession') ? <SftpWindow sessionId={new URLSearchParams(window.location.search).get('sftpSession')!} /> : <App />}</I18nProvider>
    </BrowserRouter>
  </StrictMode>
);
