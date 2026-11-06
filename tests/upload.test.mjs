import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
const { outputFiles } = await build({ entryPoints: ['src/application/use-cases/upload.ts'], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
const { mergeBatch, localSelection, createUploadUseCases } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
test('local initial directories fall back to home when invalid, missing, or unreadable', async () => {
  const calls = [];
  const useCases = createUploadUseCases({ localList: async (path) => {
    calls.push(path);
    if (path && path !== '/中文 目录') throw new Error('invalid directory');
    return { path: path ?? '/home/default', files: [] };
  } });
  assert.equal((await useCases.openLocalDirectory('/中文 目录')).path, '/中文 目录');
  for (const path of [undefined, '', 'relative', '/missing', '/file.txt', '/denied', '/bad\0']) {
    assert.equal((await useCases.openLocalDirectory(path)).path, '/home/default');
  }
  assert.deepEqual(calls, ['/中文 目录', null, null, 'relative', null, '/missing', null, '/file.txt', null, '/denied', null, '/bad\0', null]);
  const unavailable = createUploadUseCases({ localList: async () => { throw new Error('home unavailable'); } });
  await assert.rejects(unavailable.openLocalDirectory('/missing'), /home unavailable/);
});
test('local selection mixes folders/files and supports range and additive selection', () => {
  const files = [{ path: '/a', kind: 'directory' }, { path: '/b', kind: 'directory' }, { path: '/c', kind: 'file' }];
  assert.deepEqual(localSelection(files, [], null, '/a', false, false), ['/a']);
  assert.deepEqual(localSelection(files, ['/a'], '/a', '/a', false, false), []);
  assert.deepEqual(localSelection(files, ['/a'], '/a', '/c', false, false), ['/a', '/c']);
  assert.deepEqual(localSelection(files, ['/a'], '/a', '/c', true, false), ['/a', '/c']);
  assert.deepEqual(localSelection(files, ['/a'], '/a', '/c', false, true), ['/a', '/b', '/c']);
  assert.deepEqual(localSelection(files, ['/a', '/c'], '/a', '/a', true, false), ['/c']);
});
test('late batch snapshots cannot erase aggregate progress or terminal outcomes', () => {
  const current = [{ id: 'batch', revision: 10, roots: [{ totalFiles: 300, completedFiles: 300, status: 'completed' }] }];
  assert.equal(mergeBatch(current, { id: 'batch', revision: 9, roots: [] }), current);
  assert.equal(mergeBatch(current, { id: 'batch', revision: 10, roots: [] }), current);
  assert.equal(mergeBatch(current, { id: 'other', revision: 1, roots: [] }).length, 2);
});
test('mixed upload and conflict decisions preserve original session and target identifiers', async () => {
  const calls = [];
  const useCases = createUploadUseCases({ create: async (request) => calls.push(request), decide: async (...args) => calls.push(args), cancel: async (...args) => calls.push(args) });
  await useCases.create({ sessionId: 'original', remoteDirectory: '/remote/子目录', localPaths: ['/local/file', '/local/folder'] });
  await useCases.decide('original-batch', 'root', 'overwrite');
  await useCases.cancel('original-batch', 'root', 'item');
  assert.deepEqual(calls, [{ sessionId: 'original', remoteDirectory: '/remote/子目录', localPaths: ['/local/file', '/local/folder'] }, ['original-batch', 'root', 'overwrite'], ['original-batch', 'root', 'item']]);
});
