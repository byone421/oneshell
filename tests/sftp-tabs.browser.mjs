import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpTabs(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const local = page.getByRole('tablist', { name: '本地目录页签' });
  const remote = page.getByRole('tablist', { name: '远程目录页签' });
  const expectPaths = (local, remote) => page.waitForFunction(({ local, remote }) =>
    document.querySelector('input[aria-label="本地路径"]')?.value === local &&
    document.querySelector('input[aria-label="远程路径"]')?.value === remote &&
    !document.querySelector('[aria-busy="true"]'), { local, remote });
  const terminal = (name) => page.getByRole('tab', { name, exact: true });
  const navigate = async (label, value) => { const path = page.getByRole('textbox', { name: label, exact: true }); await path.fill(value); await path.press('Enter'); };
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await terminal('A1').click();
    await page.getByRole('button', { name: '文件', exact: true }).click();
    // The fixture matches Rust Option<String> serialization: both initial directories are null.
    // Opening the panel used to crash DirectoryTabs before directory replies could arrive.
    await expectPaths('/local', '/home/a');
    assert.deepEqual(errors, [], 'null initial directories must not crash the file panel');
    assert.equal(await page.getByRole('combobox', { name: '本地位置' }).count(), 0);
    for (const pane of ['.local-browser', '.sftp-browser']) {
      const heading = page.locator(`${pane} .file-pane-heading`);
      assert.equal(await heading.getByRole('tablist').count(), 1, 'folder tabs share the pane heading');
      const headingBox = await heading.boundingBox();
      const tabsBox = await heading.getByRole('tablist').boundingBox();
      assert.ok(tabsBox.y >= headingBox.y && tabsBox.y + tabsBox.height <= headingBox.y + headingBox.height + 1);
      assert.ok(headingBox.height <= 40, 'heading and tabs occupy only one row');
    }
    assert.equal(await local.getByRole('tab').count(), 1);
    assert.equal(await remote.getByRole('tab').count(), 1);
    assert.equal(await page.getByRole('button', { name: '关闭远程页签 /home/a', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '新建远程页签', exact: true }).click();
    await expectPaths('/local', '/home/a');
    const opens = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'open').length);
    await navigate('远程路径', '/srv/logs'); await expectPaths('/local', '/srv/logs');
    await local.getByRole('tab', { name: 'local', exact: true }).click();
    assert.equal(await remote.getByRole('tab').count(), 2);
    await page.getByRole('option', { name: '项目 文件', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在新页签打开', exact: true }).click();
    await expectPaths('/local/项目 文件', '/srv/logs');
    assert.equal(await local.getByRole('tab').count(), 2);
    await page.getByRole('button', { name: '目录 文件', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在新页签打开', exact: true }).click();
    await expectPaths('/local/项目 文件', '/srv/logs/目录 文件');
    await page.getByRole('button', { name: '目录 文件', exact: true }).dblclick();
    await expectPaths('/local/项目 文件', '/srv/logs/目录 文件/目录 文件');
    assert.equal(await remote.getByRole('tab').count(), 3, 'double click stays in the same tab');
    await remote.getByRole('tab', { name: 'a', exact: true }).click();
    await expectPaths('/local/项目 文件', '/home/a');
    await page.getByRole('checkbox', { name: '选择 notes.txt', exact: true }).check();
    await page.getByRole('textbox', { name: '远程路径', exact: true }).fill('/unfinished-input');
    await remote.getByRole('tab', { name: 'logs', exact: true }).click();
    await expectPaths('/local/项目 文件', '/srv/logs');
    await remote.getByRole('tab', { name: 'a', exact: true }).click();
    await expectPaths('/local/项目 文件', '/unfinished-input');
    assert.equal(await page.getByRole('checkbox', { name: '选择 notes.txt', exact: true }).isChecked(), true);
    await remote.getByRole('tab', { name: 'a', exact: true }).press('ArrowRight');
    await expectPaths('/local/项目 文件', '/srv/logs');
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'open').length), opens, 'folder tabs reuse a browser');
    await page.getByRole('button', { name: '关闭远程页签 /srv/logs', exact: true }).click();
    await expectPaths('/local/项目 文件', '/srv/logs/目录 文件/目录 文件');
    await page.getByRole('button', { name: '关闭远程页签 /srv/logs/目录 文件/目录 文件', exact: true }).click();
    await expectPaths('/local/项目 文件', '/unfinished-input');

    await terminal('B').click(); await expectPaths('/local', '/srv/b');
    await terminal('A1').click(); await expectPaths('/local/项目 文件', '/unfinished-input');
    await terminal('A共用').click(); await expectPaths('/local/项目 文件', '/unfinished-input');
    await page.getByRole('button', { name: '关闭文件面板', exact: true }).click();
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expectPaths('/local/项目 文件', '/unfinished-input');

    // Even programmatic background clicks must not switch directory tabs during edits.
    await page.getByRole('option', { name: 'plain.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await page.getByRole('dialog', { name: '编辑 · plain.txt' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '新建本地页签', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '新建远程页签', exact: true }).isDisabled(), true);
    await page.getByRole('dialog', { name: '编辑 · plain.txt' }).getByRole('button', { name: '取消', exact: true }).click();

    // Switching away from an in-flight navigation never applies its reply to another tab.
    await page.getByRole('button', { name: '新建远程页签', exact: true }).click();
    await expectPaths('/local/项目 文件', '/home/a');
    await page.evaluate(() => window.sftpFixture.delayList(150));
    await navigate('远程路径', '/slow-tab');
    await remote.getByRole('tab').first().click();
    await expectPaths('/local/项目 文件', '/unfinished-input');
    await page.evaluate(() => window.sftpFixture.delayList(0));
    await remote.getByRole('tab').last().click();
    await expectPaths('/local/项目 文件', '/slow-tab');
    // Path input draft remains, but the cancelled request did not change the remembered directory.
    assert.equal(await remote.getByRole('tab').last().getAttribute('title'), '/home/a');
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await expectPaths('/local/项目 文件', '/home/a');
    await page.evaluate(() => window.sftpFixture.invalidate('/missing-tab'));
    await navigate('远程路径', '/missing-tab');
    await page.getByRole('alert').filter({ hasText: 'directory removed' }).waitFor();
    assert.equal(await remote.getByRole('tab').last().getAttribute('title'), '/home/a');

    // Submitted downloads keep their original local destination after tabs change.
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '下载', exact: true }).click();
    await page.getByRole('dialog', { name: '确认下载' }).getByRole('button', { name: '开始下载' }).click();
    await page.getByRole('dialog', { name: '下载文件已存在' }).getByRole('button', { name: '确定', exact: true }).click();
    await page.getByRole('dialog', { name: '下载文件已存在' }).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '新建本地页签', exact: true }).click();
    await navigate('本地路径', '/different-destination');
    assert.equal(await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'start').at(-1).request.localPath), '/local/项目 文件/notes.txt');
    await page.getByRole('button', { name: '下方', exact: true }).click();
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/sftp-directory-tabs.png` });
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'independent tabs, duplicate/add/right-click/double-click, keyboard, state restore, session isolation, modal locks, stale replies, failed navigation, fixed transfer destination' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpTabs(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}
