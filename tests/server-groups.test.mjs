import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

globalThis.window = {};
const { outputFiles } = await build({
  stdin: { contents: `export { validateGroup } from './src/application/use-cases/server-groups'; export { useServerStore } from './src/presentation/stores/server-store';`, resolveDir: resolve('.'), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') }
});
const { validateGroup, useServerStore } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('group validation trims names, normalizes colors and rejects invalid inputs', () => {
  assert.deepEqual(validateGroup({ name: ' 测试环境 ', color: '#A855F7' }), { name: '测试环境', color: '#a855f7' });
  for (const name of ['', '   ', '未分组', '中'.repeat(51), 'bad\nname']) assert.throws(() => validateGroup({ name, color: '#22c55e' }));
  for (const color of ['red', '#fff', '#gggggg']) assert.throws(() => validateGroup({ name: '测试环境', color }));
});

test('group store creates, edits and deletes groups without deleting servers or credential references', async () => {
  const store = useServerStore.getState();
  await store.load();
  const group = await store.addGroup({ name: ' 集成测试 ', color: '#22c55e' });
  await assert.rejects(store.addGroup({ name: '集成测试', color: '#ef4444' }), /已存在/);
  await store.updateGroup(group.id, { name: '预发布', color: '#ef4444' });
  assert.equal(useServerStore.getState().groups.find((g) => g.id === group.id).color, '#ef4444');
  await store.add({ name: '测试服务器', host: 'localhost', port: 22, username: 'root', authType: 'password', groupId: group.id, remark: '保留备注' });
  const original = useServerStore.getState().servers.at(-1);
  useServerStore.setState({ servers: useServerStore.getState().servers.map((s) => s.id === original.id ? { ...s, credentialRef: 'reference' } : s) });
  const count = useServerStore.getState().servers.length;
  await store.removeGroup(group.id);
  const saved = useServerStore.getState().servers.find((s) => s.id === original.id);
  assert.equal(saved.groupId, null);
  assert.equal(saved.credentialRef, 'reference');
  assert.equal(saved.remark, '保留备注');
  assert.equal(useServerStore.getState().servers.length, count);
  assert.ok(!useServerStore.getState().groups.some((g) => g.id === group.id));
});
