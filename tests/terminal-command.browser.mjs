import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Run against npm run dev with Playwright available through NODE_PATH or local dependencies.
export async function checkTerminalCommand(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1060, height: 760 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const input = page.getByRole('textbox', { name: '终端命令', exact: true });
  const expand = page.getByRole('button', { name: '展开命令编辑框', exact: true });
  const send = page.getByRole('button', { name: '发送', exact: true });
  const writes = () => page.evaluate(() => window.terminalFixture.writes);
  const waitWrites = (count) => page.waitForFunction((count) => window.terminalFixture.writes.length === count, count);
  try {
    await page.goto(`${baseUrl}/tests/terminal-ui.html`);
    await input.waitFor();
    await page.waitForFunction(() => !document.querySelector('.terminal-view:not([hidden]) .terminal-command textarea')?.disabled);
    const checkTerminalBounds = async () => {
      await page.waitForFunction(() => {
        const view = document.querySelector('.terminal-view:not([hidden])');
        const screen = view?.querySelector('.xterm-screen')?.getBoundingClientRect();
        const container = view?.querySelector('.xterm-container')?.getBoundingClientRect();
        const command = view?.querySelector('.terminal-command')?.getBoundingClientRect();
        return screen && container && command && screen.height > 0 && screen.bottom <= container.bottom + 1 && command.top - screen.bottom >= 7;
      });
    };
    await checkTerminalBounds();
    await input.fill('  printf "中文✅"  ');
    await input.press('Enter');
    await waitWrites(1);
    const [first] = await writes();
    assert.equal(first.sessionId, 'fixture-b');
    assert.equal(first.text, '  printf "中文✅"  \r', 'preserve command text and append one terminal Enter');
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);

    await expand.click();
    await input.fill('echo first');
    await input.press('End');
    await input.press('Enter');
    await input.type('echo second');
    assert.equal(await input.inputValue(), 'echo first\necho second', 'Enter inserts a newline in expanded mode');
    await input.press('Control+Enter');
    await waitWrites(2);
    assert.equal((await writes())[1].text, 'echo first\necho second\r', 'expanded commands send all lines in one write');
    assert.equal(await input.inputValue(), '');
    await page.getByRole('button', { name: '收起命令编辑框', exact: true }).click();

    const oversized = 'x'.repeat(262144);
    await input.fill(oversized); await send.click();
    await page.getByRole('alert').filter({ hasText: '本次输入未发送' }).waitFor();
    assert.equal(await input.inputValue(), oversized, 'rejected input keeps the draft');
    assert.equal((await writes()).length, 2);

    await input.fill('   ');
    assert.equal(await send.isDisabled(), true);
    await input.press('Enter');
    assert.equal((await writes()).length, 2, 'blank commands do not send');
    await input.fill('echo 草稿B');
    await page.getByRole('button', { name: '测试 A', exact: true }).click();
    assert.equal(await input.inputValue(), '', 'each terminal keeps its own draft');
    await input.fill('echo 中文');
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    assert.equal(await input.inputValue(), 'echo 中文');
    assert.equal((await writes()).length, 2, 'IME confirmation must not execute a command');
    await send.click();
    await waitWrites(3);
    const second = (await writes())[2];
    assert.equal(second.sessionId, 'fixture-a');
    assert.equal(second.text, 'echo 中文\r');
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);

    await page.evaluate(() => window.terminalFixture.openShared());
    await page.getByRole('region', { name: '测试 A 共用 终端', exact: true }).waitFor();
    await input.fill('pwd'); await input.press('Enter');
    await waitWrites(4);
    const shared = (await writes())[3];
    assert.equal(shared.sessionId, second.sessionId);
    assert.notEqual(shared.channelId, second.channelId, 'shared SSH commands only reach the current terminal channel');
    await page.getByRole('button', { name: '测试 B', exact: true }).click();
    assert.equal(await input.inputValue(), 'echo 草稿B');
    await page.evaluate(() => window.terminalFixture.closeShell());
    await page.waitForFunction(() => document.querySelector('.terminal-view:not([hidden]) .terminal-command textarea')?.disabled);
    assert.equal(await send.isDisabled(), true);
    assert.equal((await writes()).length, 4, 'closed shells cannot receive commands');

    await page.getByRole('button', { name: '测试 A', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 760 });
    await checkTerminalBounds();
    await page.setViewportSize({ width: 1060, height: 410 });
    await checkTerminalBounds();
    await page.setViewportSize({ width: 390, height: 760 });
    const box = await page.locator('.terminal-view:not([hidden]) .terminal-command').boundingBox();
    const inputBox = await input.boundingBox();
    const sendBox = await send.boundingBox();
    assert.ok(inputBox.width > 100 && sendBox.x + sendBox.width <= box.x + box.width + 1, 'input and send button fit narrow windows');
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'Enter/click send, UTF-8, whitespace, IME, per-tab drafts, channel isolation, closed shell, narrow layout' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkTerminalCommand(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
