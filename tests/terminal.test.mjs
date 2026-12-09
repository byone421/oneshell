import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { outputFiles } = await build({
  stdin: { contents: `export { createTerminalInput } from './src/application/use-cases/terminal';
    export { useTerminalStore } from './src/presentation/stores/terminal-store';
    export { readTerminalTheme, resolveTerminalTheme, terminalThemeOptions } from './src/presentation/themes';
    export { terminalShortcut } from './src/presentation/terminal-shortcuts';`, resolveDir: resolve('.'), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') }
});
const { createTerminalInput, useTerminalStore, readTerminalTheme, resolveTerminalTheme, terminalThemeOptions, terminalShortcut } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('terminal palettes define all ANSI colors and follow the selected app theme', () => {
  const ansiKeys = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  assert.deepEqual(terminalThemeOptions, ['follow-app', 'classic-light', 'classic-dark', 'dracula', 'nord', 'solarized-dark', 'monokai']);
  for (const option of terminalThemeOptions) {
    for (const applicationTheme of ['light', 'dark', 'midnight', 'forest', 'violet', 'amber', 'sage', 'rose', 'clay']) {
      const palette = resolveTerminalTheme(option, applicationTheme);
      assert.equal(ansiKeys.every((key) => typeof palette[key] === 'string'), true, `${option} provides all ANSI colors`);
    }
  }
  assert.equal(resolveTerminalTheme('follow-app', 'light').background, '#ffffff');
  assert.equal(resolveTerminalTheme('follow-app', 'forest').background, '#14231d');
  assert.equal(resolveTerminalTheme('follow-app', 'clay').background, '#27211b');
});

test('terminal theme preference defaults to app and restores valid saved presets', () => {
  const originalStorage = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null };
  try {
    assert.equal(readTerminalTheme(), 'follow-app');
    values.set('oneshell-terminal-theme', 'nord');
    assert.equal(readTerminalTheme(), 'nord');
    values.set('oneshell-terminal-theme', 'unknown');
    assert.equal(readTerminalTheme(), 'follow-app');
  } finally {
    if (originalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = originalStorage;
  }
});

test('terminal input preserves raw UTF-8, chunks paste and serializes pending writes', async () => {
  const packets = [];
  let unblock;
  const blocked = new Promise((resolve) => { unblock = resolve; });
  const errors = [];
  const input = createTerminalInput(async (bytes) => { packets.push(bytes); if (packets.length === 1) await blocked; }, (e) => errors.push(e));
  const original = new TextEncoder().encode('中文✅'.repeat(4000));
  input.push(original);
  await delay(25);
  assert.equal(packets.length, 1);
  input.push(Uint8Array.of(3, 4, 27, 91, 65));
  unblock();
  await delay(25);
  assert.deepEqual(Buffer.concat(packets), Buffer.concat([original, Uint8Array.of(3, 4, 27, 91, 65)]));
  assert.ok(packets.every((p) => p.length <= 16384));
  assert.equal(errors.length, 0);
  input.dispose();
});

test('terminal input rejects overflow explicitly and disposal stops queued input', async () => {
  const errors = [];
  const packets = [];
  const input = createTerminalInput(async (bytes) => { packets.push(bytes); }, (e) => errors.push(e));
  assert.equal(input.push(new Uint8Array(262145)), false);
  assert.match(errors[0].message, /队列已满/);
  assert.equal(input.push(Uint8Array.of(65)), true);
  input.dispose();
  assert.equal(input.push(Uint8Array.of(66)), false);
  await delay(25);
  assert.equal(packets.length, 0);
});

test('failed input reports error once and does not send later keystrokes', async () => {
  let attempts = 0;
  const errors = [];
  const input = createTerminalInput(async () => { attempts++; throw new Error('closed'); }, (e) => errors.push(e));
  input.push(Uint8Array.of(65));
  await delay(25);
  input.push(Uint8Array.of(66));
  await delay(25);
  assert.equal(attempts, 1);
  assert.equal(errors.length, 1);
});

test('tabs on shared and different sessions retain independent identities', () => {
  useTerminalStore.setState({ tabs: [], activeId: null });
  const store = useTerminalStore.getState();
  store.open('session-a', 'server-a', 'A');
  store.open('session-a', 'server-a', 'A');
  store.open('session-b', 'server-b', 'B');
  const [a, b, c] = useTerminalStore.getState().tabs;
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  store.select(a.id);
  store.next();
  assert.equal(useTerminalStore.getState().activeId, b.id);
  store.remove(a.id);
  assert.equal(useTerminalStore.getState().activeId, b.id);
  assert.equal(useTerminalStore.getState().tabs[1].sessionId, 'session-b');
  store.remove(b.id);
  assert.equal(useTerminalStore.getState().activeId, c.id);
  store.remove(c.id);
  assert.equal(useTerminalStore.getState().activeId, null);
});

test('returning to a session selects its existing terminal and only recreates a closed tab', () => {
  useTerminalStore.setState({ tabs: [], activeId: null });
  const store = useTerminalStore.getState();
  store.open('session-a', 'server-a', 'A');
  store.open('session-b', 'server-a', 'A');
  const [a, b] = useTerminalStore.getState().tabs;
  store.select(null);
  store.focusSession('session-b', 'server-a', 'A');
  assert.equal(useTerminalStore.getState().activeId, b.id);
  store.focusSession('session-a', 'server-a', 'A');
  store.focusSession('session-a', 'server-a', 'A');
  assert.equal(useTerminalStore.getState().activeId, a.id);
  assert.equal(useTerminalStore.getState().tabs.length, 2);
  store.remove(a.id);
  store.focusSession('session-a', 'server-a', 'A');
  const recreated = useTerminalStore.getState().tabs.find((tab) => tab.sessionId === 'session-a');
  assert.notEqual(recreated.id, a.id);
  assert.equal(useTerminalStore.getState().activeId, recreated.id);
  assert.equal(useTerminalStore.getState().tabs.length, 2);
});

test('shortcuts support Ctrl/Command and preserve Ctrl+C, editing and composition', () => {
  const key = (key, extra = {}) => ({ key, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, ...extra });
  for (const modifier of [{ ctrlKey: true }, { ctrlKey: false, metaKey: true }]) {
    assert.equal(terminalShortcut(key('T', { ...modifier, shiftKey: true }), false), 'new');
    assert.equal(terminalShortcut(key('w', modifier), false), 'close');
    assert.equal(terminalShortcut(key('Tab', modifier), false), 'next');
    assert.equal(terminalShortcut(key('F', { ...modifier, shiftKey: true }), false), 'files');
    assert.equal(terminalShortcut(key('M', { ...modifier, shiftKey: true }), false), 'monitor');
  }
  assert.equal(terminalShortcut(key('c'), false), null);
  assert.equal(terminalShortcut(key('T', { shiftKey: true }), true), 'new');
  assert.equal(terminalShortcut(key('T', { shiftKey: true, isComposing: true }), true), null);
  assert.equal(terminalShortcut(key('w'), true), null);
  assert.equal(terminalShortcut(key('w', { isComposing: true }), false), null);
  assert.equal(terminalShortcut(key('F11', { ctrlKey: false }), false), 'fullscreen');
});
