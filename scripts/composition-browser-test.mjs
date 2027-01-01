// Use the offline sample harness in scripts/native-agent.mjs.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1500, height: 940 } });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on('pageerror', (error) => errors.push(error.message));
  const role = (role, name) => p.getByRole(role, { name, exact: true });
  const button = (name) => role('button', name);
  const label = (name) => p.getByLabel(name, { exact: true });
  const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
  await p.goto(origin + '/agent');
  await button('Open field').click();
  await button('Open views').click();
  await button('Compose view').click();
  await label('Filter by job').selectOption('j6');
  const count = async (title) => Number(await role('region', title).locator('p').last().innerText());
  assert.equal(await count('Open tasks'), 1);
  assert.equal(await count('Jobs'), 1);
  assert.equal(await count('Contacts'), 2);
  await button('Edit view').click();
  await label('View name').fill('Morning work');
  await button('Add row').click();
  const last = p
    .locator('details')
    .filter({ has: p.getByText('Tasks', { exact: true }) })
    .last();
  await last.locator('summary').click();
  await last.getByLabel('Source').selectOption('contacts');
  await last.getByLabel('Display').selectOption('table');
  await last.getByLabel('Title').fill('Linked contacts');
  await button('Apply view').click();
  await role('table', 'Linked contacts').waitFor();
  assert.equal(await role('table', 'Linked contacts').locator('tbody tr').count(), 2);
  await button('Sort and group Linked contacts').click();
  await label('Group by').selectOption('status');
  await p.keyboard.press('Escape');
  await role('table', 'Linked contacts').locator('tbody th').first().waitFor();
  await label('Search all widgets').fill('unique unmatched text');
  assert.equal(await count('Open tasks'), 0);
  await button('Reset').click();
  assert.equal(await count('Open tasks'), 1);
  await button('Add to surface').click();
  await button('Save page').click();
  await p.getByText('Saved to Morning work.').waitFor();
  await p.keyboard.press('Escape');
  const choose = async (name) => {
    await p.locator('#main-sidebar').getByLabel('Switch apps').click();
    await role('menuitem', name).click();
  };
  await choose('Morning work');
  await role('table', 'Linked contacts').waitFor();
  assert.equal(await label('Filter by job').inputValue(), 'j6');
  await p.reload();
  await role('table', 'Linked contacts').waitFor();
  assert.equal(await count('Contacts'), 2);
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
  await p.setViewportSize({ width: 1500, height: 940 });
  await button('View options').click();
  await role('menuitem','Edit manually').click();
  await button('Add column to row 3').click();
  await button('Move row 3 up').click();
  await button('Save view').click();
  await role('table', 'Linked contacts').waitFor();
  await role('region', 'Tasks').waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'PASS composition layout, shared filters, linked contacts, grouping, promotion, reload, mobile and editing',
  );
} finally {
  await browser.close();
}
