// Run against the local sample harness in scripts/native-agent.mjs.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
  const button = (name) => p.getByRole('button', { name, exact: true });
  const label = (name) => p.getByLabel(name, { exact: true });
  await p.goto(origin + '/surface/new');
  const connected = [
    { source: 'tasks', title: 'Open work', kind: 'metric', measure: 'count', status: 'Open' },
    { source: 'tasks', title: 'Tasks by job', kind: 'bar', measure: 'count', groupBy: 'job' },
    { source: 'contacts', title: 'Related contacts', kind: 'table', measure: 'count' },
  ];
  await label('Surface definition').fill(
    JSON.stringify({
      name: 'Client review',
      pages: [{ id: 'review', title: 'Job review', blocks: [], composition: { rows: [], connected } }],
    }),
  );
  await button('Save surface').click();
  const region = (name) => p.getByRole('region', { name, exact: true });
  const job = await label('Connected job').locator('option[value="j6"]').innerText();
  await region('Tasks by job').getByRole('button').filter({ hasText: job }).first().click();
  assert.equal(await label('Connected job').inputValue(), 'j6');
  await region('Open work').getByRole('button').click();
  assert.equal(await region('Open work').locator('tbody tr').count(), 1);
  assert.equal(await region('Related contacts').locator('tbody tr').count(), 2);
  await button('Reset filters').click();
  const first = region('Tasks by job').getByRole('button').first();
  await first.focus();
  await p.keyboard.press('Enter');
  await region('Tasks by job').getByRole('table').waitFor();
  await button('Reset filters').click();
  await label('From date').fill('2099-01-01');
  await label('To date').fill('2000-01-01');
  await p.getByText('Choose an end date on or after the start date.').waitFor();
  await button('Reset filters').click();
  await button('View options').click();
  await p.getByRole('menuitem', { name: 'Edit manually' }).click();
  await button('Add connected widget').click();
  await label('Connected title').last().fill('All tasks');
  await button('Save view').click();
  await p.reload();
  await region('All tasks').waitFor();
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.setViewportSize({ width: 390, height: 844 });
  await region('Tasks by job').getByRole('button').first().click();
  await region('Tasks by job').getByRole('table').waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
  console.log('PASS connected filters, metric and chart drilldown, edit, reload and phone layout');
} finally {
  await browser.close();
}
