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

const openingServices = new Map<string, Promise<void>>();
export function openServicesWindow(sessionId: string, serverName?: string, serviceTitle = '服务管理'): Promise<void> {
  if (!isDesktop()) return Promise.reject(new Error('独立服务窗口需要桌面版。'));
  const pending = openingServices.get(sessionId);
  if (pending) return pending;
  const opening = (async () => {
    const label = `services-${sessionId}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      if (await existing.isVisible()) await existing.setFocus();
      return;
    }
    const theme = localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light';
    const view = new WebviewWindow(label, {
      url: `index.html?servicesSession=${encodeURIComponent(sessionId)}`,
      title: `${serverName ? `${serverName} · ` : ''}${serviceTitle} — OneShell`,
      width: 1040, height: 720, minWidth: 760, minHeight: 520, dragDropEnabled: false,
      visible: false, focus: false, theme,
      backgroundColor: theme === 'dark' ? '#212121' : '#ffffff'
    });
    await new Promise<void>((resolve, reject) => {
      void view.once('tauri://created', () => resolve()).catch(reject);
      void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
    });
  })();
  openingServices.set(sessionId, opening);
  void opening.finally(() => openingServices.delete(sessionId)).catch(() => undefined);
  return opening;
}

const openingMonitors = new Map<string, Promise<void>>();
export function openMonitorWindow(sessionId: string, serverName?: string, monitorTitle = '服务器监控'): Promise<void> {
  if (!isDesktop()) return Promise.reject(new Error('独立监控窗口需要桌面版。'));
  const pending = openingMonitors.get(sessionId);
  if (pending) return pending;
  const opening = (async () => {
    const label = `monitor-${sessionId}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      if (await existing.isVisible()) await existing.setFocus();
      return;
    }
    const theme = localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light';
    const view = new WebviewWindow(label, {
      url: `index.html?monitorSession=${encodeURIComponent(sessionId)}`,
      title: `${serverName ? `${serverName} · ` : ''}${monitorTitle} — OneShell`,
      width: 1040, height: 760, minWidth: 720, minHeight: 520, dragDropEnabled: false,
      visible: false, focus: false, theme,
      backgroundColor: theme === 'dark' ? '#212121' : '#ffffff'
    });
    await new Promise<void>((resolve, reject) => {
      void view.once('tauri://created', () => resolve()).catch(reject);
      void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
    });
  })();
  openingMonitors.set(sessionId, opening);
  void opening.finally(() => openingMonitors.delete(sessionId)).catch(() => undefined);
  return opening;
}

export async function openQuickCommandsWindow(mode: 'manage' | 'use', serverId?: string): Promise<void> {
  if (!isDesktop()) throw new Error('快捷指令窗口需要桌面版。');
  localStorage.setItem('oneshell-quick-command-mode', mode);
  localStorage.setItem('oneshell-quick-command-server', serverId ?? '');
  const existing = await WebviewWindow.getByLabel('quick-commands');
  if (existing) { await existing.setAlwaysOnTop(false); await existing.show(); await existing.setFocus(); return; }
  const theme = localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light';
  const view = new WebviewWindow('quick-commands', {
    url: 'index.html?quickCommands=1', title: '快捷指令 — OneShell', width: 900, height: 700,
    minWidth: 680, minHeight: 480, dragDropEnabled: false, visible: true, focus: true, alwaysOnTop: false, theme,
    backgroundColor: theme === 'dark' ? '#212121' : '#ffffff'
  });
  await new Promise<void>((resolve, reject) => {
    void view.once('tauri://created', () => resolve()).catch(reject);
    void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
  });
}

let openingQuickCommandEditor: Promise<void> | undefined;
export function openQuickCommandEditorWindow(commandId?: string): Promise<void> {
  if (!isDesktop()) return Promise.reject(new Error('快捷指令窗口需要桌面版。'));
  localStorage.setItem('oneshell-quick-command-editor-request', JSON.stringify({ id: commandId ?? '', requestId: crypto.randomUUID() }));
  if (openingQuickCommandEditor) return openingQuickCommandEditor;
  openingQuickCommandEditor = (async () => {
    const existing = await WebviewWindow.getByLabel('quick-command-add');
    if (existing) { await existing.show(); await existing.setFocus(); return; }
    const theme = localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light';
    const view = new WebviewWindow('quick-command-add', {
      url: 'index.html?quickCommandAdd=1', title: '新增快捷指令 — OneShell', width: 720, height: 600,
      minWidth: 600, minHeight: 480, dragDropEnabled: false, visible: true, focus: true, theme,
      backgroundColor: theme === 'dark' ? '#212121' : '#ffffff'
    });
    await new Promise<void>((resolve, reject) => {
      void view.once('tauri://created', () => resolve()).catch(reject);
      void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
    });
  })();
  void openingQuickCommandEditor.finally(() => { openingQuickCommandEditor = undefined; }).catch(() => undefined);
  return openingQuickCommandEditor;
}

export const windowApi = {
  openQuickCommands: openQuickCommandsWindow,
  openQuickCommandEditor: openQuickCommandEditorWindow,
  show: async () => { await getCurrentWindow().show(); await getCurrentWindow().setFocus(); },
  onCloseBlocked: (listener: () => void) => listen('app://close-blocked', listener),
  onAppCloseRequested: (listener: () => void) => listen('app://close-requested', listener),
  exit: (force = false) => invoke<void>('app_exit', { force }),
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  close: () => getCurrentWindow().close(),
  destroy: () => getCurrentWindow().destroy(),
  isMaximized: () => getCurrentWindow().isMaximized(),
  onResize: (listener: () => void) => getCurrentWindow().onResized(listener),
  onCloseRequest: (closeBrowser: () => Promise<boolean>) => getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    if (await closeBrowser()) await getCurrentWindow().destroy();
  })
};
