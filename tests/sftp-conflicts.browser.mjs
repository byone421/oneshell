import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export async function checkSftpConflicts(browser, baseUrl = 'http://127.0.0.1:1420') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${baseUrl}/tests/sftp-ui.html`);
    await page.getByRole('button', { name: '文件', exact: true }).click();
    await page.getByRole('textbox', { name: '远程路径' }).waitFor();
    await page.evaluate(async () => {
      const { useUploadStore } = await import('/src/presentation/stores/upload-store.ts');
      const { uploadGateway } = await import('/src/infrastructure/api/upload-api.ts');
      const root = (id, conflicts) => ({ id, name: id, isDirectory: true, conflicts, status: conflicts ? 'awaitingConfirmation' : 'preparing', totalBytes: 10, transferredBytes: 0, progress: null, speed: 0, totalFiles: 1, completedFiles: 0, failedFiles: 0, skippedFiles: 0, cancelledFiles: 0, error: null });
      uploadGateway.items = async (_batchId, rootId) => ({ revision: 1, total: 1, items: [{ id: rootId, rootId, batchId: 'regression', relativePath: `${rootId}.css`, remotePath: `/remote/${rootId}.css`, status: 'awaitingConfirmation' }] });
      uploadGateway.resolve = async () => {
        await new Promise((resolve) => { window.finishConflictResolution = resolve; });
        const batch = useUploadStore.getState().batches[0];
        useUploadStore.getState().update({ ...batch, revision: batch.revision + 1, roots: batch.roots.map((root) => ({ ...root, conflicts: 0, status: 'running' })) });
      };
      useUploadStore.setState({ batches: [{ id: 'regression', sessionId: 'session-a', remoteDirectory: '/remote', revision: 1, roots: [root('later', 0), root('current', 1)] }] });
    });
    const dialog = page.getByRole('dialog', { name: '上传文件已存在', exact: true });
    await dialog.waitFor();
    assert.match(await dialog.locator('.conflict-name').innerText(), /current.css/);
    const cancel = await dialog.getByRole('button', { name: '取消本批次', exact: true }).boundingBox();
    const confirm = await dialog.getByRole('button', { name: '确定', exact: true }).boundingBox();
    assert.ok(cancel.x < confirm.x, 'cancel is on the left, confirm on the right');
    await page.evaluate(() => { window.originalConflictDialog = document.querySelector('.transfer-conflict-dialog'); });
    await dialog.getByRole('checkbox', { name: '全部应用' }).check();
    await page.evaluate(async () => {
      const { useUploadStore } = await import('/src/presentation/stores/upload-store.ts');
      const batch = useUploadStore.getState().batches[0];
      useUploadStore.getState().update({ ...batch, revision: 2, roots: batch.roots.map((root) => ({ ...root, conflicts: 1, status: 'awaitingConfirmation' })) });
    });
    assert.match(await dialog.locator('.conflict-name').innerText(), /current.css/);
    assert.equal(await dialog.getByRole('checkbox', { name: '全部应用' }).isChecked(), true);
    await dialog.getByRole('button', { name: '确定', exact: true }).click();
    await page.waitForFunction(() => typeof window.finishConflictResolution === 'function');
    await page.evaluate(async () => {
      const { useUploadStore } = await import('/src/presentation/stores/upload-store.ts');
      const batch = useUploadStore.getState().batches[0];
      useUploadStore.getState().update({ ...batch, revision: 3, roots: batch.roots.map((root) => ({ ...root, conflicts: 0, status: 'running' })) });
    });
    assert.equal(await dialog.getByRole('button', { name: '处理中…', exact: true }).isDisabled(), true);
    assert.equal(await page.evaluate(() => window.originalConflictDialog === document.querySelector('.transfer-conflict-dialog')), true, 'queue changes must not remount the submitting dialog');
    await page.evaluate(() => window.finishConflictResolution());
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    return { result: 'passed', checks: 'button order, stable conflict while new roots arrive, no remount during batch resolution' };
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try { console.log(await checkSftpConflicts(browser, process.env.ONESHELL_TEST_URL)); }
  finally { await browser.close(); }
}
