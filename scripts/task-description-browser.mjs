// Exercise long private task descriptions in the offline sample company.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""' },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0] + 'tasks');
    if (width < 640) await page.locator('.ph-menu').click();
    await page.getByRole('button', { name: 'Task', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const description = dialog.getByRole('textbox', { name: 'Description', exact: true });
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    const details = 'FindThisDetail\n' + 'A long plan with steps.\n'.repeat(140) + 'End.';
    await dialog.getByLabel('What needs doing?').fill('Review sample');
    await dialog.getByLabel(/Private — only/).check();
    await description.fill(details);
    await save.click();
    await page.reload();
    if (width >= 640) await page.getByPlaceholder('Search', { exact: true }).first().fill('FindThisDetail');
    await page.getByText('Review sample', { exact: true }).first().click();
    assert.equal(await description.inputValue(), details);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await description.fill('');
    await save.click();
    if (width >= 640) await page.getByText('Review sample', { exact: true }).first().waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('PASS task description at', width);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
