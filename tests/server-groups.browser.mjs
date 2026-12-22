import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkServerGroups(browser, baseUrl = 'http://127.0.0.1:1420', screenshotDirectory) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const settings = page.getByRole('region', { name: '服务器分组管理' });
  const sidebarGroup = (name) => page.locator('.group-heading').filter({ hasText: name });
  try {
    await page.goto(baseUrl);
    await sidebarGroup('生产环境').waitFor();
    await page.locator('.sidebar-tools').getByRole('button', { name: '添加服务器', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '添加服务器' });
    assert.equal(await dialog.locator('.server-dialog-grid').first().locator(':scope > :first-child').getByLabel('分组', { exact: true }).count(), 1);
    const port = dialog.getByRole('textbox', { name: 'SSH 端口', exact: true });
    assert.equal(await port.inputValue(), '22');
    await port.fill('');
    assert.equal(await port.inputValue(), '');
    await port.fill('2222');
    const testButton = dialog.getByRole('button', { name: '测试连接', exact: true });
    assert.equal(await testButton.locator('svg').evaluate((icon) => getComputedStyle(icon).animationName), 'none');
    await testButton.click();
    const testError = dialog.locator('.server-dialog-footer').getByRole('alert');
    await testError.filter({ hasText: '测试连接需要桌面版 OneShell。' }).waitFor();
    assert.equal(await testError.evaluate((element) => element.getBoundingClientRect().right <= element.closest('footer').querySelector('.server-test-button').getBoundingClientRect().left), true);
    assert.equal(await testButton.locator('svg').evaluate((icon) => getComputedStyle(icon).animationName), 'none');
    await dialog.getByRole('textbox', { name: '服务器名称', exact: true }).fill('分组功能测试服务器');
    await testError.waitFor({ state: 'detached' });
    await dialog.getByRole('textbox', { name: '主机地址', exact: true }).fill('test.example.com');
    await dialog.getByRole('textbox', { name: '用户名', exact: true }).fill('tester');
    assert.equal(await dialog.getByLabel('分组', { exact: true }).inputValue(), '');
    await dialog.getByRole('button', { name: '新建分组', exact: true }).click();
    const groupDialog = page.getByRole('dialog', { name: '新建分组', exact: true });
    const editor = groupDialog.getByRole('group', { name: '新建分组', exact: true });
    assert.equal(await groupDialog.evaluate((element) => element.matches(':modal')), true);
    assert.equal(await groupDialog.evaluate((element) => element.closest('form, fieldset')), null);
    assert.equal(await editor.getByLabel('分组名称', { exact: true }).isEnabled(), true);
    assert.equal(await editor.getByLabel('分组名称', { exact: true }).evaluate((input) => input === document.activeElement), true);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await groupDialog.waitFor({ state: 'detached' });
    assert.equal(await dialog.getByLabel('分组', { exact: true }).inputValue(), '');
    await dialog.getByRole('button', { name: '新建分组', exact: true }).click();
    await page.keyboard.press('Escape');
    await groupDialog.waitFor({ state: 'detached' });
    await dialog.getByRole('button', { name: '新建分组', exact: true }).click();
    await editor.getByLabel('分组名称', { exact: true }).fill('输入法确认测试');
    await editor.getByLabel('分组名称', { exact: true }).dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await editor.count(), 1, 'IME composition Enter must not save or close the editor');
    assert.equal(await sidebarGroup('输入法确认测试').count(), 0);
    await editor.getByLabel('分组名称', { exact: true }).fill('生产环境');
    await editor.getByRole('button', { name: '保存分组', exact: true }).click();
    await editor.getByRole('alert').filter({ hasText: '分组名称已存在' }).waitFor();
    await editor.getByLabel('分组名称', { exact: true }).fill('测试环境');
    await editor.getByRole('button', { name: '紫色', exact: true }).click();
    assert.equal(await editor.getByRole('button', { name: '紫色', exact: true }).getAttribute('aria-pressed'), 'true');
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/server-group-create.png` });
    await editor.getByRole('button', { name: '保存分组', exact: true }).click();
    await editor.waitFor({ state: 'detached' });
    const groupId = await dialog.getByLabel('分组', { exact: true }).inputValue();
    assert.ok(groupId);
    assert.equal(await dialog.getByLabel('分组', { exact: true }).locator('option:checked').innerText(), '测试环境');
    assert.equal(await dialog.getByRole('textbox', { name: '服务器名称', exact: true }).inputValue(), '分组功能测试服务器');
    assert.equal(await port.inputValue(), '2222');
    for (const invalidPort of ['0', '65536']) {
      await port.fill(invalidPort);
      await dialog.getByRole('button', { name: '保存服务器', exact: true }).click();
      await dialog.getByRole('alert').filter({ hasText: 'SSH 端口必须是 1 到 65535 之间的整数。' }).waitFor();
      assert.equal(await dialog.count(), 1);
    }
    await port.fill('2222');
    await dialog.getByRole('button', { name: '保存服务器', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await sidebarGroup('测试环境').waitFor();
    assert.equal(await sidebarGroup('测试环境').locator('.group-color-dot').evaluate((dot) => getComputedStyle(dot).backgroundColor), 'rgb(168, 85, 247)');
    assert.equal(await sidebarGroup('测试环境').locator('.group-color-dot').evaluate((dot) => dot.getBoundingClientRect().width), 8);
    assert.equal(await sidebarGroup('测试环境').locator('.group-count').innerText(), '1');

    await page.locator('.secondary-nav').getByRole('button', { name: '设置', exact: true }).click();
    await settings.getByRole('button', { name: '编辑 测试环境', exact: true }).click();
    const edit = settings.getByRole('group', { name: '编辑分组', exact: true });
    await edit.getByLabel('分组名称', { exact: true }).fill('预发布环境');
    await edit.getByRole('button', { name: '红色', exact: true }).click();
    await edit.getByRole('button', { name: '保存分组', exact: true }).click();
    await edit.waitFor({ state: 'detached' });
    assert.equal(await sidebarGroup('预发布环境').locator('.group-color-dot').evaluate((dot) => getComputedStyle(dot).backgroundColor), 'rgb(239, 68, 68)');
    await settings.getByRole('button', { name: '新增分组', exact: true }).click();
    assert.equal(await page.getByRole('dialog', { name: '新建分组', exact: true }).evaluate((element) => element.matches(':modal')), true);
    const create = settings.getByRole('group', { name: '新建分组', exact: true });
    await create.getByLabel('分组名称', { exact: true }).fill('自定义颜色');
    await create.getByLabel('自定义分组颜色', { exact: true }).evaluate((input) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '#123456'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await create.getByRole('button', { name: '保存分组', exact: true }).click();
    await create.waitFor({ state: 'detached' });
    assert.equal(await sidebarGroup('自定义颜色').locator('.group-color-dot').evaluate((dot) => getComputedStyle(dot).backgroundColor), 'rgb(18, 52, 86)');
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/server-group-settings.png` });

    await settings.getByRole('button', { name: '删除 预发布环境', exact: true }).click();
    const confirm = settings.getByRole('group', { name: '删除 预发布环境', exact: true });
    assert.match(await confirm.innerText(), /1 台服务器.*连接和凭据会保留/);
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await sidebarGroup('预发布环境').count(), 1);
    await settings.getByRole('button', { name: '删除 预发布环境', exact: true }).click();
    await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
    await sidebarGroup('预发布环境').waitFor({ state: 'detached' });
    assert.equal(await sidebarGroup('未分组').locator('.group-count').innerText(), '1');
    await page.locator('.group').filter({ has: sidebarGroup('未分组') }).getByText('分组功能测试服务器', { exact: true }).waitFor();
    assert.equal(await settings.getByRole('button', { name: '删除 未分组', exact: true }).count(), 0);

    await page.setViewportSize({ width: 390, height: 844 });
    const collapse = page.getByRole('button', { name: '收起侧边栏', exact: true });
    if (await collapse.count()) await collapse.click();
    await settings.getByRole('button', { name: '新增分组', exact: true }).click();
    const narrow = settings.getByRole('group', { name: '新建分组', exact: true });
    await narrow.getByLabel('分组名称', { exact: true }).fill('窄屏颜色检查');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/server-group-narrow.png` });
    await narrow.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'modal group creation, cancel and Escape, editable focused input, group first, text port and range validation, duplicate validation, auto-selection, form retention, preset/custom colors, sidebar dots, settings editing, deletion confirmation, server retention, narrow layout' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkServerGroups(browser, process.env.ONESHELL_TEST_URL, process.env.ONESHELL_SCREENSHOTS)); }
  finally { await browser.close(); }
}
