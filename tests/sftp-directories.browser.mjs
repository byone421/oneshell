import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpDirectories(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const expectPaths = (local, remote) => page.waitForFunction(({ local, remote }) =>
    document.querySelector('input[aria-label="本地路径"]')?.value === local &&
    document.querySelector('input[aria-label="远程路径"]')?.value === remote, { local, remote });
  const configure = async (serverId, local, remote) => {
    await page.locator('.top-settings').click();
    await page.getByRole('combobox', { name: 'SFTP 目录设置服务器' }).selectOption(serverId);
    await page.getByRole('button', { name: '设置目录', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑服务器' });
    await dialog.getByLabel('SFTP 本地初始目录').fill(local);
    await dialog.getByLabel('SFTP 远程初始目录').fill(remote);
    await dialog.getByRole('button', { name: '保存服务器', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'A1', exact: true }).click();
  };
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await configure('a', '/local/中文 目录', '/srv/中文 目录');
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expectPaths('/local/中文 目录', '/srv/中文 目录');
    const local = page.getByRole('textbox', { name: '本地路径', exact: true });
    const remote = page.getByRole('textbox', { name: '远程路径', exact: true });
    await local.fill('/local/browsed'); await local.press('Enter');
    await remote.fill('/srv/browsed'); await remote.press('Enter');
    await expectPaths('/local/browsed', '/srv/browsed');
    await page.getByRole('button', { name: '关闭文件面板', exact: true }).click();
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expectPaths('/local/browsed', '/srv/browsed');
    await page.getByRole('tab', { name: 'B', exact: true }).click();
    await expectPaths('/local', '/srv/b');
    await page.getByRole('tab', { name: 'A2', exact: true }).click();
    await expectPaths('/local/中文 目录', '/srv/中文 目录');

    await page.evaluate(() => {
      window.sftpFixture.invalidate('/missing/local');
      window.sftpFixture.invalidate('/missing/remote');
      window.sftpFixture.invalidate('relative');
    });
    await configure('a', '/missing/local', '/missing/remote');
    await expectPaths('/local', '/home/a');
    await configure('a', 'relative', 'relative');
    await expectPaths('/local', '/home/a');
    await configure('a', '', '');
    await expectPaths('/local', '/home/a');

    await page.locator('.top-settings').click();
    await page.getByRole('button', { name: '设置目录', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑服务器' });
    assert.equal(await dialog.getByLabel('SFTP 本地初始目录').inputValue(), '');
    assert.equal(await dialog.getByLabel('SFTP 远程初始目录').inputValue(), '');
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'server settings, configured directories, Unicode paths, reopening, session switching, invalid/missing fallback, clearing settings' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpDirectories(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
