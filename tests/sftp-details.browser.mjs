import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpDetails(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('button', { name: 'SFTP', exact: true }).first().click();
    await page.getByRole('button', { name: '下方', exact: true }).click();
    const panelGrip = page.getByRole('separator', { name: '调整文件面板大小' });
    for (let i = 0; i < 14; i++) await panelGrip.press('ArrowUp');
    const local = page.getByRole('listbox', { name: '本地文件列表' });
    const plain = local.getByRole('option', { name: 'plain.txt', exact: true });
    const checkbox = plain.getByRole('checkbox');
    await plain.click(); assert.equal(await checkbox.isChecked(), true);
    await plain.click(); assert.equal(await checkbox.isChecked(), false);
    await checkbox.check(); assert.equal(await plain.getAttribute('aria-selected'), 'true');
    await local.getByRole('option', { name: '项目 文件', exact: true }).click();
    assert.equal(await local.getByRole('option', { selected: true }).count(), 2);
    await page.getByRole('button', { name: '全选', exact: true }).click();
    assert.equal(await local.getByRole('option', { selected: true }).count(), 3);
    await page.getByRole('button', { name: '上传选中项', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sftpFixture.batches().length), 0);
    await page.getByRole('button', { name: '上传选中项', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '否', exact: true }).click();
    await page.waitForFunction(() => window.sftpFixture.batches().length === 1);
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'uploadCreate').at(-1).uploadRequest.overwrite), false);
    assert.equal(await page.evaluate(() => window.sftpFixture.batches()[0].roots.find((root) => root.name === '项目 文件').conflicts), 1);
    await page.getByRole('button', { name: '上传选中项', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '是', exact: true }).click();
    await page.waitForFunction(() => window.sftpFixture.batches().length === 2);
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'uploadCreate').at(-1).uploadRequest.overwrite), true);

    assert.deepEqual(await page.locator('.sftp-permissions').allTextContents(), ['drwxr-xr-x', '-rw-r--r--', '-rw-r--r--']);
    const remote = page.getByRole('button', { name: '中文 文件.txt', exact: true });
    const remoteCheckbox = page.getByRole('checkbox', { name: '选择 中文 文件.txt', exact: true });
    await remote.click(); assert.equal(await remoteCheckbox.isChecked(), true);
    await remote.click(); assert.equal(await remoteCheckbox.isChecked(), false);
    await remote.click();
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click();
    assert.equal(await page.locator('.sftp-files input:checked').count(), 2);
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').length), 0);
    await page.getByRole('button', { name: '下载选中文件', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '否', exact: true }).click();
    const queue = page.getByRole('region', { name: '传输队列' });
    const conflicts = queue.locator('.sftp-transfer:not(.upload-root)').filter({ hasText: '待确认覆盖' });
    await page.waitForFunction(() => document.querySelectorAll('.sftp-transfer:not(.upload-root) .upload-conflicts').length === 2);
    assert.equal(await conflicts.count(), 2);
    const firstRequests = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').map((call) => call.request));
    assert.deepEqual(firstRequests.map((request) => request.localPath), ['/local/中文 文件.txt', '/local/notes.txt']);
    assert.ok(firstRequests.every((request) => request.sessionId === 'session-a' && !request.overwrite));

    const queueGrip = page.getByRole('separator', { name: '调整传输队列高度' });
    const before = await queue.boundingBox();
    const grip = await queueGrip.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2, grip.y - 80, { steps: 5 }); await page.mouse.up();
    assert.ok((await queue.boundingBox()).height > before.height + 60);
    await queueGrip.press('Home'); assert.equal(await queueGrip.getAttribute('aria-valuenow'), '35');
    await queueGrip.press('ArrowUp'); assert.equal(await queueGrip.getAttribute('aria-valuenow'), '40');
    await page.getByRole('tab', { name: 'B', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/srv/b');
    assert.equal(await queueGrip.getAttribute('aria-valuenow'), '40');
    assert.equal(await conflicts.count(), 2);
    const localPath = page.getByRole('textbox', { name: '本地路径' });
    await localPath.fill('/local/other'); await localPath.press('Enter');
    await page.waitForFunction(() => window.sftpFixture.calls.some((call) => call.method === 'localList' && call.path === '/local/other'));
    await conflicts.filter({ hasText: '中文 文件.txt' }).getByRole('button', { name: '确认覆盖', exact: true }).click();
    await conflicts.filter({ hasText: 'notes.txt' }).getByRole('button', { name: '跳过', exact: true }).click();
    assert.equal(await conflicts.count(), 0);
    const confirmed = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').at(-1).request);
    assert.equal(confirmed.sessionId, 'session-a'); assert.equal(confirmed.localPath, '/local/中文 文件.txt'); assert.equal(confirmed.overwrite, true);
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click();
    await page.getByRole('button', { name: '下载选中文件', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '是', exact: true }).click();
    await page.waitForFunction(() => window.sftpFixture.calls.filter((call) => call.method === 'start').length === 4);
    const authorized = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').at(-1).request);
    assert.equal(authorized.sessionId, 'session-b'); assert.equal(authorized.localPath, '/local/other/notes.txt'); assert.equal(authorized.overwrite, true);
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'checkboxes, repeated row selection, select all, upload/download overwrite policies, multiple downloads to local directory, persistent conflict queue, original session/path, symbolic permissions, queue drag and keyboard resize' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpDetails(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
