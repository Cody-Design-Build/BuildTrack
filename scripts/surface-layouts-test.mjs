// Run with scripts/native-agent.mjs. All records and sessions are offline samples.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  const role = (role, name) => page.getByRole(role, { name, exact: true });
  const click = (name) => role('button', name).click();
  const switcher = page.locator('#main-sidebar').getByLabel('Switch apps');
  async function choose(name) {
    await switcher.click();
    await role('menuitem', name).click();
  }
  const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
  await page.goto(origin + '/agent');
  await click('Open field');
  await click('Open views');
  await click('Tasks');
  await page.getByLabel('Task view', { exact: true }).selectOption({ label: 'Overdue' });
  await click('Add to surface');
  await page.getByLabel('Page name').fill('Late work');
  await click('Save page');
  await page.getByText('Saved to Late work.').waitFor();
  await page.keyboard.press('Escape');
  await choose('Late work');
  await role('heading', 'Late work').waitFor();
  assert.match(await page.locator('main').innerText(), /overdue/i);
  const search = page.getByPlaceholder('Search this view');
  await search.fill('unique sample with no results');
  await page.getByText('No matching records.').waitFor();
  await choose('New surface');
  await page.getByLabel('Surface definition').fill(
    JSON.stringify({
      name: 'Sample',
      pages: [
        { id: 'tasks', title: 'Daily tasks', to: '/tasks', blocks: [] },
        { id: 'jobs', title: 'My jobs', to: '/jobs', blocks: [] },
      ],
    }),
  );
  await page.getByLabel('Surface name').fill('Planning');
  await click('Conversation-first');
  await click('Move My jobs up');
  await click('Save surface');
  await page.waitForURL((url) => url.pathname === '/agent' && url.searchParams.has('surface'));
  await role('heading', 'My jobs').waitFor();
  assert.equal(await switcher.innerText(), 'Planning');
  const draft = page.getByLabel('Message', { exact: true });
  await draft.fill('Keep my draft');
  await role('tab', 'Daily tasks').click();
  await page.locator('#main-sidebar').getByLabel(/Profile for/).click();
  await role('menuitem', 'Settings').click();
  await page.waitForURL('**/settings');
  await page.locator('#main-sidebar').getByLabel('Search sessions').waitFor();
  assert.equal(await switcher.innerText(), 'Planning');
  await click('Navigation');
  assert.equal(await switcher.innerText(), 'Planning');
  await page.goBack();
  await role('heading', 'Daily tasks').waitFor();
  assert.equal(await draft.inputValue(), 'Keep my draft');
  await choose('Agent');
  await role('tab', 'Overdue').waitFor();
  assert.equal(await role('tab', 'Daily tasks').count(), 0);
  await choose('Planning');
  await role('heading', 'Daily tasks').waitFor();
  assert.equal(await draft.inputValue(), 'Keep my draft');
  await click('Close My jobs');
  await click('Open workspace tab');
  await click('Reset tabs to surface defaults');
  await role('heading', 'My jobs').waitFor();
  await click('Open workspace tab');
  await click('Late work / Late work');
  await role('region', 'Late work').waitFor();
  assert.match(await page.locator('#agent-views').innerText(), /overdue/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await click('Hide views');
  await draft.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.setViewportSize({ width: 1440, height: 900 });
  await choose('Manage Planning');
  await click('Edit surface');
  await click('Application-first');
  await click('Save surface');
  await page.waitForURL((url) => url.pathname === '/jobs');
  await role('navigation', 'View pages').getByText('Daily tasks').first().waitFor();
  await choose('BuildTrack');
  await page.waitForURL((url) => url.pathname === '/');
  assert.deepEqual(errors, []);
  console.log('PASS promotion, conversation defaults, draft, tab isolation, phone and layout change');
} finally {
  await browser.close();
}
