import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpEdit(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const rightClick = async (name) => page.getByRole('button', { name, exact: true }).click({ button: 'right' });
  const menu = page.getByRole('menu');
  const editDialog = page.getByRole('dialog', { name: /编辑 ·/u });
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('button', { name: '文件', exact: true }).click();

    await rightClick('中文 文件.txt');
    await menu.getByRole('menuitem', { name: '更改权限', exact: true }).click();
    let permissions = page.getByRole('dialog', { name: '更改权限' });
    const ownerExecute = permissions.getByRole('checkbox', { name: '执行' }).first();
    assert.equal(await ownerExecute.isChecked(), false);
    await ownerExecute.check();
    assert.equal(await permissions.getByRole('textbox', { name: '八进制权限' }).inputValue(), '744');
    await ownerExecute.uncheck();
    await permissions.getByRole('textbox', { name: '八进制权限' }).fill('750');
    await permissions.getByRole('button', { name: '确定', exact: true }).click();
    await permissions.waitFor({ state: 'detached' });
    let chmod = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'changePermissions').at(-1));
    assert.equal(chmod.permissions, 0o750);
    assert.equal(chmod.recursive, false);

    await rightClick('目录 文件');
    await menu.getByRole('menuitem', { name: '更改权限', exact: true }).click();
    permissions = page.getByRole('dialog', { name: '更改权限' });
    await permissions.getByRole('textbox', { name: '八进制权限' }).fill('775');
    await permissions.getByRole('checkbox', { name: '包括子目录' }).check();
    await permissions.getByRole('button', { name: '确定', exact: true }).click();
    await permissions.waitFor({ state: 'detached' });
    chmod = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'changePermissions').at(-1));
    assert.equal(chmod.permissions, 0o775);
    assert.equal(chmod.recursive, true);

    await rightClick('中文 文件.txt');
    await menu.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await editDialog.waitFor();
    const textarea = editDialog.getByRole('textbox', { name: '文件内容' });
    assert.equal(await textarea.inputValue(), 'hello\nworld');
    await textarea.fill('hello\nupdated');
    await editDialog.getByRole('button', { name: '保存', exact: true }).click();
    await editDialog.waitFor({ state: 'detached' });
    let save = await page.evaluate(() => window.sftpFixture.calls.filter((call) => call.method === 'editSave').at(-1));
    assert.equal(save.content, 'hello\r\nupdated', 'preserve the source line ending');
    assert.equal(save.expectedFingerprint, 'original-version');

    await page.evaluate(() => window.sftpFixture.conflictNextSave('inline'));
    await rightClick('中文 文件.txt');
    await menu.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await editDialog.waitFor();
    await editDialog.getByRole('textbox', { name: '文件内容' }).fill('local draft');
    await editDialog.getByRole('button', { name: '保存', exact: true }).click();
    await editDialog.getByText(/远程文件已被其他人修改/u).waitFor();
    await editDialog.getByRole('button', { name: '覆盖保存', exact: true }).click();
    await editDialog.waitFor({ state: 'detached' });

    await rightClick('large.txt');
    await menu.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    const fallback = page.getByRole('dialog', { name: '无法使用内置编辑器' });
    await fallback.waitFor();
    await fallback.getByRole('button', { name: '使用系统编辑器' }).click();
    const external = page.getByRole('dialog', { name: /系统编辑 · large.txt/u });
    await external.waitFor();
    assert.ok(await page.evaluate(() => window.sftpFixture.calls.some((call) => call.method === 'externalEditOpen' && call.path?.endsWith('/large.txt'))));
    await page.evaluate(() => window.sftpFixture.conflictNextSave('external'));
    await external.getByRole('button', { name: '上传保存', exact: true }).click();
    await external.getByText(/远程文件已被其他人修改/u).waitFor();
    await external.getByRole('button', { name: '覆盖保存', exact: true }).click();
    await external.waitFor({ state: 'detached' });

    await rightClick('binary.bin');
    await menu.getByRole('menuitem', { name: '内置编辑', exact: true }).click();
    await fallback.waitFor();
    await fallback.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'both context menu modes, inline text editing, CRLF preservation, 2 MiB fallback, binary fallback, remote conflict and explicit overwrite' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpEdit(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
