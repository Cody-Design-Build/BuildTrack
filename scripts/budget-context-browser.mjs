// Real draft dialogs and private log, using only the offline sample company.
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
    const proposals = server.resolvedUrls.local[0] + 'proposals';
    await page.goto(proposals);
    const dialog = page.getByRole('dialog');
    const reason = 'Customer asked to remove painting from scope.';
    await page.getByRole('button', { name: /^Clone / }).first().click();
    const create = dialog.getByRole('button', { name: /^Create (proposal|change order)$/i });
    assert.equal(await create.isDisabled(), true);
    await dialog.getByRole('textbox').first().fill(reason);
    await dialog.getByLabel('Source (optional)').fill('Site meeting');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await create.click();
    await page.waitForURL('**/budgets/*');
    const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('buildtrack-db-v6')));
    const saved = await read();
    const draft = saved.budgets.find(b => b.id === page.url().split('/').pop());
    assert.ok(draft.clonedFromId);
    const note = saved.notes.find(n => n.body.includes(reason));
    assert.ok(note && !note.byAgent && note.body.includes('Site meeting'));
    assert.ok([draft.id, draft.clonedFromId, draft.jobId].every(id => note.about.some(r => r.id === id)));
    assert.ok(!JSON.stringify(draft).includes(reason));
    await page.getByRole("button", { name: "Details", exact: true }).click();
    await page.getByRole("list", { name: "Log" }).getByText(reason, { exact: false }).first().waitFor();
    await page.goto(proposals);
    if (width < 640) await page.locator(".ph-menu").click();
    await page.getByRole('button', { name: 'New Change Order', exact: true }).click();
    await dialog.getByLabel('Job').selectOption(draft.jobId);
    await dialog.getByRole('button', { name: 'Create without a note' }).click();
    await page.waitForURL('**/budgets/*');
    const skipped = await read();
    assert.equal(skipped.notes.length, saved.notes.length);
    assert.equal(skipped.budgets.length, saved.budgets.length + 1);
    assert.deepEqual(errors, []);
    console.log('PASS draft context on', width);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
