import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Run against npm run dev with Playwright available through NODE_PATH or local dependencies.
export async function checkSftpWorkspace(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const dock = page.getByRole('complementary', { name: 'SFTP 文件管理' });
  const filesButton = page.getByRole('button', { name: '文件', exact: true });
  const monitorButton = page.getByRole('button', { name: '监控', exact: true });
  const path = page.getByRole('textbox', { name: '远程路径' });
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const opens = () => page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'open').length);
  const expectPath = (expected) => page.waitForFunction((expected) => document.querySelector('input[aria-label="远程路径"]')?.value === expected, expected);
  const navigate = async (target) => { await path.fill(target); await path.press('Enter'); await expectPath(target); };
  const open = () => filesButton.click();
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await tab('A1').click();
    await filesButton.waitFor();
    assert.equal(await filesButton.count(), 1);
    assert.equal(await monitorButton.count(), 1);
    assert.equal(await page.locator('.secondary-nav button').count(), 2);
    assert.equal(await page.locator('.terminal-toolbar').getByRole('button', { name: /^(SFTP|Monitor)$/ }).count(), 0);
    assert.equal(await page.locator('.terminal-toolbar').getByRole('button', { name: '关闭终端', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '断开 SSH', exact: true }).count(), 1);
    await open();
    assert.equal(await filesButton.getAttribute('aria-pressed'), 'true');
    await open();
    assert.equal(await dock.count(), 0, 'the same button closes the panel');
    await page.keyboard.press('Control+Shift+F');
    await expectPath('/home/a');
    await page.keyboard.press('Control+Shift+F');
    assert.equal(await dock.count(), 0, 'keyboard shortcuts use the same toggle');
    await open(); await expectPath('/home/a');
    assert.match(await dock.locator('.panel-heading').innerText(), /文件 · 服务器 A/);
    const localFile = page.getByRole('option', { name: 'plain.txt', exact: true });
    await localFile.click({ button: 'right' });
    for (const item of ['上传', '内置编辑', '系统编辑', '重命名', '删除', '在文件管理器打开']) await page.getByRole('menuitem', { name: item, exact: true }).waitFor();
    await page.getByRole('menuitem', { name: '在文件管理器打开', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'localOpen').at(-1)?.path), '/local');
    await page.getByRole('option', { name: '项目 文件', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在文件管理器打开', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'localOpen').at(-1)?.path), '/local/项目 文件');
    await localFile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await page.getByRole('dialog', { name: /编辑 · plain.txt/ }).waitFor();
    assert.match(await page.locator('.sftp-editor .dialog-footer').innerText(), /2,097,152 字节/);
    await page.getByRole('dialog', { name: /编辑 · plain.txt/ }).getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('option', { name: 'large.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '2 MiB' }).waitFor();
    await page.getByRole('alert').getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await page.getByRole('combobox', { name: 'SFTP SSH 会话' }).count(), 0);
    assert.equal(Math.round((await dock.boundingBox()).width), 480);
    await navigate('/home/a/目录 文件');
    const sharedOpens = await opens();
    await tab('A共用').click(); await expectPath('/home/a/目录 文件');
    assert.equal(await opens(), sharedOpens, 'tabs sharing one SSH must keep the browser');
    await tab('A2').click(); await expectPath('/home/a2');
    await navigate('/home/a2/another');
    await tab('B').click(); await expectPath('/srv/b');
    assert.match(await dock.locator('.panel-heading').innerText(), /文件 · 服务器 B/);
    assert.match(await dock.locator('.sftp-session').innerText(), /服务器 B/);
    await tab('A1').click(); await expectPath('/home/a/目录 文件');
    await page.locator('.terminal-view:not([hidden]) .xterm-helper-textarea').focus();
    await page.keyboard.press('Control+Tab'); await expectPath('/home/a/目录 文件');
    await page.keyboard.press('Control+Tab'); await expectPath('/home/a2/another');

    await page.getByRole('button', { name: '中文 文件.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    // A modal intentionally traps pointer/focus; simulate an external active-tab change.
    await page.evaluate(() => window.sftpFixture.select('b')); await expectPath('/srv/b');
    assert.equal(await page.getByRole('dialog').count(), 0, 'old connection confirmation must close');
    await tab('A2').click(); await expectPath('/home/a2/another');
    await page.evaluate(() => window.sftpFixture.delayList(250));
    await path.fill('/slow-old'); await path.press('Enter');
    await page.waitForFunction(() => window.sftpFixture.calls.some((c) => c.path === '/slow-old'));
    await tab('B').click(); await expectPath('/srv/b');
    await page.waitForTimeout(350);
    await expectPath('/srv/b');
    await page.evaluate(() => window.sftpFixture.delayList(0));
    await page.getByRole('button', { name: '服务器', exact: true }).click();
    assert.equal(await filesButton.isDisabled(), true);
    assert.equal(await monitorButton.isDisabled(), true);
    assert.equal(await filesButton.getAttribute('title'), '请先连接服务器');
    await page.getByText('请选择终端标签，文件面板将跟随当前终端。', { exact: true }).waitFor();
    assert.equal(await path.count(), 0, 'selected sidebar server is not a fallback connection');
    await tab('A1').click(); await expectPath('/home/a/目录 文件');
    await page.getByRole('button', { name: '关闭文件面板', exact: true }).click();
    const closedOpens = await opens();
    await tab('B').click();
    assert.equal(await dock.count(), 0); assert.equal(await opens(), closedOpens);
    assert.equal(await page.evaluate(() => window.sftpFixture.transferStatus()), 'running');
    await open(); await expectPath('/srv/b');
    await page.evaluate(() => window.sftpFixture.invalidate('/home/a/目录 文件'));
    await tab('A1').click(); await expectPath('/home/a');
    await page.getByRole('alert').filter({ hasText: '无法恢复目录' }).waitFor();

    await page.waitForFunction(() => window.sftpFixture.calls.filter((c) => c.method === 'resize' && c.sessionId === 'session-a').at(-1)?.size.cols < 100);
    const rightSize = await page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'resize' && c.sessionId === 'session-a').at(-1).size);
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/sftp-dock-right.png` });
    const beforePosition = await opens();
    await page.getByRole('button', { name: '下方', exact: true }).click();
    await page.waitForFunction((right) => {
      const size = window.sftpFixture.calls.filter((c) => c.method === 'resize' && c.sessionId === 'session-a').at(-1)?.size;
      return size && size.rows < right.rows && size.cols > right.cols;
    }, rightSize);
    assert.equal(await opens(), beforePosition, 'moving the panel must not recreate SFTP');
    await expectPath('/home/a');
    assert.equal(await page.evaluate(() => window.sftpFixture.transferStatus()), 'running');
    const splitBox = await page.locator('.workspace-split').boundingBox();
    const bottomBox = await dock.boundingBox();
    assert.ok(Math.abs(bottomBox.height / splitBox.height - 0.4) < 0.01);
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/sftp-dock-bottom.png` });
    await page.getByRole('button', { name: '中文 文件.txt', exact: true }).click({ button: 'right' });
    const menu = await page.getByRole('menu').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= 1440 && menu.y + menu.height <= 900);
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    const modal = await page.getByRole('dialog').boundingBox();
    assert.ok(Math.abs(modal.x + modal.width / 2 - 720) < 2);
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();

    // Both dock edges resize without reopening the SFTP browser.
    const grip = page.getByRole('separator', { name: '调整文件面板大小' });
    const drag = async (dx, dy, handle = grip) => {
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 5 }); await page.mouse.up();
    };
    const bottomBefore = await dock.boundingBox();
    await drag(0, -80);
    assert.ok((await dock.boundingBox()).height > bottomBefore.height + 60);
    await drag(0, 2000);
    assert.ok(Math.abs((await dock.boundingBox()).height - 8) < 1, 'bottom panel collapses to its drag edge');
    await drag(0, -180);
    assert.ok((await dock.boundingBox()).height > 170, 'bottom panel can be dragged open again');
    await grip.press('Home');
    await page.getByRole('button', { name: '右侧', exact: true }).click();
    const rightBefore = await dock.boundingBox();
    await drag(-100, 0);
    assert.ok((await dock.boundingBox()).width > rightBefore.width + 80);
    await page.waitForFunction((cols) => window.sftpFixture.calls.filter((c) => c.method === 'resize' && c.sessionId === 'session-a').at(-1)?.size.cols < cols, rightSize.cols);
    assert.equal(await opens(), beforePosition);
    await drag(2000, 0);
    assert.ok(Math.abs((await dock.boundingBox()).width - 8) < 1, 'right panel collapses to its drag edge');
    await drag(-240, 0);
    assert.ok((await dock.boundingBox()).width > 230, 'right panel can be dragged open again');
    await grip.press('Home');
    const browserGrip = page.getByRole('separator', { name: '调整本地和远程文件区域宽度' });
    await drag(-2000, 0, browserGrip);
    assert.ok((await dock.locator('.local-browser').boundingBox()).width <= 9, 'local area can collapse');
    await drag(180, 0, browserGrip);
    assert.ok((await dock.locator('.local-browser').boundingBox()).width > 170, 'local area can be dragged open again');
    await drag(2000, 0, browserGrip);
    assert.ok((await dock.locator('.sftp-browser').boundingBox()).width <= 9, 'remote area can collapse');
    await drag(-180, 0, browserGrip);
    assert.ok((await dock.locator('.sftp-browser').boundingBox()).width > 170, 'remote area can be dragged open again');
    await browserGrip.press('Home');
    await page.getByRole('button', { name: '下方', exact: true }).click();

    await page.reload(); await open(); await expectPath('/home/a');
    assert.equal(await page.locator('.workspace-split').getAttribute('data-sftp-position'), 'bottom');
    await page.evaluate(() => window.sftpFixture.disconnect('session-a'));
    await expectPath('/home/a2');
    assert.equal(await tab('A1').count(), 0);
    assert.equal(await tab('A共用').count(), 0);
    assert.equal(await monitorButton.isEnabled(), true);
    await tab('B').click(); await expectPath('/srv/b');
    await page.getByRole('button', { name: '关闭终端 B', exact: true }).click();
    await expectPath('/home/a2');

    for (const width of [900, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const collapseSidebar = page.getByRole('button', { name: '收起侧边栏', exact: true });
      if (await collapseSidebar.count()) await collapseSidebar.click();
      for (const position of ['右侧', '下方']) {
        await page.getByRole('button', { name: position, exact: true }).click();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `page overflow at ${width}/${position}`);
        const panel = await dock.boundingBox();
        const content = await page.locator('.workspace-split').boundingBox();
        if (position === '右侧') assert.ok(panel.width <= content.width * 0.5 + 1);
        const bar = await page.locator('.tabbar').boundingBox();
        assert.ok(panel.y >= bar.y + bar.height - 1, 'panel must not cover tabs');
      }
      if (screenshotDirectory && width === 390) await page.screenshot({ path: `${screenshotDirectory}/sftp-dock-narrow.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/tests/monitor-ui.html`);
    const monitor = page.getByRole('complementary', { name: '服务器监控' });
    await monitorButton.click();
    await monitor.waitFor();
    assert.equal(await monitorButton.getAttribute('aria-pressed'), 'true');
    assert.match(await monitor.locator('.panel-heading').innerText(), /监控 · 服务器 A/);
    await tab('B').click();
    await page.waitForFunction(() => document.querySelector('.monitor-panel .panel-title')?.textContent === '监控 · 服务器 B');
    assert.match(await monitor.locator('.monitor-server strong').innerText(), /服务器 B/);
    await open(); await expectPath('/srv/b');
    assert.equal(await monitor.count(), 0, 'file and monitor panels are mutually exclusive');
    assert.equal(await monitorButton.getAttribute('aria-pressed'), 'false');
    await page.keyboard.press('Control+Shift+M');
    await monitor.waitFor();
    assert.equal(await dock.count(), 0);
    await page.keyboard.press('Control+Shift+M');
    assert.equal(await monitor.count(), 0);
    await monitorButton.click();
    await page.evaluate(() => window.sftpFixture.disconnect('session-b'));
    await page.waitForFunction(() => !document.querySelector('.terminal-view[aria-label="B 终端"]'));
    assert.equal(await tab('B').count(), 0, 'disconnection closes the session tab');
    assert.equal(await tab('A2').getAttribute('aria-selected'), 'true');
    assert.equal(await filesButton.isEnabled(), true, 'another connected session stays usable');
    await page.getByRole('button', { name: '关闭监控面板', exact: true }).click();
    await page.evaluate(() => window.sftpFixture.disconnect('session-a'));
    await page.waitForFunction(() => !document.querySelector('.terminal-view[aria-label="A1 终端"]') && !document.querySelector('.terminal-view[aria-label="A共用 终端"]'));
    assert.equal(await tab('A1').count(), 0);
    assert.equal(await tab('A共用').count(), 0, 'all tabs sharing the disconnected SSH close');
    assert.equal(await tab('A2').count(), 1, 'an independent SSH to the same server stays open');
    await page.evaluate(() => window.sftpFixture.disconnect('session-a2'));
    await page.waitForFunction(() => document.querySelector('.tool-toggle[aria-label="监控"]')?.disabled);
    assert.equal(await page.getByRole('tab').count(), 0, 'disconnecting the last SSH returns to the server view');
    assert.equal(await filesButton.isDisabled(), true);
    await page.keyboard.press('Control+Shift+F');
    await page.keyboard.press('Control+Shift+M');
    assert.equal(await dock.count(), 0, 'shortcuts cannot reopen tools on a disconnected terminal');
    assert.equal(await monitor.count(), 0);
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'unified tool navigation, toggles and shortcuts, connection guards, panel server titles, terminal following, session paths, stale replies, visibility, position persistence, drag resizing, channel reuse, PTY resize, narrow layout, overlays, transfer isolation' };
  } finally { await context.close(); }
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpWorkspace(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}

