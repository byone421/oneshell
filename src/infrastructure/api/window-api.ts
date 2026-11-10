import { getCurrentWindow } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isDesktop } from './ssh-api';
import { emitTo, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';

interface WorkspaceMessage { sessionId: string; replyTo: string; replyEvent: string; snapshot?: string }
// Window transport only; the presentation layer owns the directory snapshot format.
export async function hostSftpWorkspaces(read: (sessionId: string) => string, write: (sessionId: string, snapshot: string) => void) {
  return listen<WorkspaceMessage>('sftp://workspace', async ({ payload }) => {
    try {
      if (payload.snapshot !== undefined) write(payload.sessionId, payload.snapshot);
      await emitTo(payload.replyTo, payload.replyEvent, { snapshot: read(payload.sessionId) });
    } catch (error) {
      await emitTo(payload.replyTo, payload.replyEvent, { error: String(error) });
    }
  });
}
export async function exchangeSftpWorkspace(sessionId: string, snapshot?: string): Promise<string> {
  const replyEvent = `sftp-workspace-${crypto.randomUUID()}`;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('目录页签窗口交接超时，请重试。')), 5000);
      void listen<{ snapshot?: string; error?: string }>(replyEvent, ({ payload }) => {
        if (payload.error) reject(new Error(payload.error)); else resolve(payload.snapshot ?? '{}');
      }).then(async (unlisten) => {
        if (finished) { unlisten(); return; }
        stop = unlisten;
        await emitTo('main', 'sftp://workspace', { sessionId, snapshot, replyTo: getCurrentWindow().label, replyEvent });
      }).catch(reject);
    });
  } finally { finished = true; if (timer) clearTimeout(timer); stop?.(); }
}

const openingSftp = new Map<string, Promise<void>>();
export function openSftpWindow(sessionId: string, serverName?: string): Promise<void> {
  if (!isDesktop()) return Promise.reject(new Error('独立 SFTP 窗口需要桌面版。'));
  const pending = openingSftp.get(sessionId);
  if (pending) return pending;
  const opening = (async () => {
    const label = `sftp-${sessionId}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      // A new window stays hidden until its workspace has been restored.
      if (await existing.isVisible()) await existing.setFocus();
      return;
    }
    const theme = localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light';
    const view = new WebviewWindow(label, {
      url: `index.html?sftpSession=${encodeURIComponent(sessionId)}`,
      title: `SFTP${serverName ? ` · ${serverName}` : ''} — OneShell`,
      width: 1200, height: 780, dragDropEnabled: false,
      visible: false, focus: false, theme,
      backgroundColor: theme === 'dark' ? '#212121' : '#ffffff'
    });
    await new Promise<void>((resolve, reject) => {
      void view.once('tauri://created', () => resolve()).catch(reject);
      void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
    });
  })();
  openingSftp.set(sessionId, opening);
  void opening.finally(() => openingSftp.delete(sessionId)).catch(() => undefined);
  return opening;
}

export const windowApi = {
  show: async () => { await getCurrentWindow().show(); await getCurrentWindow().setFocus(); },
  onCloseBlocked: (listener: () => void) => listen('app://close-blocked', listener),
  onAppCloseRequested: (listener: () => void) => listen('app://close-requested', listener),
  exit: (force = false) => invoke<void>('app_exit', { force }),
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  close: () => getCurrentWindow().close(),
  isMaximized: () => getCurrentWindow().isMaximized(),
  onResize: (listener: () => void) => getCurrentWindow().onResized(listener),
  onCloseRequest: (closeBrowser: () => Promise<boolean>) => getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    if (await closeBrowser()) await getCurrentWindow().destroy();
  })
};
