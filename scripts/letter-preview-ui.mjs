import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(12000);
  const errors = [];
  const requests = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('request', req => { if (req.url().endsWith('/api/pdf')) requests.push(req.postData()); });
  p.on('dialog', (d) => d.accept());
  await p.goto('http://localhost:5279/budgets/bud-j2');
  await p.getByText('Document', { exact: true }).first().click();
  const sheet = p.locator('[aria-label="Preview"] canvas[data-ready]').first();
  await sheet.waitFor();
  const pixels = await sheet.evaluate(c => c.toDataURL());
  for (const width of [1440, 390, 768]) {
    await p.setViewportSize({ width, height: 900 });
    const box = await sheet.boundingBox();
    assert.ok(box && box.width <= width && Math.abs(box.width * 22 / 17 - box.height) < 1);
    assert.ok(await sheet.evaluate((c, data) => c.toDataURL() === data, pixels));
  }
  const fetched = () => p.evaluate(() => performance.getEntriesByType('resource').filter(r => r.initiatorType === 'fetch').length);
  const initial = await fetched();
  await p.getByText('Lines', {exact:true}).first().click();
  await p.getByText('Document', {exact:true}).first().click();
  await sheet.waitFor();
  assert.equal(await fetched(), initial, 'Reopening the same revision reuses the PDF');
  const downloaded = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Download PDF', exact: true }).click();
  const pdf = await readFile(await (await downloaded).path(), 'base64');
  assert.match((await downloaded).suggestedFilename(), /\.pdf$/);
  assert.equal(requests.length, 1);
  await p.getByRole('checkbox', { name: 'Cover letter', exact: true }).click();
  await p.locator('[aria-label="Preview"] canvas').nth(1).scrollIntoViewIfNeeded();
  await p.locator('[aria-label="Preview"] canvas[data-ready]').nth(1).waitFor();
  assert.equal(requests.length, 2);
  const only = p.getByRole('button', { name: 'Download Proposal Only', exact: true });
  await p.setViewportSize({ width: 390, height: 844 });
  assert.ok(await only.evaluate(button => button.getBoundingClientRect().right <= innerWidth));
  const standalone = p.waitForEvent('download');
  await only.click();
  assert.equal(await readFile(await (await standalone).path(), 'base64'), pdf);
  assert.deepEqual(JSON.parse(requests.at(-1)), { document: { kind: 'proposal', id: 'bud-j2' } });
  assert.ok(await p.getByRole('checkbox', { name: 'Cover letter', exact: true }).isChecked());
  const beforeRefresh = await sheet.evaluate(c => c.getBoundingClientRect().top - c.closest('[aria-label="Preview"]').getBoundingClientRect().top);
  const refresh = p.waitForRequest('**/api/pdf');
  await p.getByRole('checkbox', { name: 'Cover letter', exact: true }).click();
  await refresh;
  assert.ok(await sheet.count(), 'Keep the rendered sheet during refresh');
  assert.equal(await sheet.evaluate(c => c.getBoundingClientRect().top - c.closest('[aria-label="Preview"]').getBoundingClientRect().top), beforeRefresh);
  await p.locator('[aria-label="Preview"] canvas[aria-label="Page 1 of 1"][data-ready]').waitFor();
  await p.route('**/api/pdf', route => {
    const ask = route.request().postDataJSON();
    return ask.parts && ask.document.id === 'bud-j12'
      ? route.fulfill({ status: 422, json: { error: 'invalid_contract', error_description: 'Choose the applicable cancellation period.' } })
      : route.continue();
  });
  await p.goto('http://localhost:5279/budgets/bud-j12');
  await p.getByText('Document', { exact: true }).first().click();
  await p.getByText('Choose the applicable cancellation period.', { exact: false }).first().waitFor();
  const contractFree = p.waitForEvent('download');
  await only.click();
  await contractFree;
  assert.ok(requests.some(body => body === JSON.stringify({ document: { kind: 'proposal', id: 'bud-j12' } })));
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto('http://localhost:5279/packages/pk-j12');
  await only.waitFor();
  assert.ok(await only.isEnabled());
  for (const route of ['budgets/co-j12-1', 'invoices/inv-j6-1', 'bills/bill-j12-1', 'bids/bp-j7-1']) {
    console.log(route);
    await p.goto('http://localhost:5279/' + route);
    await p.getByText('Document', { exact: true }).first().click();
    await p.locator('[aria-label="Preview"] canvas').first().scrollIntoViewIfNeeded();
    await sheet.waitFor();
    assert.equal(await only.count(), 0);
    const box = await sheet.boundingBox();
    assert.ok(Math.abs(box.width * 22 / 17 - box.height) < 1);
  }
  await p.route('**/api/share?*', route => route.fulfill({ json: {
    targetKind: 'budget', title: 'Sample', createdAt: '2026-01-01',
    payload: { companyName: 'Sample', pages: [{ title: 'Proposal', html: '', pdf }] },
  } }));
  await p.goto('http://localhost:5279/share/sample');
  const shared = p.locator('canvas[data-ready]').first();
  await shared.waitFor();
  assert.ok(await shared.evaluate((c, data) => c.toDataURL() === data, pixels));
  assert.deepEqual(errors, []);
  console.log('PASS fixed page pixels, shared download, multi-page packet');
} finally {
  await browser.close();
}
