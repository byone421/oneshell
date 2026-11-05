import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

async function store(entry) {
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

test('download conflicts retain original requests, continue past failures and require explicit overwrite', async () => {
  const { sftp, useTransferStore } = await store('src/presentation/stores/transfer-store.ts');
  const requests = [];
  sftp.start = async (request) => {
    requests.push(request);
    if (request.remotePath === '/bad') throw new Error('network failed');
    if (!request.overwrite) throw { code: 'fileExists' };
    return { transferId: 'done', status: 'queued', transferredBytes: 0 };
  };
  const request = { sessionId: 'original', direction: 'download', localPath: '/original/file', remotePath: '/file', overwrite: false };
  await useTransferStore.getState().download(request);
  await useTransferStore.getState().download({ ...request, remotePath: '/bad' });
  assert.deepEqual(useTransferStore.getState().downloads.map((item) => item.status), ['awaitingConfirmation', 'failed']);
  const pending = useTransferStore.getState().downloads[0];
  await useTransferStore.getState().download({ ...pending.request, overwrite: true }, pending.id);
  assert.deepEqual(requests.at(-1), { ...request, overwrite: true });
  assert.equal(useTransferStore.getState().transfers[0].transferId, 'done');
  assert.equal(useTransferStore.getState().downloads.length, 1);
  useTransferStore.getState().skipDownload(useTransferStore.getState().downloads[0].id);
  assert.equal(useTransferStore.getState().downloads.length, 0);
});

test('local refresh preserves selection and cannot supersede navigation or apply stale directory replies', async () => {
  const { uploads, useLocalStore } = await store('src/presentation/stores/upload-store.ts');
  const listing = (path) => ({ path, parent: '/', roots: ['/'], files: [{ path: `${path}/file`, name: 'file', kind: 'file', size: 1 }] });
  uploads.localList = async (path) => listing(path);
  await useLocalStore.getState().load('/a');
  useLocalStore.getState().select(['/a/file', '/a/removed'], '/a/file');
  await useLocalStore.getState().refresh();
  assert.deepEqual(useLocalStore.getState().selected, ['/a/file']);
  let finishNavigation;
  uploads.localList = (path) => new Promise((resolve) => { finishNavigation = () => resolve(listing(path)); });
  const navigation = useLocalStore.getState().load('/b');
  await useLocalStore.getState().refresh();
  finishNavigation(); await navigation;
  assert.equal(useLocalStore.getState().listing.path, '/b');
  let finishRefresh;
  uploads.localList = (path) => new Promise((resolve) => { finishRefresh = () => resolve(listing(path)); });
  const refresh = useLocalStore.getState().refresh();
  uploads.localList = async (path) => listing(path);
  await useLocalStore.getState().load('/c');
  finishRefresh(); await refresh;
  assert.equal(useLocalStore.getState().listing.path, '/c');
});
