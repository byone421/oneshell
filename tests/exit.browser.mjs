import assert from 'node:assert/strict';

export async function checkExit(browser, baseUrl = 'http://127.0.0.1:1420', screenshotPath) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${baseUrl}/tests/exit-ui.html`);
    const modal = page.getByRole('alertdialog');
    await modal.getByRole('heading', { name: '断开全部连接并退出？' }).waitFor();
    assert.equal(await modal.locator('li').count(), 3);
    assert.equal(await modal.getByRole('button', { name: '取消', exact: true }).evaluate((element) => element === document.activeElement), true);
    await page.evaluate(() => document.querySelector('header button').focus());
    assert.equal(await page.evaluate(() => document.activeElement.closest('[role="alertdialog"]') !== null), true, 'background focus attempts must remain inside the modal');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.closest('[role="alertdialog"]') !== null), true);
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.exitPreview.calls), []);
    await page.getByRole('button', { name: '传输中', exact: true }).click();
    await modal.getByText(/退出会中断传输并取消队列/u).waitFor();
    await modal.getByRole('button', { name: '断开全部并退出' }).click();
    await page.getByText('已完成模拟退出，预览窗口不会关闭。').waitFor();
    assert.deepEqual(await page.evaluate(() => window.exitPreview.calls), [false]);
    await page.getByRole('button', { name: '无连接', exact: true }).click();
    await page.getByText('已完成模拟退出，预览窗口不会关闭。').waitFor();
    assert.deepEqual(await page.evaluate(() => window.exitPreview.calls), [false]);
    await page.getByRole('button', { name: '查询失败', exact: true }).click();
    await modal.getByRole('alert').waitFor();
    await modal.getByRole('button', { name: '重试退出' }).click();
    await modal.getByRole('alert').waitFor();
    assert.deepEqual(await page.evaluate(() => window.exitPreview.calls), [], 'failed registry reads must never silently exit');
    await page.getByRole('button', { name: '退出超时', exact: true }).click();
    await modal.getByRole('button', { name: '断开全部并退出' }).click();
    await modal.getByRole('button', { name: '强制退出', exact: true }).waitFor({ timeout: 16000 });
    await modal.getByRole('button', { name: '强制退出', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.exitPreview.calls), [false, true]);
    await page.getByRole('button', { name: '活动连接', exact: true }).click();
    await modal.getByRole('heading', { name: '断开全部连接并退出？' }).waitFor();
    await page.getByRole('button', { name: '切换主题', exact: true }).click();
    assert.equal(await page.locator('.app-shell').getAttribute('data-theme'), 'dark');
    await page.getByRole('button', { name: '切换主题', exact: true }).click();
    if (screenshotPath) {
      await page.getByRole('button', { name: '传输中', exact: true }).click();
      await modal.getByText(/退出会中断传输并取消队列/u).waitFor();
      await page.screenshot({ path: screenshotPath, animations: 'disabled' });
    }
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'pending sessions, default cancel focus, focus containment, Escape, transfer warning, confirmed shutdown, immediate empty shutdown, failed registry retry, delayed force exit' };
  } finally { await context.close(); }
}
