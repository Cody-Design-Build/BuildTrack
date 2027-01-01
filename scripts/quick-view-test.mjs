// Run against scripts/native-agent.mjs with the offline sample account.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.setDefaultTimeout(7000);
  const sends = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/send')) sends.push(request.postDataJSON());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const command = async (text) => {
    await page.getByLabel('Message', { exact: true }).fill(text);
    await button('Send').click();
  };
  const origin = 'http://127.0.0.1:5197';
  await page.goto(origin + '/agent');
  await button('Open field').click();
  await button('Open views').click();
  await button('Tasks').click();
  await command('show my tasks');
  await page.getByRole('heading', { name: 'Assigned to me' }).waitFor();
  await page.getByText(/Site Visit · Dana Cole, Jordan Ellis/).first().waitFor();
  await command('Show overdue tasks');
  await page.getByRole('heading', { name: 'Overdue tasks' }).waitFor();
  await command('group by job');
  await page.getByText(/Grouped by job/).waitFor();
  await button('Open workspace tab').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Contacts', exact: true }).click();
  await command('/filter sample');
  await page.getByText(/contacts · “sample”/).waitFor();
  await command('clear search');
  await page.getByText(/contacts · “sample”/).waitFor({ state: 'hidden' });
  await page.goto(origin + '/tasks');
  if (await page.getByLabel('Open Agent', { exact: true }).isVisible())
    await page.getByLabel('Open Agent', { exact: true }).click();
  if (await button('Open field').isVisible()) await button('Open field').click();
  await command('show completed tasks');
  await button('Completed Tasks').waitFor();
  await command('show my tasks');
  await button('My Incomplete Tasks').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.task-meta').filter({ hasText: 'Site Visit · Dana Cole, Jordan Ellis' }).first().waitFor();
  await page.setViewportSize({ width: 1500, height: 900 });
  await command('show all tasks');
  await button('All Tasks').waitFor();
  await page.goto(origin + '/jobs');
  if (await page.getByLabel('Open Agent', { exact: true }).isVisible())
    await page.getByLabel('Open Agent', { exact: true }).click();
  if (await button('Open field').isVisible()) await button('Open field').click();
  await command('/filter sample');
  const search = page.getByPlaceholder('Search jobs', { exact: true });
  await page.waitForFunction(() => document.querySelector('input[placeholder="Search jobs"]')?.value === 'sample');
  assert.equal(await search.inputValue(), 'sample');
  assert.equal(sends.length, 0);
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/send'));
  await command('Explain this view');
  assert.equal(JSON.parse((await sent).postDataJSON().page.scope).search, 'sample');
  console.log('PASS local display commands, Surface search and chat fallback');
} finally {
  await browser.close();
}
