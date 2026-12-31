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
  const open = async (name) => {
    await button('Open workspace tab').click();
    await p.getByRole('dialog').getByRole('button', { name, exact: true }).click();
  };
  const surface = () =>
    p.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('buildtrack.surfaces.')));
  await p.goto('http://127.0.0.1:5197/surface/new');
  await p.getByLabel('Surface definition').fill(
    JSON.stringify({
      name: 'Sample',
      pages: [{ id: 'week', title: 'Weekly', blocks: [{ kind: 'card', title: 'Late', source: 'overdue' }] }],
    }),
  );
  await button('Save view').click();
  await p.waitForURL(/\/week$/);
  const original = await surface();
  assert.equal(original.length, 1);
  await p.goto('http://127.0.0.1:5197/agent');
  await button('Open field').click();
  await button('Open views').waitFor();
  assert.equal(await tab('Chat').count(),0);
  assert.equal(await p.locator('#agent-views').isVisible(),false);
  await button('Open views').click();
  await p.getByRole('heading',{name:'Open a view'}).waitFor();
  assert.equal(await tab('Context').count(), 0);
  assert.equal(await tab('Files').count(), 0);
  await p.getByLabel('Message', { exact: true }).fill('Keep my draft');
  await open('Files');
  await tab('Files').waitFor();
  await button('Close tab').click();
  assert.equal(await p.getByLabel('Message', { exact: true }).inputValue(), 'Keep my draft');
  await open('Sample / Weekly');
  await p.getByRole('heading', { name: 'Weekly' }).waitFor();
  await button('Close tab').click();
  for (const name of ['Jobs', 'Contacts', 'Procurement', 'Tasks']) {
    await open(name);
    await p.getByRole('region', { name, exact: true }).waitFor();
  }
  await button('Hide views').click();
  await p.getByLabel('Message',{exact:true}).waitFor();
  await button('Open views').click();
  const sent = p.waitForRequest((r) => r.url().endsWith('/api/send'));
  await p.getByLabel('Message', { exact: true }).fill('Preview overdue tasks tab');
  await button('Send').click();
  const { page } = (await sent).postDataJSON();
  assert.deepEqual(page.rows, []);
  assert.equal(JSON.parse(page.scope).view.source, 'tasks');
  await button('Open Overdue tasks').click();
  await tab('Overdue tasks').waitFor();
  await button('Save in Agent').click();
  await tab('Tasks').click();
  await button('Expand views').click();
  assert.equal(await p.getByLabel('Message',{exact:true}).isVisible(),false);
  await button('Restore split').click();
  await button('Replace current tab').click();
  assert.equal(await tab('Tasks').count(), 0);
  await button('Close tab').click();
  await button('New session').first().click();
  assert.equal(await tab('Contacts').count(), 0);
  await open('Saved view Overdue tasks');
  await button('Close tab').click();
  await p.locator('nav button').filter({ hasText: 'Preview overdue tasks tab' }).first().click();
  await tab('Contacts').waitFor();
  await button('Hide views').click();
  await p.getByLabel('Message',{exact:true}).waitFor();
  await button('Open views').click();
  await tab('Contacts').click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
  await button('Close tab').click();
  assert.deepEqual(await surface(), original);
  assert.deepEqual(errors, []);
  console.log('PASS Agent tabs, saved dashboard, suggestions, session isolation, mobile and unchanged Surface storage');
} finally {
  await browser.close();
}
