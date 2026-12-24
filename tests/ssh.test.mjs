import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

// Use Vite's existing compiler; no test framework or runtime dependency added.
globalThis.window = {};
const { outputFiles } = await build({
  stdin: { contents: `export { createServerService } from './src/application/services/server-service';
    export { createSshUseCases } from './src/application/use-cases/ssh';
    export { useSshStore } from './src/presentation/stores/ssh-store';
    export { sshGateway, errorMessage } from './src/infrastructure/api/ssh-api';`, resolveDir: resolve('.'), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') }
});
const { createServerService, createSshUseCases, useSshStore, sshGateway, errorMessage } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('server configuration excludes passwords and passphrases', () => {
  const server = createServerService().create({ name: 'Test', host: 'localhost', port: 22, username: 'test', authType: 'privateKey', groupId: null, remark: '', privateKeyPath: '/keys/id_ed25519', password: 'secret-password', passphrase: 'secret-passphrase' });
  assert.equal(server.privateKeyPath, '/keys/id_ed25519');
  assert.doesNotMatch(JSON.stringify(server), /secret-password|secret-passphrase|deletePassword|deletePassphrase/);
});

test('server configuration normalizes multiline SFTP directories', () => {
  const server = createServerService().create({ name: 'Test', host: 'localhost', port: 22, username: 'test', authType: 'password', groupId: null, remark: '', sftpLocalPaths: ' /one\n\n/one\n/two ', sftpRemotePaths: '/srv\n /srv/logs ' });
  assert.deepEqual(server.sftpLocalPaths, ['/one', '/two']);
  assert.deepEqual(server.sftpRemotePaths, ['/srv', '/srv/logs']);
});

test('IPC errors use controlled messages and never expose unknown backend details', () => {
  for (const code of ['networkError', 'connectionTimeout', 'authenticationFailed', 'hostKeyMismatch', 'sessionClosed', 'sftpError', 'transferError', 'monitorError', 'credentialUnavailable', 'internalError']) {
    assert.doesNotMatch(errorMessage({ code, message: 'sensitive-backend-details' }), /sensitive-backend-details/);
  }
  assert.doesNotMatch(errorMessage({ code: 'futureError', message: 'sensitive-backend-details' }), /sensitive-backend-details/);
  assert.equal(errorMessage({ code: 'invalidInput', message: '请选择有效路径' }), '请选择有效路径');
});

test('host trust use cases preserve the inspected endpoint and key when deleting', async () => {
  const key = { host: 'example.com', port: 2222, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:known', publicKey: 'public' };
  let forgotten;
  const cases = createSshUseCases({ serverHostKey: async (id) => { assert.equal(id, 'server'); return key; }, forgetHostKey: async (value) => { forgotten = value; } });
  await cases.forgetHostKey(await cases.serverHostKey('server'));
  assert.equal(forgotten, key);
});

test('use cases pass exact session IDs and host confirmation decisions', async () => {
  const calls = [];
  const gateway = new Proxy({}, { get: (_, method) => async (...args) => { calls.push([method, ...args]); return {}; } });
  const cases = createSshUseCases(gateway);
  await cases.connect('server-a', 'session-a');
  await cases.connect('server-a', 'session-b');
  await cases.confirmHost('session-a', false);
  await cases.disconnect('session-b');
  assert.deepEqual(calls, [['connect', 'server-a', 'session-a'], ['connect', 'server-a', 'session-b'], ['confirmHost', 'session-a', false], ['disconnect', 'session-b']]);
});

test('disconnect reports whether the SSH disconnect succeeded', async () => {
  const original = { disconnect: sshGateway.disconnect, getStatus: sshGateway.getStatus };
  const session = { sessionId: 'disconnect-test', serverId: 'server', revision: 2, status: 'disconnected', connectedAt: 1, lastActivityAt: 1, hostKey: null, error: null };
  try {
    sshGateway.disconnect = async () => {};
    sshGateway.getStatus = async () => session;
    assert.equal(await useSshStore.getState().disconnect(session.sessionId), true);
    assert.equal(useSshStore.getState().sessions[session.sessionId].status, 'disconnected');
    sshGateway.getStatus = async () => { throw new Error('status unavailable'); };
    assert.equal(await useSshStore.getState().disconnect(session.sessionId), true);
    sshGateway.disconnect = async () => { throw new Error('disconnect failed'); };
    assert.equal(await useSshStore.getState().disconnect(session.sessionId), false);
    assert.equal(useSshStore.getState().error, 'disconnect failed');
  } finally {
    Object.assign(sshGateway, original);
  }
});

test('late events cannot reopen a disconnected session or overwrite newer state', () => {
  useSshStore.setState({ sessions: {} });
  const base = { sessionId: 'a', serverId: 'server', revision: 2, status: 'verifyingHost', connectedAt: null, lastActivityAt: 0, hostKey: null, error: null };
  const accept = useSshStore.getState().accept;
  accept(base);
  accept({ ...base, sessionId: 'b', status: 'connected' });
  accept({ ...base, revision: 4, status: 'disconnected' });
  accept({ ...base, revision: 3, status: 'connected' });
  accept(base);
  const sessions = useSshStore.getState().sessions;
  assert.equal(sessions.a.status, 'disconnected');
  assert.equal(sessions.b.status, 'connected');
});

test('browser preview refuses SSH instead of returning a fake connection', async () => {
  useSshStore.setState({ sessions: {}, error: null });
  await useSshStore.getState().connect('example-server');
  assert.deepEqual(useSshStore.getState().sessions, {});
  assert.match(useSshStore.getState().error, /桌面版/);
});

test('StrictMode cleanup cannot disable a newer event subscription', async () => {
  const original = { subscribe: sshGateway.subscribe, list: sshGateway.list };
  const replies = [];
  window.__TAURI_INTERNALS__ = {};
  sshGateway.subscribe = async () => () => {};
  sshGateway.list = () => new Promise((reply) => replies.push(reply));
  try {
    const first = useSshStore.getState().initialize();
    const second = useSshStore.getState().initialize();
    await new Promise(setImmediate);
    replies[1]([]);
    const stopSecond = await second;
    replies[0]([]);
    const stopFirst = await first;
    stopFirst();
    assert.equal(useSshStore.getState().ready, true);
    stopSecond();
    assert.equal(useSshStore.getState().ready, false);
  } finally {
    Object.assign(sshGateway, original);
    delete window.__TAURI_INTERNALS__;
  }
});
