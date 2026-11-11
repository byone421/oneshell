import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
const { outputFiles } = await build({ entryPoints: ['src/application/use-cases/sftp.ts'], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
const { childPath, parentPath, mergeTransfer, createSftpUseCases, downloadRequests } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('downloads keep the selected directory and original session, rejecting unsafe remote names', () => {
  const files = ['中文 文件.txt', '.hidden'].map((name) => ({ name, path: `/remote/${name}`, fileType: 'file' }));
  const requests = downloadRequests('original', 'D:\\local\\', files, false);
  assert.deepEqual(requests.map((request) => request.localPath), ['D:\\local/中文 文件.txt', 'D:\\local/.hidden']);
  assert.ok(requests.every((request) => request.sessionId === 'original' && !request.overwrite && request.direction === 'download'));
  assert.equal(downloadRequests('s', '/', files, true)[0].localPath, '/中文 文件.txt');
  assert.equal(downloadRequests('s', '/local', files, true)[0].overwrite, true);
  for (const name of ['..', '../escape', 'a\\b', 'file:stream', 'NUL.txt', 'trailing.', '\x00']) assert.throws(() => downloadRequests('s', '/local', [{ ...files[0], name }], false));
  assert.equal(downloadRequests('s', '/local', [{ ...files[0], fileType: 'directory' }], false)[0].remotePath, files[0].path);
  assert.throws(() => downloadRequests('s', '/local', [{ ...files[0], fileType: 'symlink' }], false));
});

test('symbolic permissions include file type and special permission bits', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/presentation/components/sftp-format.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
  const { formatPermissions } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
  assert.equal(formatPermissions({ permissions: 0o040755, fileType: 'directory' }), 'drwxr-xr-x');
  assert.equal(formatPermissions({ permissions: 0o100644, fileType: 'file' }), '-rw-r--r--');
  assert.equal(formatPermissions({ permissions: 0o120777, fileType: 'symlink' }), 'lrwxrwxrwx');
  assert.equal(formatPermissions({ permissions: 0o7754, fileType: 'file' }), '-rwsr-sr-T');
  assert.equal(formatPermissions({ permissions: null, fileType: 'file' }), '—');
});

test('POSIX navigation preserves hidden, Unicode and space names and rejects traversal', () => {
  assert.equal(childPath('/tmp', '中文 文件'), '/tmp/中文 文件');
  assert.equal(childPath('/', '.hidden'), '/.hidden');
  for (const name of ['..', '.', '../x', 'a/b', 'a\\b', '', '\x00']) assert.throws(() => childPath('/tmp', name));
  assert.equal(parentPath('/tmp/中文 文件'), '/tmp'); assert.equal(parentPath('/tmp'), '/'); assert.equal(parentPath('/'), '/');
});
test('out-of-order initial snapshots cannot revert terminal transfer states', () => {
  const base = { transferId: 'a', transferredBytes: 0, status: 'queued' };
  let list = mergeTransfer([], base);
  list = mergeTransfer(list, { ...base, transferredBytes: 32, status: 'running' });
  assert.equal(mergeTransfer(list, base)[0].status, 'running');
  list = mergeTransfer(list, { ...base, transferredBytes: 64, status: 'completed' });
  assert.equal(mergeTransfer(list, { ...base, transferredBytes: 32, status: 'running' })[0].status, 'completed');
  assert.equal(mergeTransfer(list, { ...base, transferId: 'b' }).length, 2);
});

test('bounded transfer history never evicts stalled active or queued transfers', () => {
  let list = [{ transferId: 'slow', status: 'running', transferredBytes: 0 }, { transferId: 'waiting', status: 'queued', transferredBytes: 0 }];
  for (let index = 0; index < 250; index += 1) list = mergeTransfer(list, { transferId: String(index), status: 'completed', transferredBytes: 1 });
  assert.equal(list.length, 200);
  assert.ok(list.some((item) => item.transferId === 'slow'));
  assert.ok(list.some((item) => item.transferId === 'waiting'));
  assert.equal(list.filter((item) => item.status === 'completed').length, 198);
});
test('file use cases pass browser identity and validated paths to gateway', async () => {
  const calls = [];
  const useCases = createSftpUseCases({ mkdir: async (...args) => calls.push(args), rename: async (...args) => calls.push(args), remove: async (...args) => calls.push(args), changePermissions: async (...args) => calls.push(args) });
  await useCases.changePermissions('b', '/tmp/a', 0o775, true);
  await useCases.mkdir('b', '/tmp', '目录'); await useCases.rename('b', '/tmp/a', 'new name'); await useCases.remove('b', ['/tmp/a', '/tmp/b']);
  assert.deepEqual(calls, [['b', '/tmp/a', 0o775, true], ['b', '/tmp/目录'], ['b', '/tmp/a', '/tmp/new name'], ['b', '/tmp/a'], ['b', '/tmp/b']]);
  assert.throws(() => useCases.mkdir('b', '/tmp', '../escape'));
});

test('directory restoration uses the session path and safely falls back to the default', async () => {
  const initial = { path: '/home/default', files: [] };
  const calls = [];
  const useCases = createSftpUseCases({ list: async (browser, path) => {
    calls.push([browser, path]);
    if (['/removed', 'relative', '/file.txt', '/denied', '/bad\0'].includes(path)) throw new Error('Invalid directory');
    return { path, files: [{ name: 'restored' }] };
  } });
  assert.deepEqual(await useCases.restoreDirectory('b', initial), { listing: initial, notice: null });
  assert.deepEqual(await useCases.restoreDirectory('b', initial, initial.path), { listing: initial, notice: null });
  assert.equal((await useCases.restoreDirectory('b', initial, '/中文 目录')).listing.path, '/中文 目录');
  const fallback = await useCases.restoreDirectory('b', initial, '/removed');
  assert.deepEqual(fallback.listing, initial);
  assert.match(fallback.notice, /无法恢复目录/);
  assert.deepEqual(calls, [['b', '/中文 目录'], ['b', '/removed']]);
  for (const path of ['relative', '/file.txt', '/denied', '/bad\0']) {
    assert.deepEqual((await useCases.restoreDirectory('b', initial, path)).listing, initial);
  }
});

test('renamed transfer targets keep their parent, avoid collisions and validate local names', async () => {
  const cases = createSftpUseCases({ inspect: async (request) => ({ target: request.localPath.endsWith('(1).txt') || request.localPath.endsWith('used.txt') ? {} : null }) });
  const request = { sessionId: 'original', direction: 'download', localPath: 'C:\\original\\file.txt', remotePath: '/source/file.txt', overwrite: false };
  assert.equal((await cases.resolveTarget(request)).localPath, 'C:\\original\\file (2).txt');
  assert.equal((await cases.resolveTarget(request, undefined, ['C:\\original\\file (2).txt'])).localPath, 'C:\\original\\file (3).txt');
  await assert.rejects(cases.resolveTarget(request, '../escape'));
  await assert.rejects(cases.resolveTarget(request, 'NUL.txt'));
  await assert.rejects(cases.resolveTarget(request, 'used.txt'), /已存在/);
  const result = await cases.resolveTarget(request, '新名称.txt');
  assert.equal(result.localPath, 'C:\\original\\新名称.txt');
  assert.equal(result.remotePath, request.remotePath);
  assert.equal(result.sessionId, 'original');
});


