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

test('local initial directories follow server settings without resetting navigation on reopen or applying stale replies', async () => {
  const { uploads, useLocalStore } = await store('src/presentation/stores/upload-store.ts');
  const listing = (path) => ({ path: path ?? '/default', files: [], roots: ['/'], parent: '/' });
  const calls = [];
  uploads.localList = async (path) => { calls.push(path); return listing(path); };
  uploads.openLocalDirectory = uploads.localList;
  await useLocalStore.getState().open('a', '/a');
  assert.equal(useLocalStore.getState().listing.path, '/a');
  await useLocalStore.getState().load('/a/child');
  await useLocalStore.getState().open('a', '/a');
  assert.equal(useLocalStore.getState().listing.path, '/a/child');
  assert.deepEqual(calls, ['/a', '/a/child']);
  await useLocalStore.getState().open('b', '/b');
  assert.equal(useLocalStore.getState().listing.path, '/b');
  await useLocalStore.getState().open('b', '/changed');
  assert.equal(useLocalStore.getState().listing.path, '/changed');
  let finish;
  uploads.openLocalDirectory = (path) => new Promise((resolve) => { finish = () => resolve(listing(path)); });
  const old = useLocalStore.getState().open('a', '/slow');
  uploads.openLocalDirectory = async (path) => listing(path);
  await useLocalStore.getState().open('b', '/current');
  finish(); await old;
  assert.equal(useLocalStore.getState().listing.path, '/current');
});

test('download decisions keep batch scope, include late conflicts, and preserve the original connection and destination', async () => {
  const { sftp, useTransferStore } = await store('src/presentation/stores/transfer-store.ts');
  const calls = [];
  sftp.inspect = async () => ({ source: { size: 20 }, target: { size: 10 } });
  sftp.start = async (request) => {
    calls.push(request);
    if (!request.overwrite && !request.resume && !request.localPath.endsWith('.renamed')) throw { code: 'fileExists' };
    return { transferId: crypto.randomUUID(), status: 'queued', transferredBytes: 0 };
  };
  sftp.resolveTarget = async (request, newName) => ({ ...request, localPath: `/original/${newName ?? 'auto.renamed'}` });
  const request = { sessionId: 'original', direction: 'download', localPath: '/original/file', remotePath: '/file', overwrite: false };
  await useTransferStore.getState().download(request, 'one', 'first-batch');
  await useTransferStore.getState().download(request, 'other', 'other-batch');
  await useTransferStore.getState().resolveDownload('one', { action: 'resume', applyAll: true });
  assert.equal(calls.at(-1).resume, true);
  assert.equal(calls.at(-1).sessionId, 'original');
  assert.equal(calls.at(-1).localPath, '/original/file');
  assert.equal(useTransferStore.getState().downloads[0].id, 'other');
  await useTransferStore.getState().download(request, 'late', 'first-batch');
  assert.equal(calls.at(-1).resume, true);
  assert.deepEqual(useTransferStore.getState().downloads.map((item) => item.id), ['other']);
  await useTransferStore.getState().resolveDownload('other', { action: 'rename', applyAll: false, newName: 'custom.renamed' });
  assert.equal(calls.at(-1).localPath, '/original/custom.renamed');
  await useTransferStore.getState().download(request, 'skip', 'skip-batch');
  const before = calls.length;
  await useTransferStore.getState().resolveDownload('skip', { action: 'skip', applyAll: true });
  await useTransferStore.getState().download(request, 'late-skip', 'skip-batch');
  assert.equal(calls.length, before + 1);
  assert.equal(useTransferStore.getState().downloads.length, 0);
});

test('cancelling a download batch stops active and late-started transfers without affecting other batches', async () => {
  const { sftp, useTransferStore } = await store('src/presentation/stores/transfer-store.ts');
  const cancelled = [];
  sftp.cancel = async (id) => cancelled.push(id);
  sftp.start = async (request) => ({ transferId: request.remotePath, status: 'running', transferredBytes: 0 });
  const request = { sessionId: 'original', direction: 'download', localPath: '/local/file', remotePath: '/active', overwrite: false };
  await useTransferStore.getState().download(request, 'active', 'cancel-batch');
  await useTransferStore.getState().download({ ...request, remotePath: '/other' }, 'other', 'keep-batch');
  let finish;
  sftp.start = () => new Promise((resolve) => { finish = () => resolve({ transferId: '/late', status: 'queued', transferredBytes: 0 }); });
  const late = useTransferStore.getState().download(request, 'late', 'cancel-batch');
  await useTransferStore.getState().cancelDownloads('cancel-batch');
  finish(); await late;
  assert.deepEqual(cancelled, ['/active', '/late']);
  assert.equal(useTransferStore.getState().downloads.length, 0);
});
