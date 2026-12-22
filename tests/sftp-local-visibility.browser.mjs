import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Run against npm run dev with Playwright available through NODE_PATH or local dependencies.
export async function checkSftpLocalVisibility(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('tab', { name: 'A1', exact: true }).click();
    await page.keyboard.press('Control+Shift+F');
    const dock = page.getByRole('complementary', { name: 'SFTP 文件管理' });
    const localPane = dock.locator('.local-browser');
    const localPath = dock.getByRole('textbox', { name: '本地路径', exact: true });
    const remotePath = dock.getByRole('textbox', { name: '远程路径', exact: true });
    const localFile = dock.getByRole('option', { name: 'plain.txt', exact: true });
    const browserGrip = dock.getByRole('separator', { name: '调整本地和远程文件区域宽度' });
    await localFile.click();
    await localPath.fill('/local/unfinished');
    await remotePath.fill('/home/a/unfinished');
    await browserGrip.press('ArrowLeft');
    const opens = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'open').length);
    for (const position of ['右侧', '下方']) {
      await dock.getByRole('button', { name: position, exact: true }).click();
      const localBeforeHide = await localPane.boundingBox();
      await dock.getByRole('button', { name: '仅远程', exact: true }).click();
      assert.equal(await dock.locator('.sftp-browsers').getAttribute('data-pane-view'), 'remote');
      assert.equal(await localPane.isVisible(), false);
      assert.equal(await browserGrip.isVisible(), false);
      const browsersBox = await dock.locator('.sftp-browsers').boundingBox();
      const remoteBox = await dock.locator('.sftp-browser').boundingBox();
      assert.ok(Math.abs(remoteBox.width - browsersBox.width) < 1, 'remote files fill the available width');
      await dock.getByRole('button', { name: '仅本地', exact: true }).click();
      assert.equal(await dock.locator('.sftp-browsers').getAttribute('data-pane-view'), 'local');
      assert.equal(await localPane.isVisible(), true);
      assert.equal(await dock.locator('.sftp-browser').isVisible(), false);
      assert.equal(await browserGrip.isVisible(), false);
      const localOnlyBox = await localPane.boundingBox();
      const localOnlyBrowsersBox = await dock.locator('.sftp-browsers').boundingBox();
      assert.ok(Math.abs(localOnlyBox.width - localOnlyBrowsersBox.width) < 1, 'local files fill the available width');
      await dock.getByRole('button', { name: '全部', exact: true }).click();
      assert.equal(await dock.locator('.sftp-browsers').getAttribute('data-pane-view'), 'both');
      assert.ok(Math.abs((await localPane.boundingBox()).width - localBeforeHide.width) < 1, 'showing local files restores the split width');
      assert.equal(await browserGrip.isVisible(), true);
      assert.equal(await localPath.inputValue(), '/local/unfinished');
      assert.equal(await remotePath.inputValue(), '/home/a/unfinished');
      assert.equal(await localFile.getAttribute('aria-selected'), 'true');
    }
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'open').length), opens);
    await page.setViewportSize({ width: 390, height: 844 });
    const collapseSidebar = page.getByRole('button', { name: '收起侧边栏', exact: true });
    if (await collapseSidebar.count()) await collapseSidebar.click();
    for (const position of ['右侧', '下方']) {
      await dock.getByRole('button', { name: position, exact: true }).click();
      for (const nextView of ['仅远程', '仅本地', '全部']) {
        await dock.getByRole('button', { name: nextView, exact: true }).click();
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'three-state pane cycle, full-width single panes, preserved split and file state, connection reuse, narrow layouts' };
  } finally { await context.close(); }
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpLocalVisibility(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
