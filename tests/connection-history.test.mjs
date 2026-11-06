import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

globalThis.window = {};
const { outputFiles } = await build({
  stdin: { contents: `export { useConnectionHistoryStore } from './src/presentation/stores/connection-history-store'; export { connectionHistoryRepository } from './src/infrastructure/api/connection-history-api';
    export { useSshStore } from './src/presentation/stores/ssh-store';
    export { useTerminalStore } from './src/presentation/stores/terminal-store';
    export { sshGateway } from './src/infrastructure/api/ssh-api';`, resolveDir: resolve('.'), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') }
});
const { useConnectionHistoryStore, connectionHistoryRepository, useSshStore, useTerminalStore, sshGateway } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('clearing invalidates older list replies, preserves data on failure, and new connections can be loaded later', async () => {
  const original = { list: connectionHistoryRepository.list, clear: connectionHistoryRepository.clear };
  const records = [{ id: 'old', serverId: 'server', connectedAt: 100 }];
  let reply;
  let firstList = true;
  connectionHistoryRepository.list = () => {
    if (!firstList) return Promise.resolve([]);
    firstList = false;
    return new Promise((resolve) => { reply = resolve; });
  };
  connectionHistoryRepository.clear = async () => {};
  useConnectionHistoryStore.setState({ records, error: null });
  try {
    const pending = useConnectionHistoryStore.getState().load();
    await useConnectionHistoryStore.getState().clear();
    reply(records);
    await pending;
    assert.deepEqual(useConnectionHistoryStore.getState().records, []);
    useConnectionHistoryStore.setState({ records });
    connectionHistoryRepository.clear = async () => { throw new Error('clear failed'); };
    await useConnectionHistoryStore.getState().clear();
    assert.deepEqual(useConnectionHistoryStore.getState().records, records);
    assert.equal(useConnectionHistoryStore.getState().error, 'clear failed');
    connectionHistoryRepository.list = async () => [{ id: 'new' }];
    await useConnectionHistoryStore.getState().load();
    assert.deepEqual(useConnectionHistoryStore.getState().records, [{ id: 'new' }]);
  } finally { Object.assign(connectionHistoryRepository, original); useConnectionHistoryStore.setState({ records: [], error: null }); }
});

test('a connection saved while clear IPC is returning becomes visible after clearing finishes', async () => {
  const original = { list: connectionHistoryRepository.list, clear: connectionHistoryRepository.clear };
  let finish;
  const newRecord = { id: 'connected-during-clear', connectedAt: 200 };
  connectionHistoryRepository.clear = () => new Promise((resolve) => { finish = resolve; });
  connectionHistoryRepository.list = async () => [newRecord];
  try {
    const clearing = useConnectionHistoryStore.getState().clear();
    await useConnectionHistoryStore.getState().load();
    finish();
    await clearing;
    assert.deepEqual(useConnectionHistoryStore.getState().records, [newRecord]);
  } finally { Object.assign(connectionHistoryRepository, original); useConnectionHistoryStore.setState({ records: [] }); }
});

test('quick connection reuses live terminals and sessions, and ignores pending connections', async () => {
  const originalConnect = useSshStore.getState().connect;
  let calls = 0;
  useSshStore.setState({ connect: async () => { calls += 1; }, sessions: {
    live: { sessionId: 'live', serverId: 'server', status: 'connected' },
    closed: { sessionId: 'closed', serverId: 'server', status: 'disconnected' }
  } });
  useTerminalStore.setState({ tabs: [
    { id: 'old', serverId: 'server', sessionId: 'closed' },
    { id: 'first', serverId: 'server', sessionId: 'live' },
    { id: 'preferred', serverId: 'server', sessionId: 'live' }
  ], activeId: null });
  try {
    const quick = useSshStore.getState().quickConnect;
    await quick('server', 'Server', 'preferred');
    assert.equal(useTerminalStore.getState().activeId, 'preferred');
    useTerminalStore.setState({ activeId: null });
    await quick('server', 'Server');
    assert.equal(useTerminalStore.getState().activeId, 'first');
    useTerminalStore.setState({ tabs: [], activeId: null });
    await quick('server', 'Server');
    assert.equal(useTerminalStore.getState().tabs[0].sessionId, 'live');
    useSshStore.setState({ sessions: { pending: { serverId: 'server', status: 'verifyingHost' } } });
    useTerminalStore.setState({ tabs: [{ id: 'other-tab', serverId: 'other-server', sessionId: 'other-session' }], activeId: 'other-tab' });
    await quick('server', 'Server');
    assert.equal(calls, 0);
    assert.equal(useTerminalStore.getState().activeId, null, 'new or pending connections must show progress and errors instead of another server terminal');
    useSshStore.setState({ sessions: {} });
    await quick('server', 'Server');
    assert.equal(calls, 1);
  } finally { useSshStore.setState({ connect: originalConnect, sessions: {} }); useTerminalStore.setState({ tabs: [], activeId: null }); }
});

test('repeated quick connections before the first reply issue only one request', async () => {
  const original = useSshStore.getState().connect;
  let finish;
  let calls = 0;
  useSshStore.setState({ sessions: {}, connect: () => { calls += 1; return new Promise((resolve) => { finish = resolve; }); } });
  try {
    const first = useSshStore.getState().quickConnect('server', 'Server');
    await useSshStore.getState().quickConnect('server', 'Server');
    assert.equal(calls, 1);
    finish();
    await first;
  } finally { useSshStore.setState({ connect: original }); }
});

test('connect and fingerprint confirmation refresh history only after successful authentication', async () => {
  const original = { connect: sshGateway.connect, confirmHost: sshGateway.confirmHost, refresh: useConnectionHistoryStore.getState().load };
  let refreshed = 0;
  let connected = false;
  const reply = () => ({ sessionId: crypto.randomUUID(), serverId: 'server', revision: 1, status: connected ? 'connected' : 'verifyingHost', connectedAt: connected ? 100 : null });
  sshGateway.connect = async () => reply();
  sshGateway.confirmHost = async () => reply();
  useConnectionHistoryStore.setState({ load: async () => { refreshed += 1; } });
  try {
    await useSshStore.getState().connect('server');
    assert.equal(refreshed, 0);
    connected = true;
    await useSshStore.getState().confirm('session', true);
    await useSshStore.getState().connect('server');
    assert.equal(refreshed, 2);
    sshGateway.connect = async () => { throw new Error('authentication failed'); };
    await useSshStore.getState().connect('server');
    assert.equal(refreshed, 2);
  } finally {
    Object.assign(sshGateway, { connect: original.connect, confirmHost: original.confirmHost });
    useConnectionHistoryStore.setState({ load: original.refresh });
    useSshStore.setState({ sessions: {}, error: null });
  }
});
