import { installCollectionTransport } from './collection-transport.mjs';
// Real collection UI and owner RPCs. Substitute only the authenticated transport.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

import { db, company, owner, creator } from '../supabase/tests/surface-fixture.mjs';

await db.query("insert into auth.sessions values ('sample',$1)", [owner]);
await db.query("select set_config('test.uid',$1,false),set_config('test.session_id','sample',false)", [owner]);
await db.query(
  `insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','j6','{"id":"j6","name":"Sample job"}'),
  ($1,'team','u1','{"id":"u1","name":"Sample worker"}')`,
  [company],
);
await db.exec('set role authenticated');
const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
assert.equal(new URL(origin).hostname, '127.0.0.1');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await installCollectionTransport(p.context());
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(12000);
  const button = (name) => p.getByRole('button', { name, exact: true });
  const field = (name) => p.getByLabel(name, { exact: true });
  const save = async () => {
    await button('Review changes').click();
    await button('Save').click();
  };
  await p.goto(origin + '/agent');
  await button('Open field').click();
  const send = async (text) => {
    await field('Message').fill(text);
    const request = p.waitForRequest((r) => r.url().endsWith('/api/send'));
    await button('Send').click();
    return (await request).postDataJSON();
  };
  const first = await send('Preview equipment collection');
  assert.equal(first.design.canDesignCollections, true);
  await button('Review collection').click();
  await button('Cancel').click();
  await button('Review collection').click();
  const count = async () =>
    (await db.query('select public.custom_collections($1) as catalog', [company])).rows[0].catalog.collections.length;
  assert.equal(await count(), 0);
  await save();
  await button('Open records').click();
  assert.equal(await count(), 1);
  await field('Connected job').selectOption('j6');
  await button('New record').click();
  assert.equal(await field('Job').inputValue(), 'j6');
  await field('Tag').fill('Test-drill-777');
  await field('Assigned to').selectOption('u1');
  await field('Next service').fill('2028-01-02');
  await save();
  await p.getByText('Test-drill-777', { exact: true }).waitFor();
  await field('From date').fill('2028-01-03');
  await p.getByText('No matching records.', { exact: true }).waitFor();
  await button('Reset filters').click();
  await button('Edit record').click();
  await field('Tag').fill('Test-drill-778');
  await save();
  await p.getByText('Test-drill-778', { exact: true }).waitFor();
  await button('Edit view').click();
  await button('Add connected widget').click();
  const widget = p.getByRole('region', { name: 'Connected widget 2' });
  await widget.getByLabel('Data source').selectOption({ label: 'Equipment' });
  await widget.getByLabel('Connected title').fill('Equipment by job');
  await widget.getByLabel('Display').selectOption('bar');
  await button('Apply view').click();
  const chart = p.getByRole('region', { name: 'Equipment by job' });
  await chart.getByRole('button').first().click();
  assert.equal(await field('Connected job').inputValue(), 'j6');
  await chart.getByText('Test-drill-778', { exact: true }).waitFor();
  const follow = await send('Describe this layout');
  const source = follow.design.connected.find((c) => c.label === 'Equipment');
  assert.deepEqual(source.actions, ['create', 'edit']);
  assert.deepEqual(source.groups, ['job']);
  assert.deepEqual(
    source.definitions.map((f) => f.type),
    ['text', 'job', 'employee', 'date'],
  );
  assert.ok(!JSON.stringify(follow).includes('Test-drill'));
  await db.query("select set_config('test.uid',$1,false)", [creator]);
  await p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await p
    .getByText(/Source unavailable/)
    .first()
    .waitFor();
  assert.equal(await button('Edit record').count(), 0);
  assert.ok(!(await p.locator('body').innerText()).includes('Test-drill-778'));
  assert.deepEqual(errors, []);
  console.log(
    'PASS owner proposal, separate approval, linked records, job and service filters, edits and metadata-only discovery',
  );
} finally {
  await browser.close();
  await db.close();
}
