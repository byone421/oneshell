import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const { outputFiles } = await build({
  stdin: {
    contents: `export { clipboard } from './src/presentation/clipboard';
      export { mockIPC } from '@tauri-apps/api/mocks';`,
    resolveDir: resolve('.'), loader: 'ts'
  },
  bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') }
});
const { clipboard, mockIPC } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

let originalGlobals;
beforeEach(() => {
  originalGlobals = Object.fromEntries(['window', 'document', 'navigator'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperties(globalThis, {
    window: { configurable: true, writable: true, value: { crypto: globalThis.crypto } },
    document: { configurable: true, value: { hasFocus: () => false } },
    navigator: {
      configurable: true,
      value: {
        get clipboard() {
          throw new DOMException("Failed to execute 'readText' on 'Clipboard': Document is not focused", 'NotAllowedError');
        }
      }
    }
  });
});
afterEach(() => {
  for (const [key, descriptor] of Object.entries(originalGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

test('desktop clipboard uses native IPC while the document is unfocused', async () => {
  let text = '';
  const calls = [];
  mockIPC((command, args) => {
    calls.push(command);
    if (command === 'plugin:clipboard-manager|read_text') return text;
    assert.equal(command, 'plugin:clipboard-manager|write_text');
    text = args.text;
  });

  assert.equal(document.hasFocus(), false);
  for (const value of ['复制测试\r\necho hello\n🙂', '']) {
    await clipboard.writeText(value);
    assert.equal(await clipboard.readText(), value);
  }
  assert.deepEqual(calls, [
    'plugin:clipboard-manager|write_text', 'plugin:clipboard-manager|read_text',
    'plugin:clipboard-manager|write_text', 'plugin:clipboard-manager|read_text'
  ]);
});

test('desktop clipboard propagates native failures', async () => {
  const failure = new Error('Clipboard is busy');
  mockIPC(() => { throw failure; });
  await assert.rejects(clipboard.readText(), (error) => error === failure);
  await assert.rejects(clipboard.writeText('text'), (error) => error === failure);
});

test('browser preview reads and writes through the browser clipboard', async () => {
  let text = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: {
      readText: async () => text,
      writeText: async (value) => { text = value; }
    } }
  });
  await clipboard.writeText('browser preview');
  assert.equal(await clipboard.readText(), 'browser preview');
});
