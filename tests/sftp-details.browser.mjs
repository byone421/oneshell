import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpDetails(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const conflict = (direction) => page.getByRole('dialog', { name: `${direction}文件已存在`, exact: true });
  const resolve = async (direction, action, all = false) => {
    const dialog = conflict(direction);
    await dialog.getByRole('combobox', { name: '冲突操作' }).selectOption(action);
    if (all) await dialog.getByRole('checkbox', { name: '全部应用' }).check();
    await dialog.getByRole('button', { name: '确定', exact: true }).click();
  };
  const download = async () => {
    await page.getByRole('button', { name: '中文 文件.txt', exact: true }).click();
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click();
    await page.getByRole('button', { name: '下载选中文件', exact: true }).click();
    await page.getByRole('dialog', { name: '确认下载' }).getByRole('button', { name: '开始下载' }).click();
    await conflict('下载').waitFor();
  };
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.getByRole('button', { name: '下方', exact: true }).click();
    const grip = page.getByRole('separator', { name: '调整文件面板大小' });
    for (let i = 0; i < 12; i++) await grip.press('ArrowUp');
    const local = page.getByRole('listbox', { name: '本地文件列表' });
    await local.getByRole('option', { name: 'plain.txt', exact: true }).click();
    await page.getByRole('button', { name: '上传选中项' }).click();
    await page.getByRole('dialog', { name: '确认上传' }).getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sftpFixture.batches().length), 0);
    await download();
    assert.equal(await conflict('下载').locator('.conflict-file').count(), 2);
    assert.match(await conflict('下载').innerText(), /1.0 MiB/);
    assert.equal(await conflict('下载').getByRole('combobox').locator('option').count(), 4);
    await conflict('下载').getByRole('combobox').selectOption('rename');
    await conflict('下载').getByRole('textbox', { name: '新文件名' }).fill('../bad');
    await conflict('下载').getByRole('button', { name: '确定', exact: true }).click();
    await conflict('下载').getByRole('alert').waitFor();
    await conflict('下载').getByRole('textbox', { name: '新文件名' }).fill('新名称.txt');
    await conflict('下载').getByRole('button', { name: '确定', exact: true }).click();
    await page.waitForFunction(() => window.sftpFixture.calls.some((call) => call.request?.localPath === '/local/新名称.txt'));
    await resolve('下载', 'skip');
    await conflict('下载').waitFor({ state: 'detached' });
    for (const action of ['overwrite', 'resume', 'rename', 'skip']) {
      await page.reload();
      await page.getByRole('button', { name: '文件', exact: true }).click();
      await download();
      if (screenshotDirectory && action === 'overwrite') {
        await conflict('下载').evaluate((element) => Promise.all(element.parentElement.getAnimations({ subtree: true }).map((animation) => animation.finished)));
        assert.equal(await conflict('下载').evaluate((element) => getComputedStyle(element).opacity), '1');
        await page.screenshot({ path: `${screenshotDirectory}/sftp-download-conflict.png`, animations: 'disabled' });
      }
      await resolve('下载', action, true);
      await conflict('下载').waitFor({ state: 'detached' });
      const requests = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').map((call) => call.request));
      assert.equal(requests.length, action === 'skip' ? 2 : 4);
      if (action === 'resume') assert.ok(requests.slice(2).every((request) => request.resume));
      if (action === 'overwrite') assert.ok(requests.slice(2).every((request) => request.overwrite));
      if (action === 'rename') assert.ok(requests.slice(2).every((request) => request.localPath.includes('(1)')));
      assert.ok(requests.every((request) => request.sessionId === 'session-a'));
    }
    for (const action of ['overwrite', 'resume', 'rename', 'skip']) {
      await page.reload();
      await page.getByRole('button', { name: '文件', exact: true }).click();
      await local.getByRole('option', { name: '项目 文件', exact: true }).click();
      await page.getByRole('button', { name: '上传选中项' }).click();
      await page.getByRole('dialog', { name: '确认上传' }).getByRole('button', { name: '开始上传' }).click();
      await conflict('上传').waitFor();
      if (screenshotDirectory && action === 'overwrite') {
        await conflict('上传').evaluate((element) => Promise.all(element.parentElement.getAnimations({ subtree: true }).map((animation) => animation.finished)));
        await page.screenshot({ path: `${screenshotDirectory}/sftp-upload-conflict.png`, animations: 'disabled' });
      }
      await resolve('上传', action, true);
      await conflict('上传').waitFor({ state: 'detached' });
      assert.ok(await page.evaluate((action) => window.sftpFixture.calls.some((call) => call.method === `resolve:${action}`), action));
    }
    await page.reload(); await page.getByRole('button', { name: '文件', exact: true }).click(); await download();
    await conflict('下载').getByRole('button', { name: '取消本批次', exact: true }).click();
    await conflict('下载').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').length), 2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload(); await page.getByRole('button', { name: '文件', exact: true }).click(); await download();
    const box = await conflict('下载').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844);
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'source/target metadata, upload/download overwrite/skip/resume/rename, invalid names, batch scope, cancellation, mobile dialog' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpDetails(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}
