import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

async function store(entry) {
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

test('disconnect clears one session queue and late events cannot restore it', async () => {
  const { useTransferStore } = await store('src/presentation/stores/transfer-store.ts');
  const { useUploadStore } = await store('src/presentation/stores/upload-store.ts');
  const transfer = { transferId: 'transfer-a', sessionId: 'session-a', status: 'running', transferredBytes: 10 };
  useTransferStore.setState({ transfers: [transfer, { ...transfer, transferId: 'transfer-b', sessionId: 'session-b' }], downloads: [
    { id: 'pending-a', request: { sessionId: 'session-a', localPath: '/a', remotePath: '/a', direction: 'download', overwrite: false }, status: 'awaitingConfirmation' },
    { id: 'pending-b', request: { sessionId: 'session-b', localPath: '/b', remotePath: '/b', direction: 'download', overwrite: false }, status: 'awaitingConfirmation' }
  ] });
  const batch = { id: 'batch-a', sessionId: 'session-a', revision: 1, roots: [] };
  useUploadStore.setState({ batches: [batch, { ...batch, id: 'batch-b', sessionId: 'session-b' }] });

  useTransferStore.getState().clearSession('session-a');
  useUploadStore.getState().clearSession('session-a');
  useTransferStore.getState().update({ ...transfer, status: 'completed', transferredBytes: 100 });
  useUploadStore.getState().update({ ...batch, revision: 2 });

  assert.deepEqual(useTransferStore.getState().transfers.map((item) => item.sessionId), ['session-b']);
  assert.deepEqual(useTransferStore.getState().downloads.map((item) => item.id), ['pending-b']);
  assert.deepEqual(useUploadStore.getState().batches.map((item) => item.id), ['batch-b']);
});
