import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

globalThis.window = {};
const { outputFiles } = await build({
  stdin: { contents: `
    import { createElement } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { HomeView } from './src/presentation/components/HomeView';
    export { useServerStore } from './src/presentation/stores/server-store';
    export { useSshStore } from './src/presentation/stores/ssh-store';
    export { useConnectionHistoryStore } from './src/presentation/stores/connection-history-store';
    export const render = () => renderToStaticMarkup(createElement(HomeView, {
      onCreate() {}, onConnect() {}, onSelect() {}, onSearch() {}, onHistory() {}, onSettings() {}
    }));`, resolveDir: resolve('.'), loader: 'tsx' },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', alias: { '@': resolve('src') }
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { render, useServerStore, useSshStore, useConnectionHistoryStore } = compiled.exports;
// Server rendering reads the hydration snapshot, so keep it in sync with each fixture.
const fixture = (store, state) => { Object.assign(store.getInitialState(), state); store.setState(state); };
const servers = [
  { id: 'alpha', name: 'Alpha', host: 'alpha.example.com', port: 22, username: 'ops', groupId: 'prod' },
  { id: 'beta', name: 'Beta', host: 'beta.example.com', port: 2222, username: 'deploy', groupId: null },
  { id: 'gamma', name: 'Gamma', host: 'gamma.example.com', port: 22, username: 'root', groupId: 'prod' }
];

test('overview counts connected servers once and shows only the latest connection per existing server', () => {
  fixture(useServerStore, { servers, groups: [{ id: 'prod', name: '生产环境' }], error: null });
  fixture(useSshStore, { sessions: {
    first: { serverId: 'alpha', status: 'connected' },
    second: { serverId: 'alpha', status: 'connected' },
    failed: { serverId: 'beta', status: 'failed' },
    pending: { serverId: 'gamma', status: 'connecting' },
    deleted: { serverId: 'deleted', status: 'connected' }
  } });
  fixture(useConnectionHistoryStore, { records: [
    { id: 'old', serverId: 'alpha', connectedAt: 100 },
    { id: 'beta', serverId: 'beta', connectedAt: 300 },
    { id: 'new', serverId: 'alpha', connectedAt: 200 },
    { id: 'deleted', serverId: 'deleted', connectedAt: 400 }
  ], loading: false, error: null });
  const html = render();
  assert.match(html, /服务器总数<\/dt><dd>3<\/dd>/);
  assert.match(html, /已连接<\/dt><dd>1<\/dd>/);
  assert.match(html, /服务器分组<\/dt><dd>1<\/dd>/);
  const recent = html.match(/<ul class="home-recent-list">([\s\S]*?)<\/ul>/)[1];
  assert.equal((recent.match(/<li>/g) ?? []).length, 2);
  assert.ok(recent.indexOf('Beta') < recent.indexOf('Alpha'));
  assert.match(recent, new RegExp(new Date(200000).toISOString()));
  assert.doesNotMatch(recent, new RegExp(new Date(100000).toISOString()));
  assert.match(html, /ops@alpha.example.com:22/);
  assert.match(html, /deploy@beta.example.com:2222/);
  assert.match(html, /浏览器预览/);
});

test('an empty workspace shows honest empty states and exposes history loading failures', () => {
  fixture(useServerStore, { servers: [], groups: [] });
  fixture(useSshStore, { sessions: {} });
  fixture(useConnectionHistoryStore, { records: [], loading: false, error: null });
  const html = render();
  assert.match(html, /暂无最近连接/);
  assert.match(html, /添加第一台服务器/);
  assert.equal((html.match(/<dd>0<\/dd>/g) ?? []).length, 3);
  fixture(useConnectionHistoryStore, { loading: true });
  assert.match(render(), /正在加载连接记录/);
  fixture(useConnectionHistoryStore, { loading: false, error: '读取失败' });
  assert.match(render(), /连接记录加载失败：读取失败/);
  assert.match(render(), /重试/);
});
