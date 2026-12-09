import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function transport() {
  const { outputFiles } = await build({
    entryPoints: ['src/infrastructure/api/window-api.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
    plugins: [{ name: 'window-test-transport', setup(build) {
      build.onResolve({ filter: /^@tauri-apps\/api\// }, ({ path }) => ({ path, namespace: 'window-test' }));
      build.onResolve({ filter: /^\.\/ssh-api$/ }, () => ({ path: 'desktop', namespace: 'window-test' }));
      build.onLoad({ filter: /.*/, namespace: 'window-test' }, ({ path }) => ({ contents:
        path === 'desktop' ? 'export const isDesktop = () => true;' : path.endsWith('/core') ? 'export const invoke = async () => {};' : path.endsWith('/event') ? `
          const handlers = new Map();
          export async function listen(event, handler) {
            handlers.set(event, handler);
            return () => handlers.delete(event);
          }
          export async function emitTo(target, event, payload) {
            await handlers.get(event)?.({ payload });
          }
        ` : path.endsWith('/webviewWindow') ? `
          const windows = new Map();
          const main = { label: 'main', enabled: true, async isEnabled() { return this.enabled; }, async setEnabled(enabled) { this.enabled = enabled; } };
          windows.set('main', main);
          globalThis.windowTestWindows = windows;
          export class WebviewWindow {
            constructor(label, options) {
              this.label = label; this.options = options; this.visible = options.visible;
              this.enabled = true; this.alwaysOnTop = options.alwaysOnTop ?? false;
              this.calls = []; windows.set(label, this); globalThis.createdSftpWindow = this;
            }
            static async getByLabel(label) { return windows.get(label) ?? null; }
            async once(event, listener) { if (event === 'tauri://created') queueMicrotask(listener); }
            async isVisible() { return this.visible; }
            async isEnabled() { return this.enabled; }
            async setEnabled(enabled) { this.enabled = enabled; }
            async setAlwaysOnTop(alwaysOnTop) { this.alwaysOnTop = alwaysOnTop; }
            async show() { this.visible = true; this.calls.push('show'); }
            async setFocus() { this.calls.push('focus'); }
          }
          export async function getAllWebviewWindows() { return [...windows.values()]; }
        ` : `
          export const getCurrentWindow = () => ({ label: 'sftp-test', onCloseRequested: (listener) => {
            globalThis.windowCloseTest = async () => {
              let prevented = false;
              await listener({ preventDefault: () => { prevented = true; } });
              return prevented;
            };
            return () => { delete globalThis.windowCloseTest; };
          }, destroy: async () => { globalThis.windowDestroyed = true; },
          show: () => globalThis.createdSftpWindow.show(),
          setFocus: () => globalThis.createdSftpWindow.setFocus() });
        ` }));
    } }]
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

test('window exchange reads the main snapshot and acknowledges writes before returning', async () => {
  const api = await transport();
  const memory = new Map([['ssh-a', '{"local":"a","remote":"b"}']]);
  const stop = await api.hostSftpWorkspaces((session) => memory.get(session) ?? '{}', (session, snapshot) => memory.set(session, snapshot));
  assert.equal(await api.exchangeSftpWorkspace('ssh-a'), '{"local":"a","remote":"b"}');
  const next = '{"local":"new","remote":"changed"}';
  assert.equal(await api.exchangeSftpWorkspace('ssh-a', next), next);
  assert.equal(memory.get('ssh-a'), next);
  stop();
});

test('SFTP startup stays hidden until the rendered workspace is ready, including repeated opens', async () => {
  const api = await transport();
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => 'dark' };
  try {
    await Promise.all([api.openSftpWindow('startup'), api.openSftpWindow('startup')]);
    const view = globalThis.createdSftpWindow;
    assert.equal(view.visible, false);
    assert.equal(view.options.focus, false);
    assert.equal(view.options.backgroundColor, '#212121');
    assert.equal(view.options.theme, 'dark');
    await api.openSftpWindow('startup');
    assert.deepEqual(view.calls, [], 'reopening during initialization must not reveal the blank window');
    await api.windowApi.show();
    assert.equal(view.visible, true);
    assert.deepEqual(view.calls, ['show', 'focus']);
    await api.openSftpWindow('startup');
    assert.equal(globalThis.createdSftpWindow, view);
    assert.deepEqual(view.calls, ['show', 'focus', 'focus']);
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
    delete globalThis.createdSftpWindow;
  }
});

test('service manager opens as a hidden native window and reuses it after detaching', async () => {
  const api = await transport();
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => 'dark' };
  try {
    await Promise.all([
      api.openServicesWindow('ssh-services', 'API 网关'),
      api.openServicesWindow('ssh-services', 'API 网关')
    ]);
    const view = globalThis.createdSftpWindow;
    assert.equal(view.label, 'services-ssh-services');
    assert.equal(view.options.url, 'index.html?servicesSession=ssh-services');
    assert.equal(view.options.visible, false);
    assert.equal(view.options.theme, 'dark');
    await api.openServicesWindow('ssh-services', 'API 网关');
    assert.deepEqual(view.calls, [], 'a second detach must leave the initializing window hidden');
    view.visible = true;
    await api.openServicesWindow('ssh-services', 'API 网关');
    assert.deepEqual(view.calls, ['focus']);
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
    delete globalThis.createdSftpWindow;
  }
});

test('window exchange reports snapshot restore errors without acknowledging success', async () => {
  const api = await transport();
  const stop = await api.hostSftpWorkspaces(() => '{}', () => { throw new Error('invalid snapshot'); });
  await assert.rejects(api.exchangeSftpWorkspace('ssh-a', 'invalid'), /invalid snapshot/);
  stop();
});

test('native close waits for preparation and does not destroy a blocked window', async () => {
  const { windowApi } = await transport();
  const stop = await windowApi.onCloseRequest(async () => false);
  globalThis.windowDestroyed = false;
  assert.equal(await globalThis.windowCloseTest(), true);
  assert.equal(globalThis.windowDestroyed, false);
  stop();
  let ready;
  const cleanup = await windowApi.onCloseRequest(() => new Promise((resolve) => { ready = resolve; }));
  const close = globalThis.windowCloseTest();
  assert.equal(globalThis.windowDestroyed, false);
  ready(true); await close;
  assert.equal(globalThis.windowDestroyed, true);
  cleanup(); delete globalThis.windowDestroyed;
});

test('quick command window is owned by main and restores other window input when it closes', async () => {
  const api = await transport();
  const previousStorage = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
  try {
    await api.windowApi.openQuickCommands('use', 'server-1');
    const main = globalThis.windowTestWindows.get('main');
    const quickCommands = globalThis.createdSftpWindow;
    assert.equal(quickCommands.options.parent, 'main');
    assert.equal(quickCommands.alwaysOnTop, false);
    assert.equal(quickCommands.enabled, true);
    assert.equal(main.enabled, false);
    await api.windowApi.closeQuickCommands();
    assert.equal(main.enabled, true);
    assert.equal(quickCommands.alwaysOnTop, false);
    assert.equal(globalThis.windowDestroyed, true);
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
    delete globalThis.createdSftpWindow;
    delete globalThis.windowTestWindows;
    delete globalThis.windowDestroyed;
  }
});
