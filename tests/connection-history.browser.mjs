import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkConnectionHistory(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1302, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const history = page.getByRole('region', { name: '连接历史记录' });
  try {
    await page.goto(baseUrl);
    await page.locator('.group-heading').first().waitFor();
    assert.equal(await page.locator('.recent-connections, .last-connected').count(), 0);
    await page.getByRole('button', { name: '历史记录', exact: true }).click();
    await history.getByRole('heading', { name: '暂无连接记录' }).waitFor();
    assert.equal(await history.getByRole('button', { name: '一键清除' }).isDisabled(), true);
    await page.evaluate(async () => {
      // Resolve the current Vite graph, including HMR timestamps, so fixtures edit the same module instances as the app.
      const dependency = async (url, filename) => {
        const source = await (await fetch(url)).text();
        const target = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]).find((path) => path.includes(filename));
        if (!target) throw new Error(`Missing module ${filename} in ${url}`);
        return target;
      };
      const { useServerStore } = await import(await dependency('/src/app/App.tsx', '/server-store.ts'));
      const viewUrl = await dependency('/src/app/App.tsx', '/ConnectionHistoryView.tsx');
      const storeUrl = await dependency(viewUrl, '/connection-history-store.ts');
      const apiUrl = await dependency(storeUrl, '/connection-history-api.ts');
      const { connectionHistoryRepository } = await import(apiUrl);
      const { useConnectionHistoryStore } = await import(storeUrl);
      const servers = useServerStore.getState().servers;
      window.historyFixtureRecords = Array.from({ length: 100 }, (_, i) => ({
        id: `fixture-${i}`, serverId: i === 1 ? 'deleted-server' : servers[i % servers.length].id,
        serverName: i === 1 ? '已删除服务器' : servers[i % servers.length].name,
        host: servers[i % servers.length].host, port: 22, username: servers[i % servers.length].username,
        connectedAt: Math.floor(Date.now() / 1000) - i * 1800
      }));
      connectionHistoryRepository.list = async () => [...window.historyFixtureRecords];
      connectionHistoryRepository.clear = async () => { window.historyFixtureRecords = []; };
      document.querySelector('.workspace-title').textContent = '测试夹具 · 模拟连接记录';
      await useConnectionHistoryStore.getState().load();
    });
    await history.getByText('最近 100 条成功连接 · 最多保留 100 条').waitFor();
    assert.equal(await history.locator('tbody tr').count(), 100);
    assert.equal(await page.locator('.sidebar .recent-connections, .sidebar time, .sidebar .last-connected').count(), 0);
    const deleted = history.locator('tbody tr').filter({ hasText: '已删除服务器' });
    assert.equal(await deleted.getByRole('button', { name: '连接', exact: true }).isDisabled(), true);
    await deleted.getByText('服务器已删除', { exact: true }).waitFor();
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/connection-history-light.png` });
    await page.getByRole('button', { name: '切换为暗色主题', exact: true }).click();
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/connection-history-dark.png` });
    await history.locator('tbody tr').first().getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('heading', { name: 'API 网关', exact: true }).waitFor();
    await page.getByRole('alert').filter({ hasText: '桌面版' }).waitFor();
    await page.getByRole('button', { name: '历史记录', exact: true }).click();
    await history.locator('tbody tr').first().locator('td').first().dblclick();
    await page.getByRole('heading', { name: 'API 网关', exact: true }).waitFor();
    await page.getByRole('button', { name: '历史记录', exact: true }).click();
    await history.getByRole('button', { name: '一键清除' }).click();
    await history.getByRole('heading', { name: '暂无连接记录' }).waitFor();
    assert.equal(await page.evaluate(() => window.historyFixtureRecords.length), 0);
    await page.getByRole('button', { name: '设置', exact: true }).last().click();
    await page.getByRole('button', { name: '历史记录', exact: true }).click();
    await history.getByRole('heading', { name: '暂无连接记录' }).waitFor();
    await page.setViewportSize({ width: 680, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'history menu, empty state, 100 rows, deleted servers, clean sidebar, light/dark, reconnect, double click, one-click clear and revisit' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkConnectionHistory(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}
