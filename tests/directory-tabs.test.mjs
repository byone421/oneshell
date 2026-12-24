import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

async function store(entry) {
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}
const listing = (path) => ({ path, parent: '/', files: [{ path: `${path}/file`, name: 'file', kind: 'file', size: 1 }] });

test('tabs initialize without a configured path, retain independent state and close to the right then left', async () => {
  const { useRemoteDirectoryStore: tabs } = await store('src/presentation/stores/remote-directory-store.ts');
  tabs.getState().openContext('ssh-a');
  const first = tabs.getState().id;
  tabs.getState().patch({ path: '/a', pathInput: '/unfinished', selected: ['/a/file'], sort: { column: 'size', direction: 'ascending' }, scrollTop: 90 });
  tabs.getState().addTab();
  const second = tabs.getState().id;
  assert.equal(tabs.getState().path, '/a', 'plus duplicates the current directory');
  assert.deepEqual(tabs.getState().selected, []);
  tabs.getState().addTab('/b');
  const third = tabs.getState().id;
  tabs.getState().activateTab(first);
  assert.equal(tabs.getState().pathInput, '/unfinished');
  assert.equal(tabs.getState().scrollTop, 90);
  assert.equal(tabs.getState().sort.column, 'size');
  tabs.getState().closeTab(first);
  assert.equal(tabs.getState().id, second);
  tabs.getState().closeTab(third);
  assert.equal(tabs.getState().id, second, 'closing an inactive tab keeps the active one');
  tabs.getState().closeTab(second);
  assert.equal(tabs.getState().tabs.length, 1);
  tabs.getState().addTab('/c');
  const last = tabs.getState().id;
  tabs.getState().closeTab(last);
  assert.equal(tabs.getState().id, second, 'last active tab closes to the left');
});

test('session switching starts fresh directory tabs for each opening', async () => {
  const { useRemoteDirectoryStore: tabs } = await store('src/presentation/stores/remote-directory-store.ts');
  tabs.getState().openContext('ssh-a');
  tabs.getState().addTab('/a');
  const active = tabs.getState().id;
  tabs.getState().openContext('ssh-b');
  assert.equal(tabs.getState().tabs.length, 1);
  tabs.getState().addTab('/b');
  tabs.getState().openContext('ssh-a');
  assert.notEqual(tabs.getState().id, active);
  assert.equal(tabs.getState().tabs.length, 1);
  assert.equal(tabs.getState().path, '');
  tabs.getState().openContext('ssh-a', ['/new-default', '/second-default']);
  assert.equal(tabs.getState().tabs.length, 2);
  assert.deepEqual(tabs.getState().tabs.map((tab) => tab.path), ['/new-default', '/second-default']);
  assert.equal(tabs.getState().path, '/new-default');
});

test('multiple configured paths create ordered tabs on first open', async () => {
  const { useRemoteDirectoryStore: tabs } = await store('src/presentation/stores/remote-directory-store.ts');
  tabs.getState().openContext('ssh-multi', ['/one', ' /two ', '/one', '']);
  assert.deepEqual(tabs.getState().tabs.map((tab) => tab.path), ['/one', '/two']);
  assert.equal(tabs.getState().path, '/one');
});

test('previous workspaces are replaced by newly configured non-empty paths', async () => {
  const { useRemoteDirectoryStore: tabs } = await store('src/presentation/stores/remote-directory-store.ts');
  tabs.getState().openContext('ssh-legacy');
  tabs.getState().patch({ path: '/old' });
  tabs.getState().openContext('ssh-other');
  tabs.getState().openContext('ssh-legacy', ['', ' /first ', ' ', '/second']);
  assert.deepEqual(tabs.getState().tabs.map((tab) => tab.path), ['/first', '/second']);
});

test('restored workspaces are reused once for SFTP window handoff', async () => {
  const { useRemoteDirectoryStore: tabs } = await store('src/presentation/stores/remote-directory-store.ts');
  const workspace = { initialPaths: ['/configured'], activeId: 'restored', tabs: [{ id: 'restored', path: '/handoff', pathInput: '/handoff', listing: null, selected: [], anchor: null, sort: null, scrollTop: 0, loading: false, error: null }] };
  tabs.getState().restore('ssh-handoff', workspace);
  tabs.getState().openContext('ssh-handoff', ['/configured']);
  assert.equal(tabs.getState().path, '/handoff');
  tabs.getState().openContext('ssh-other');
  tabs.getState().openContext('ssh-handoff', ['/configured']);
  assert.equal(tabs.getState().path, '/configured');
});

test('local activation filters selection, refreshes independently and rejects replies from a closed tab', async () => {
  const { useLocalStore: local, uploads } = await store('src/presentation/stores/upload-store.ts');
  uploads.openLocalDirectory = async () => listing('/local');
  uploads.localList = async (path) => listing(path);
  await local.getState().open('ssh-a');
  const original = local.getState().id;
  local.getState().select(['/local/file', '/local/missing'], '/local/file');
  local.getState().patch({ pathInput: '/draft', scrollTop: 45, sort: { column: 'name', direction: 'descending' } });
  local.getState().addTab('/other');
  await Promise.resolve();
  const other = local.getState().id;
  let finish;
  uploads.localList = (path) => new Promise((resolve) => { finish = () => resolve(listing(path)); });
  const pending = local.getState().load('/stale');
  uploads.localList = async (path) => listing(path);
  local.getState().closeTab(other);
  await Promise.resolve();
  finish(); await pending;
  assert.equal(local.getState().id, original);
  assert.equal(local.getState().listing.path, '/local');
  assert.equal(local.getState().pathInput, '/draft');
  assert.equal(local.getState().scrollTop, 45);
  assert.deepEqual(local.getState().selected, ['/local/file']);
  await local.getState().open('ssh-b');
  await local.getState().open('ssh-a');
  assert.notEqual(local.getState().id, original);
  assert.equal(local.getState().sort, null);
});

test('snapshot roundtrip preserves the two active tabs and clears transient loading flags', async () => {
  const { snapshotSftpWorkspace, restoreSftpWorkspace } = await store('src/presentation/stores/sftp-directory-workspace.ts');
  const tab = (id, path) => ({ id, path, pathInput: `${path}/draft`, listing: null, selected: [], anchor: null, sort: null, scrollTop: 30, loading: true, error: null });
  const snapshot = { local: { activeId: 'local', tabs: [tab('local', 'C:\\work')] }, remote: { activeId: 'remote-2', tabs: [tab('remote-1', '/a'), tab('remote-2', '/b')] } };
  restoreSftpWorkspace('roundtrip', JSON.stringify(snapshot));
  const restored = JSON.parse(snapshotSftpWorkspace('roundtrip'));
  assert.equal(restored.remote.activeId, 'remote-2');
  assert.equal(restored.remote.tabs[1].pathInput, '/b/draft');
  assert.equal(restored.remote.tabs[1].scrollTop, 30);
  assert.equal(restored.local.tabs[0].loading, false);
  assert.equal(restored.remote.tabs[1].loading, false);
});
