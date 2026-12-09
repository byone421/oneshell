import { getCurrentWindow } from '@tauri-apps/api/window';
import { getAllWebviewWindows, WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isDesktop } from './ssh-api';
import { emitTo, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';

interface WorkspaceMessage { sessionId: string; replyTo: string; replyEvent: string; snapshot?: string }
// Window transport only; the presentation layer owns the directory snapshot format.
const quickCommandsDisabledWindowsKey = 'oneshell-quick-commands-disabled-windows';

async function lockOtherWindows() {
  const windows = await getAllWebviewWindows();
  if (localStorage.getItem(quickCommandsDisabledWindowsKey) === null) {
    const disabled = await Promise.all(windows.map(async (view) => await view.isEnabled() ? null : view.label));
    localStorage.setItem(quickCommandsDisabledWindowsKey, JSON.stringify(disabled.filter((label): label is string => label !== null)));
  }
  await Promise.all(windows.filter((view) => view.label !== 'quick-commands').map((view) => view.setEnabled(false)));
  const quickCommands = windows.find((view) => view.label === 'quick-commands');
  if (quickCommands) await quickCommands.setEnabled(true);
}

async function restoreOtherWindows() {
  const savedState = localStorage.getItem(quickCommandsDisabledWindowsKey);
  if (savedState === null) return;
  let disabled: string[] = [];
  try {
    const saved: unknown = JSON.parse(savedState);
    if (Array.isArray(saved)) disabled = saved.filter((label): label is string => typeof label === 'string');
  } catch { /* Use the default enabled state when saved state is invalid. */ }
  const windows = await getAllWebviewWindows();
  await Promise.allSettled(windows.map(async (view) => {
    await view.setEnabled(!disabled.includes(view.label));
    if (view.label === 'quick-commands' || view.label === 'quick-command-add') await view.setAlwaysOnTop(false);
  }));
  localStorage.removeItem(quickCommandsDisabledWindowsKey);
}

function getWindowAppearance() {
  const preference = localStorage.getItem('oneshell-theme') ?? 'light';
  const backgroundColors: Record<string, string> = {
    light: '#ffffff', dark: '#212121', midnight: '#111827', forest: '#14231d',
    violet: '#f8f6fa', amber: '#faf7f0', sage: '#f5f7f1', rose: '#faf5f6', clay: '#f8f5f0'
  };
  const dark = preference === 'dark' || preference === 'midnight' || preference === 'forest';
  return {
    theme: dark ? 'dark' as const : 'light' as const,
    backgroundColor: backgroundColors[preference] ?? '#ffffff'
  };
}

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
    const appearance = getWindowAppearance();
    const view = new WebviewWindow(label, {
      url: `index.html?sftpSession=${encodeURIComponent(sessionId)}`,
      title: `SFTP${serverName ? ` · ${serverName}` : ''} — OneShell`,
      width: 1200, height: 780, dragDropEnabled: false,
      visible: false, focus: false, ...appearance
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
    const appearance = getWindowAppearance();
    const view = new WebviewWindow(label, {
      url: `index.html?servicesSession=${encodeURIComponent(sessionId)}`,
      title: `${serverName ? `${serverName} · ` : ''}${serviceTitle} — OneShell`,
      width: 1040, height: 720, minWidth: 760, minHeight: 520, dragDropEnabled: false,
      visible: false, focus: false, ...appearance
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
    const appearance = getWindowAppearance();
    const view = new WebviewWindow(label, {
      url: `index.html?monitorSession=${encodeURIComponent(sessionId)}`,
      title: `${serverName ? `${serverName} · ` : ''}${monitorTitle} — OneShell`,
      width: 1040, height: 760, minWidth: 720, minHeight: 520, dragDropEnabled: false,
      visible: false, focus: false, ...appearance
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
  try {
    const existing = await WebviewWindow.getByLabel('quick-commands');
    if (existing) {
      await existing.setEnabled(true);
      await existing.setAlwaysOnTop(false);
      await existing.show();
      await existing.setFocus();
      await lockOtherWindows();
      return;
    }
    const appearance = getWindowAppearance();
    const view = new WebviewWindow('quick-commands', {
      url: 'index.html?quickCommands=1', title: '快捷指令 — OneShell', width: 900, height: 700,
      minWidth: 680, minHeight: 480, dragDropEnabled: false, visible: true, focus: true, parent: 'main', alwaysOnTop: false, ...appearance
    });
    await new Promise<void>((resolve, reject) => {
      void view.once('tauri://created', () => resolve()).catch(reject);
      void view.once('tauri://error', (event) => reject(new Error(String(event.payload)))).catch(reject);
    });
    await lockOtherWindows();
  } catch (error) {
    await restoreOtherWindows();
    throw error;
  }
}

export async function closeQuickCommandsWindow(): Promise<void> {
  await restoreOtherWindows();
  await getCurrentWindow().destroy();
}

export async function recoverQuickCommandsModal(): Promise<void> {
  if (!isDesktop()) return;
  if (await WebviewWindow.getByLabel('quick-commands')) return;
  await restoreOtherWindows();
}

export function onQuickCommandsWindowClose(): Promise<() => void> {
  if (!isDesktop()) return Promise.resolve(() => {});
  return getCurrentWindow().onCloseRequested(async () => {
    await restoreOtherWindows();
  });
}

let openingQuickCommandEditor: Promise<void> | undefined;
export function openQuickCommandEditorWindow(commandId?: string): Promise<void> {
  if (!isDesktop()) return Promise.reject(new Error('快捷指令窗口需要桌面版。'));
  localStorage.setItem('oneshell-quick-command-editor-request', JSON.stringify({ id: commandId ?? '', requestId: crypto.randomUUID() }));
  if (openingQuickCommandEditor) return openingQuickCommandEditor;
  openingQuickCommandEditor = (async () => {
    const existing = await WebviewWindow.getByLabel('quick-command-add');
    if (existing) { await existing.setEnabled(true); await existing.setAlwaysOnTop(false); await existing.show(); await existing.setFocus(); return; }
    const appearance = getWindowAppearance();
    const view = new WebviewWindow('quick-command-add', {
      url: 'index.html?quickCommandAdd=1', title: '新增快捷指令 — OneShell', width: 720, height: 600,
      minWidth: 600, minHeight: 480, dragDropEnabled: false, visible: true, focus: true, parent: 'quick-commands', alwaysOnTop: false, ...appearance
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
  closeQuickCommands: closeQuickCommandsWindow,
  recoverQuickCommandsModal,
  onQuickCommandsClose: onQuickCommandsWindowClose,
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
