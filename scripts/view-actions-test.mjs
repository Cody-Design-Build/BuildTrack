// Only run against the offline sample harness from scripts/native-agent.mjs.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
assert.equal(new URL(origin).hostname, '127.0.0.1');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const button = (name, root = p) => root.getByRole('button', { name, exact: true });
  const region = (name) => p.getByRole('region', { name, exact: true });
  let sends = 0;
  p.on('request', (r) => {
    if (r.url().endsWith('/api/send')) sends++;
  });
  await p.goto(origin + '/surface/new');
  await button('Open Agent').click();
  await p.getByText('Open field').click();
  await p.getByLabel('Message', { exact: true }).waitFor();
  const table = { source: 'tasks', kind: 'table', measure: 'count' };
  const connected = [
    { ...table, title: 'Work', actions: ['complete', 'edit', 'assign', 'create', 'agent'] },
    { ...table, title: 'Read only' },
    { ...table, title: 'Outstanding', kind: 'metric', status: 'Open' },
  ];
  await p
    .getByLabel('Surface definition')
    .fill(
      JSON.stringify({
        name: 'Operations sample',
        pages: [{ id: 'ops', title: 'Operations', blocks: [], composition: { rows: [], connected } }],
      }),
    );
  await button('Save surface').click();
  const work = region('Work');
  const total = async () => Number(await region('Outstanding').getByRole('button').innerText());
  await button('New task', work).waitFor();
  assert.equal(await button('Complete', region('Read only')).count(), 0);
  for (const radius of [0, 12]) {
    await p.evaluate(async (value) => (await import('/src/appearance.ts')).setAppearance({ radius: value }), radius);
    await p.waitForFunction(
      (expected) =>
        getComputedStyle([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'New task'))
          .borderTopLeftRadius === expected,
      radius ? '9px' : '0px',
    );
  }
  const before = await total();
  await button('New task', work).click();
  const title = p.getByLabel('What needs doing?');
  await title.fill('Sample action test');
  await title.press('Control+Enter');
  const row = work.getByRole('row').filter({ hasText: 'Sample action test' });
  await row.waitFor();
  assert.equal(await total(), before + 1);
  await button('Complete', row).click();
  assert.equal(await total(), before);
  await button('Reopen', row).click();
  assert.equal(await total(), before + 1);
  await button('Edit', row).click();
  await row.getByLabel('Task title').fill('Sample action test revised');
  await row.getByLabel('Due date').fill('2030-02-01');
  await button('Save', row).click();
  await region('Read only').getByText('Sample action test revised', { exact: true }).first().waitFor();
  await button('Assign', row).click();
  const choice = row.getByRole('checkbox').first();
  const previous = await choice.isChecked();
  await choice.click();
  await button('Save', row).click();
  await button('Assign', row).click();
  assert.equal(await choice.isChecked(), !previous);
  await button('Cancel', row).click();
  await button('Ask Agent', row).click();
  await button('Prepare message').click();
  assert.match(await p.getByLabel('Message', { exact: true }).inputValue(), /tasks\?id=/);
  assert.equal(sends, 0);
  const existing = await p.getByLabel('Message', { exact: true }).inputValue();
  await button('Ask Agent', row).click();
  await p.getByText(/Finish your current message/).waitFor();
  await p.keyboard.press('Escape');
  assert.equal(await p.getByLabel('Message', { exact: true }).inputValue(), existing);
  await p.goto(origin + '/agent');
  await button('Open field').or(button('Open views')).first().waitFor();
  if (await button('Open field').isVisible()) await button('Open field').click();
  await button('Open views').click();
  await button('Compose view').click();
  await button('Edit view').click();
  await button('Add connected widget').click();
  const widget = region('Connected widget 1');
  await widget.getByLabel('Connected title').fill('Action check');
  await widget.getByLabel('Display').selectOption('table');
  await widget.getByRole('checkbox', { name: 'Complete or reopen' }).click();
  await widget.getByRole('checkbox', { name: 'Ask Agent' }).click();
  await button('Apply view').click();
  const check = region('Action check');
  await button('Complete', check).first().waitFor();
  assert.equal(await button('Assign', check).count(), 0);
  await p.setViewportSize({ width: 390, height: 844 });
  await button('Ask Agent', check).first().click();
  await button('Prepare message').click();
  assert.match(await p.getByLabel('Message', { exact: true }).inputValue(), /tasks\?id=/);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(sends, 0);
  assert.deepEqual(errors, []);
  console.log('PASS task creation, completion, live counts, editing, assignment, read-only widget and unsent draft');
} finally {
  await browser.close();
}
