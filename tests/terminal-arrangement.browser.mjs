import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Run against Vite with Playwright available through NODE_PATH or local dependencies.
export async function checkTerminalArrangement(browser, baseUrl = 'http://127.0.0.1:1420') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack));
  const panes = page.locator('.terminal-view:not([hidden])');
  const firstTab = page.getByRole('tab', { name: '测试 1', exact: true });
  const chooseArrangement = async (name) => {
    await firstTab.scrollIntoViewIfNeeded();
    await firstTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '排列方式' }).hover();
    await page.getByRole('menuitemradio', { name }).click();
  };

  try {
    await page.goto(baseUrl);
    const addTabs = (count) => page.evaluate(async (count) => {
      const { useTerminalStore } = await import('/src/presentation/stores/terminal-store.ts');
      const { terminalGateway } = await import('/src/infrastructure/api/terminal-api.ts');
      const writes = window.arrangementFixtureWrites ??= [];
      Object.assign(terminalGateway, {
        open: async (info) => info,
        close: async () => {},
        acknowledge: async () => {},
        resize: async () => {},
        write: async (info, bytes) => writes.push([info.sessionId, new TextDecoder().decode(bytes)]),
      });
      const { tabs, open } = useTerminalStore.getState();
      for (let i = tabs.length + 1; i <= count; i++) open(`fixture-${i}`, `server-${i}`, `测试 ${i}`);
    }, count);
    await addTabs(2);
    await firstTab.click();
    const draft = panes.first().getByRole('textbox', { name: '终端命令', exact: true });
    await draft.fill('echo draft');
    const firstTerminal = await panes.first().locator('.xterm').elementHandle();

    for (const [name, axis] of [['垂直排列', 'y'], ['水平排列', 'x']]) {
      await chooseArrangement(name);
      assert.equal(await panes.count(), 2);
      const first = await panes.nth(0).boundingBox();
      const second = await panes.nth(1).boundingBox();
      assert.ok(first[axis] < second[axis]);
      assert.equal(first[axis === 'x' ? 'y' : 'x'], second[axis === 'x' ? 'y' : 'x']);
    }
    await panes.nth(1).getByRole('button', { name: '测试 2', exact: true }).click();
    assert.equal(await page.getByRole('tab', { name: '测试 2', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.type('x');
    await page.waitForFunction(() => window.arrangementFixtureWrites.length > 0);
    assert.deepEqual(await page.evaluate(() => window.arrangementFixtureWrites), [['fixture-2', 'x']]);
    assert.equal(await draft.inputValue(), 'echo draft');
    assert.equal(await firstTerminal.evaluate((element) => element.isConnected), true);

    await page.evaluate(async () => {
      const { useSshStore } = await import('/src/presentation/stores/ssh-store.ts');
      const { monitorGateway } = await import('/src/infrastructure/api/monitor-api.ts');
      const { serviceGateway } = await import('/src/infrastructure/api/service-api.ts');
      const { sftpGateway } = await import('/src/infrastructure/api/sftp-api.ts');
      const requests = window.arrangementFixturePanelRequests = [];
      monitorGateway.start = async (id) => { requests.push(['监控', id]); return () => {}; };
      monitorGateway.stop = async () => {};
      serviceGateway.list = async (id) => { requests.push(['服务', id]); return []; };
      sftpGateway.open = async (id) => { requests.push(['文件', id]); return { path: '/home', files: [] }; };
      sftpGateway.close = async () => {};
      for (const index of [1, 2]) {
        useSshStore.getState().accept({ sessionId: `fixture-${index}`, serverId: `server-${index}`,
          status: 'connected', revision: 1, connectedAt: 1, lastActivityAt: 1, hostKey: null, error: null });
      }
    });
    for (const [name, panelName] of [['文件', 'SFTP 文件管理'], ['监控', '服务器监控'], ['服务', 'systemctl 服务管理']]) {
      const panel = page.getByRole('complementary', { name: panelName });
      const serverLabel = panel.locator(name === '服务' ? '.service-heading-copy small' : '.panel-title > span');
      const firstButton = panes.first().getByRole('button', { name, exact: true });
      const secondButton = panes.nth(1).getByRole('button', { name, exact: true });
      await firstButton.click();
      assert.match(await serverLabel.innerText(), /测试 1$/);
      if (name === '监控') {
        await secondButton.focus();
        await page.keyboard.press('Enter');
      } else {
        await secondButton.click();
      }
      assert.match(await serverLabel.innerText({ timeout: 2000 }), /测试 2$/);
      await page.waitForFunction((name) => window.arrangementFixturePanelRequests.some(([panel, id]) => panel === name && id === 'fixture-2'), name);
      assert.equal(await secondButton.getAttribute('aria-pressed'), 'true');
      await secondButton.click();
      await panel.waitFor({ state: 'hidden' });
    }

    for (const count of [3, 5, 7]) {
      await addTabs(count);
      await chooseArrangement('网格排列');
      assert.equal(await panes.count(), count);
      const first = await panes.first().boundingBox();
      const topRight = await panes.nth(Math.ceil(count / 2) - 1).boundingBox();
      const last = await panes.last().boundingBox();
      assert.ok(last.y > first.y, `${count} terminals use two rows`);
      assert.ok(last.width > first.width, `${count} terminals give the last pane extra width`);
      assert.equal(last.x + last.width, topRight.x + topRight.width, 'the last pane fills the row to the right edge');
      if (count === 3) assert.equal(last.x, first.x, 'the third pane spans the entire bottom row');
    }

    await addTabs(8);
    await chooseArrangement('网格排列');
    assert.equal(await panes.count(), 8);
    const top = await panes.nth(0).boundingBox();
    const topRight = await panes.nth(3).boundingBox();
    const bottom = await panes.nth(4).boundingBox();
    assert.equal(top.y, topRight.y);
    assert.ok(topRight.x > top.x && bottom.y > top.y);
    assert.equal(bottom.x, top.x);
    await chooseArrangement('垂直排列');
    await page.waitForFunction(() => [...document.querySelectorAll('.xterm-screen')].every((screen) => screen.clientHeight > 0));

    await addTabs(9);
    const warning = page.getByRole('alertdialog', { name: '窗口数量超过排列上限' });
    await warning.waitFor();
    assert.match(await warning.innerText(), /9 个终端，最多可排列 8 个/);
    assert.equal(await panes.count(), 1);
    assert.equal(await page.getByRole('tab').count(), 9);
    await warning.press('Escape');
    await warning.waitFor({ state: 'hidden' });
    await chooseArrangement('网格排列');
    await warning.getByRole('button', { name: '知道了' }).click();
    await warning.waitFor({ state: 'hidden' });
    assert.equal(await panes.count(), 1);

    await page.getByRole('button', { name: '关闭终端 测试 9', exact: true }).click();
    await chooseArrangement('网格排列');
    assert.equal(await panes.count(), 8);
    await chooseArrangement('恢复单窗口');
    assert.equal(await panes.count(), 1);
    assert.equal(await draft.inputValue(), 'echo draft');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    await checkTerminalArrangement(browser, process.env.ONESHELL_TEST_URL);
    console.log('Terminal arrangement browser checks passed');
  } finally { await browser.close(); }
}
