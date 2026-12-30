import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(6500);
  p.on('pageerror', (e) => console.error(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto('http://127.0.0.1:5288/budgets/bud-j2');
  await p.getByText('Document', { exact: true }).first().click();
  await p.getByRole('checkbox', { name: 'Cover letter', exact: true }).click();
  await p.locator('input:checked').first().waitFor();
  await p.getByText('Prepare contract', { exact: true }).click();
  await p.locator('summary').filter({ hasText: 'Contract details' }).click();
  await p.getByLabel('Billing', { exact: true }).selectOption('completion');
  await p.getByText('Adds up to the total').first().waitFor();
  assert.equal(await p.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await p.getByRole('checkbox', { name: 'Home Improvement Contract', exact: true }).click();
  await p.getByRole('checkbox', { name: 'Cover letter', exact: true }).click();
  await p.getByText('Prepare contract', { exact: true }).waitFor();
  console.log('PASS cover, proposal, contract, completion and return to review');
} finally {
  await browser.close();
}
