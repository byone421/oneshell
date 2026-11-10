import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkMixedUpload(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const startUpload = async (conflictExpected = true) => {
    await page.getByRole('dialog', { name: '确认上传' }).getByRole('button', { name: '开始上传' }).click();
    if (conflictExpected) {
      const dialog = page.getByRole('dialog', { name: '上传文件已存在' });
      await dialog.getByRole('combobox', { name: '冲突操作' }).selectOption('skip');
      await dialog.getByRole('checkbox', { name: '全部应用' }).check();
      await dialog.getByRole('button', { name: '确定', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
    }
  };
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.getByRole('textbox', { name: '远程路径' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '显示传输队列' }).getAttribute('aria-expanded'), 'false');
    assert.equal(await page.getByRole('separator', { name: '调整传输队列高度' }).count(), 0);
    await page.getByRole('button', { name: '显示传输队列' }).click();
    await page.getByRole('button', { name: '隐藏传输队列' }).click();
    const local = page.getByRole('listbox', { name: '本地文件列表' });
    await local.getByRole('option', { name: '项目 文件', exact: true }).waitFor();
    await page.getByRole('button', { name: '下方', exact: true }).click();
    const separator = page.getByRole('separator', { name: '调整文件面板大小' });
    const grip = await separator.boundingBox();
    await page.mouse.move(grip.x + 50, grip.y + 3); await page.mouse.down(); await page.mouse.move(grip.x + 50, grip.y - 250, { steps: 6 }); await page.mouse.up();
    assert.equal(await page.getByRole('button', { name: '上传文件夹', exact: true }).count(), 0);
    await local.getByRole('option', { name: '项目 文件', exact: true }).click();
    await local.getByRole('option', { name: 'plain.txt', exact: true }).click({ modifiers: ['Control'] });
    assert.equal(await local.getByRole('option', { selected: true }).count(), 2);
    assert.equal(await page.getByRole('textbox', { name: '本地路径' }).inputValue(), '/local');
    await page.getByRole('button', { name: '上传选中项', exact: true }).click();
    await startUpload();
    assert.equal(await page.getByRole('button', { name: '隐藏传输队列' }).getAttribute('aria-expanded'), 'true');
    await page.getByRole('button', { name: '隐藏传输队列' }).click();
    assert.equal(await page.getByRole('separator', { name: '调整传输队列高度' }).count(), 0);
    await page.getByRole('button', { name: '显示传输队列' }).click();
    await page.waitForFunction(() => window.sftpFixture.batches().length === 1);
    const batch = await page.evaluate(() => window.sftpFixture.batches()[0]);
    assert.equal(batch.sessionId, 'session-a'); assert.equal(batch.remoteDirectory, '/home/a');
    assert.equal(batch.roots.length, 2);
    const folder = batch.roots.find((r) => r.name === '项目 文件');
    const folderRow = page.locator(`[data-root-id="${folder.id}"]`);
    assert.equal(await folderRow.getByRole('progressbar', { name: '项目 文件 整体进度', exact: true }).getAttribute('value'), String(folder.progress));
    await folderRow.getByRole('button', { name: '展开 项目 文件', exact: true }).click();
    await folderRow.locator('.upload-item').first().waitFor();
    assert.equal(await folderRow.locator('.upload-item').count(), 100);
    await folderRow.getByRole('button', { name: '下一页', exact: true }).click();
    await folderRow.getByText('项目 文件/sub/100.txt', { exact: true }).waitFor();
    await folderRow.getByRole('button', { name: '下一页', exact: true }).click();
    await folderRow.getByText('项目 文件/sub/204.txt', { exact: true }).waitFor();
    assert.equal(await folderRow.locator('.upload-item').count(), 5);
    await page.evaluate(() => window.sftpFixture.staleBatch());
    assert.equal((await page.evaluate(() => window.sftpFixture.batches()[0])).roots.length, 2);

    await page.getByRole('button', { name: '关闭文件面板', exact: true }).click();
    await page.getByRole('tab', { name: 'B', exact: true }).click();
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/srv/b');
    assert.equal(await page.getByRole('textbox', { name: '本地路径' }).inputValue(), '/local');
    assert.equal(await page.evaluate((batchId) => window.sftpFixture.calls.find((call) => call.method === 'resolve:skip')?.path === batchId, batch.id), true);

    await local.getByRole('option', { name: 'plain.txt', exact: true }).click();
    await page.keyboard.press('Control+a');
    assert.equal(await local.getByRole('option', { selected: true }).count(), 3);
    await page.getByRole('button', { name: '上传选中项', exact: true }).click();
    await startUpload();
    await page.waitForFunction(() => window.sftpFixture.batches().length === 2);
    assert.equal((await page.evaluate(() => window.sftpFixture.batches()[0])).roots.length, 3);
    await local.getByRole('option', { name: '项目 文件', exact: true }).click();
    await local.getByRole('option', { name: 'plain.txt', exact: true }).click({ modifiers: ['Shift'] });
    assert.equal(await local.getByRole('option', { selected: true }).count(), 3);
    await local.getByRole('option', { name: '项目 文件', exact: true }).dragTo(page.getByRole('button', { name: '目录 文件', exact: true }));
    await startUpload();
    await page.waitForFunction(() => window.sftpFixture.batches().length === 3);
    const drop = await page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'uploadCreate').at(-1).uploadRequest);
    assert.equal(drop.sessionId, 'session-b'); assert.equal(drop.remoteDirectory, '/srv/b/目录 文件'); assert.equal(drop.localPaths.length, 3);
    await local.getByRole('option', { name: 'plain.txt', exact: true }).click();
    await local.getByRole('option', { name: 'plain.txt', exact: true }).dragTo(page.locator('.sftp-browser .file-pane-heading'));
    await startUpload(false);
    await page.waitForFunction(() => window.sftpFixture.batches().length === 4);
    const currentDrop = await page.evaluate(() => window.sftpFixture.calls.filter((c) => c.method === 'uploadCreate').at(-1).uploadRequest);
    assert.equal(currentDrop.remoteDirectory, '/srv/b'); assert.equal(currentDrop.localPaths.join('|'), '/local/plain.txt');
    await local.getByRole('option', { name: '项目 文件', exact: true }).dblclick();
    await page.waitForFunction(() => document.querySelector('input[aria-label="本地路径"]')?.value === '/local/项目 文件');
    await page.getByRole('button', { name: '本地上级目录', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="本地路径"]')?.value === '/local');
    if (screenshotDirectory) {
      const folderId = await page.locator('.upload-root').filter({ has: page.getByRole('button', { name: '展开 项目 文件', exact: true }) }).first().getAttribute('data-root-id');
      const latestFolder = page.locator(`[data-root-id="${folderId}"]`);
      await latestFolder.getByRole('button', { name: '展开 项目 文件', exact: true }).click();
      await latestFolder.locator('.upload-item').first().waitFor();
      await latestFolder.locator('.sftp-transfer-title').first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${screenshotDirectory}/sftp-mixed-upload.png` });
    }
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'mixed selection, Ctrl+A/Shift, unified upload, drag to folder/current directory, original connection, folder progress, >200 details pagination, stale snapshots, persistent conflict decisions, local navigation' };
  } finally { await context.close(); }
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkMixedUpload(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}
