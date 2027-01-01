// Run against the local offline sample harness in scripts/native-agent.mjs.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => p.getByRole('button', { name, exact: true });
  const tab = (name) => p.getByRole('tab', { name, exact: true });
  const closeActive = () => p.locator('#agent-tabs [aria-selected=true] + button').click();
  const open = async (name) => {
    await button('Open workspace tab').click();
    await p.getByRole('dialog').getByRole('button', { name, exact: true }).click();
  };
  const surface = () =>
    p.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('buildtrack.surfaces.')));
  const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
  await p.goto(origin + '/surface/new');
  await p.getByLabel('Surface definition').fill(
    JSON.stringify({
      name: 'Sample',
      pages: [{ id: 'week', title: 'Weekly', blocks: [{ kind: 'card', title: 'Late', source: 'overdue' }] }],
    }),
  );
  await button('Save surface').click();
  await p.waitForURL(/\/week$/);
  const original = await surface();
  assert.equal(original.length, 1);
  await p.goto(origin + '/agent');
  await button('Open field').click();
  await button('Open views').waitFor();
  assert.equal(await tab('Chat').count(), 0);
  assert.equal(await p.locator('#agent-views').isVisible(), false);
  await button('Open views').click();
  await p.getByRole('heading', { name: 'What would you like to open?' }).waitFor();
  await p.getByRole('link', { name: 'Settings', exact: true }).waitFor();
  assert.equal(await p.locator('#agent-views').getByText('Session settings').count(),0);
  await button('Session actions').click();
  await p.getByRole('menuitem', { name: 'Session settings', exact: true }).click();
  await button('Close settings').click();
  await button('Hide views').waitFor();
  assert.equal(await tab('Context').count(), 0);
  assert.equal(await tab('Files').count(), 0);
  await p.getByLabel('Message', { exact: true }).fill('Keep my draft');
  await open('Files');
  await tab('Files').waitFor();
  await closeActive();
  assert.equal(await p.getByLabel('Message', { exact: true }).inputValue(), 'Keep my draft');
  await open('Sample / Weekly');
  await p.getByRole('heading', { name: 'Weekly' }).waitFor();
  await closeActive();
  for (const name of ['Jobs', 'Contacts', 'Procurement', 'Tasks']) {
    await open(name);
    if (name === 'Jobs') {
      await button('Session actions').click();
      await p.getByRole('menuitem',{name:'Session settings',exact:true}).click();
      await p.getByLabel('Instructions for this session').waitFor();
      await p.keyboard.press('Escape');
      await button('Close settings').waitFor({state:'hidden'});
      assert.equal(await tab('Jobs').getAttribute('aria-selected'),'true');
      assert.equal(await p.getByLabel('Message',{exact:true}).inputValue(),'Keep my draft');
      assert.equal(await button('Bookmark view').count(), 0);
      assert.equal(
        await p
          .locator('#agent-tabs')
          .evaluate((e) => e.scrollHeight <= e.clientHeight && e.scrollWidth <= e.clientWidth),
        true,
      );
    }
    await p.getByRole('region', { name, exact: true }).waitFor();
  }
  const switcher = p.getByLabel('Task view', { exact: true });
  await switcher.selectOption({ label: 'Open' });
  const search = p.getByPlaceholder('Search tasks or jobs');
  await search.fill('sample unlikely match');
  await p.getByText('No matching records.').waitFor();
  await button('Bookmark view').click();
  await p.getByLabel('Task view name').fill('Sample follow-ups');
  await button('Save task view').click();
  await switcher.selectOption({ label: 'All tasks' });
  assert.equal(await search.inputValue(), '');
  await switcher.selectOption({ label: 'Sample follow-ups' });
  assert.equal(await search.inputValue(), 'sample unlikely match');
  await switcher.selectOption({ label: 'All tasks' });
  await button('Close Jobs').click();
  assert.equal(await tab('Jobs').count(), 0);
  assert.equal(await tab('Tasks').getAttribute('aria-selected'), 'true');
  await button('Hide views').click();
  await p.getByLabel('Message', { exact: true }).waitFor();
  await button('Open views').click();
  await search.fill('sample');
  const sent = p.waitForRequest((r) => r.url().endsWith('/api/send'));
  await p.getByLabel('Message', { exact: true }).fill('Preview overdue tasks tab');
  await button('Send').click();
  const { page } = (await sent).postDataJSON();
  assert.deepEqual(page.rows, []);
  assert.equal(JSON.parse(page.scope).view.source, 'tasks');
  assert.equal(JSON.parse(page.scope).view.search, 'sample');
  await button('Open Overdue tasks').click();
  await tab('Overdue tasks').waitFor();
  await button('Bookmark view').click();
  await button('Save task view').click();
  await tab('Tasks').click();
  await button('Expand views').click();
  assert.equal(await p.getByLabel('Message', { exact: true }).isVisible(), false);
  await button('Restore split').click();
  await button('Replace current tab').click();
  assert.equal(await tab('Tasks').count(), 0);
  await button('Undo view change').click();
  assert.equal(await tab('Tasks').getAttribute('aria-selected'), 'true');
  assert.equal(await search.inputValue(), 'sample');
  await closeActive();
  await open('Compose view');
  await p.getByLabel('Filter by job').selectOption('j6');
  const revision = p.waitForRequest((r) => r.url().endsWith('/api/send'));
  await p.getByLabel('Message', { exact: true }).fill('Describe this layout');
  await button('Send').click();
  const preview = (await revision).postDataJSON().page;
  assert.deepEqual(preview.rows, []);
  assert.equal(JSON.parse(preview.scope).view.composition.filters.jobId, 'j6');
  await button('Edit view').click();
  assert.equal(await button('Replace current tab').count(), 0);
  await p.getByLabel('View name', { exact: true }).fill('Weekly preview');
  await tab('Contacts').click();
  await tab('Overview').click();
  assert.equal(await p.getByLabel('View name', { exact: true }).inputValue(), 'Weekly preview');
  await button('Apply view').click();
  await tab('Weekly preview').waitFor();
  await button('Replace current tab').click();
  await button('Undo view change').click();
  assert.equal(await tab('Weekly preview').getAttribute('aria-selected'), 'true');
  await button('Undo view change').click();
  assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true');
  assert.equal(await p.getByLabel('Filter by job').inputValue(), 'j6');
  assert.equal(await button('Undo view change').count(), 0);
  await closeActive();
  await button('New session').first().click();
  assert.equal(await tab('Contacts').count(), 0);
  await open('Saved view Sample follow-ups');
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await search.inputValue(), 'sample unlikely match');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
  await p.setViewportSize({ width: 1400, height: 900 });
  await closeActive();
  await open('Saved view Overdue tasks');
  await closeActive();
  await p.locator('nav button').filter({ hasText: 'Preview overdue tasks tab' }).first().click();
  await tab('Contacts').waitFor();
  await button('Hide views').click();
  await p.getByLabel('Message', { exact: true }).waitFor();
  await button('Open views').click();
  await tab('Contacts').click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
  await closeActive();
  assert.deepEqual(await surface(), original);
  assert.deepEqual(errors, []);
  console.log('PASS Agent tabs, saved dashboard, suggestions, session isolation, mobile and unchanged Surface storage');
} finally {
  await browser.close();
}
