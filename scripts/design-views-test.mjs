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
  await label('Message').fill('Preview view catalog');
  await button('Send').click();
  await p
    .getByText(/"metric".*"bar"/)
    .last()
    .waitFor({state:"attached"});
  await button('Send').waitFor();
  await label('Message').fill('Preview design choices');
  await button('Send').click();
  await button('Blank page').click();
  assert.equal(await label('Message').inputValue(), 'Blank page');
  await label('Message').fill('');
  await button('Open views').click();
  await button('Compose view').click();
  await button('Edit view').click();
  await label('View name').fill('Wizzy Woo');
  await button('Remove row 2').click();
  await button('Remove row 1').click();
  await button('Apply view').click();
  await role('heading', 'Wizzy Woo').waitFor();
  assert.equal(await label('Filter by job').count(), 0);
  await button('Edit view').click();
  await button('Add text').click();
  await p.locator('summary').filter({ hasText: 'Text' }).last().click();
  await role('textbox', 'Text').fill('<strong>Hello world</strong>');
  await button('Apply view').click();
  await p.getByText('<strong>Hello world</strong>', { exact: true }).waitFor();
  await button('Edit view').click();
  await button('Add row').click();
  await p.locator('summary').filter({ hasText: 'Tasks' }).last().click();
  await role('combobox', 'Display').last().selectOption('bar');
  await label('Title').last().fill('Task chart');
  await button('Apply view').click();
  await role('list', 'Task chart').waitFor();
  await label('Filter by job').selectOption('j6');
  await p.getByText('Open', { exact: true }).last().waitFor();
  await button('Add to surface').click();
  await button('Save page').click();
  await p.getByText('Saved to Wizzy Woo.').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('#main-sidebar').getByLabel('Switch apps').click();
  await role('menuitem', 'Wizzy Woo').click();
  await role('list', 'Task chart').waitFor();
  await p.reload();
  await role('list', 'Task chart').waitFor();
  await p.getByText('<strong>Hello world</strong>', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS blank, plain text, grouped bars, save to surface and reload');
} finally {
  await browser.close();
}
