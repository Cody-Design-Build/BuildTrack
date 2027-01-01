// Offline browser harness with the real migrated Postgres functions and synthetic identities.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { db, call, owner, creator, editor } from '../supabase/tests/surface-fixture.mjs';
const origin = process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  // Replace just the publication transport. Keep the app's offline record store and Agent.
  let viewer = owner;
  await p.exposeFunction('rpcForTest', async (_, args) => {
    try {
      return { data: await call(viewer, args.op, args.params) };
    } catch (e) {
      return { error: { message: e.message } };
    }
  });
  await p.route('**/src/PublishedSurfaces.tsx*', async (route) => {
    const res = await route.fetch();
    const code = (await res.text()).replace(
      /import \{ cloud, currentCompany \} from "[^"]+";/,
      "const cloud={rpc:window.rpcForTest}, currentCompany=()=> 'sample';",
    );
    await route.fulfill({ response: res, body: code });
  });
  await p.route('**/src/components/PublicationDialog.tsx*', async (route) => {
    const res = await route.fetch();
    const code = (await res.text()).replace(
      /import \{ companyTeam \} from "[^"]+";/,
      `const companyTeam=async()=>[{user_id:"${creator}",email:"creator@example.org",role:"member",pending:false},{user_id:"${editor}",email:"editor@example.org",role:"member",pending:false}];`,
    );
    await route.fulfill({ response: res, body: code });
  });
  const role = (role, name) => p.getByRole(role, { name, exact: true });
  const button = (name) => role('button', name).click();
  const menu = (name) => role('menuitem', name).click();
  const options = async () => {
    await button('View options');
    await role('menuitem', 'Modify with Agent').waitFor();
  };
  const switcher = p.locator('#main-sidebar').getByLabel('Switch apps');
  await p.goto(origin + '/tasks');
  await button('Open Agent');
  await button('Open field');
  const draft = p.getByLabel('Message', { exact: true });
  await draft.waitFor();
  await options();
  assert.equal(await role('menuitem', 'Edit manually').count(), 0);
  await menu('Modify with Agent');
  assert.match(await draft.inputValue(), /personal surface.*Tasks.*unchanged/);
  await draft.fill('');
  await options();
  await menu('Duplicate to my surface');
  await p.getByLabel('View name', { exact: true }).fill('Morning team');
  await button('Create copy');
  await role('heading', 'Morning team').waitFor();
  await options();
  await menu('Edit manually');
  await p.getByLabel('My tasks', { exact: true }).check();
  await button('Save view');
  await p
    .getByText(/Assigned to me/)
    .first()
    .waitFor();
  await options();
  await menu('Reset view');
  await button('Reset view');
  await options();
  await menu('Edit manually');
  assert.equal(await p.getByLabel('My tasks', { exact: true }).isChecked(), false);
  await button('Cancel');
  await switcher.click();
  await menu('Manage Morning team');
  await button('Publish surface…');
  await p.getByRole('combobox', { name: 'Publish as' }).selectOption('company');
  await button('Publish to company');
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  const [pub] = (await call(creator)).items;
  assert.equal(pub.scope, 'company');
  assert.equal(pub.editable, false);
  const url = origin + '/surface/' + pub.id + '/' + pub.definition.pages[0].id;
  await p.goto(url + '/edit');
  await p.waitForURL(url);
  await options();
  assert.equal(await role('menuitem', 'Edit manually').count(), 0);
  await menu('Duplicate to my surface');
  await p.getByLabel('View name', { exact: true }).fill('My shift');
  await button('Create copy');
  await role('heading', 'My shift').waitFor();
  await options();
  await menu('Edit manually');
  await p.getByLabel('My tasks', { exact: true }).check();
  await button('Save view');
  assert.deepEqual((await call(editor)).items[0], pub);
  await switcher.click();
  await menu('Manage publication Morning team');
  await button('Unpublish');
  await button('Confirm unpublish');
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await call(creator)).items, []);
  await role('heading', 'My shift').waitFor();
  viewer = creator;
  await p.reload();
  await role('heading', 'My shift').waitFor();
  const manage = async (name) => {
    await switcher.click();
    await menu('Manage publication ' + name);
  };
  const closed = () => p.getByRole('dialog').waitFor({ state: 'hidden' });
  await switcher.click();
  await menu('Manage My shift');
  await button('Publish surface…');
  assert.equal(await p.locator('option[value=company]').count(), 0);
  await button('Publish to company');
  await closed();
  await manage('My shift');
  await button('Manage editors');
  assert.equal(await p.getByLabel("creator@example.org").count(), 0);
  await p.getByLabel('editor@example.org').check();
  await button('Save editors');
  await closed();
  assert.equal((await call(editor)).items[0].editable, true);
  viewer = editor;
  await p.reload();
  await role('heading', 'My shift').waitFor();
  await manage('My shift');
  assert.equal(await role('button', 'Manage editors').count(), 0);
  await button('Update from personal surface');
  await p.getByRole('combobox', { name: 'Replacement' }).selectOption({ label: 'Morning team' });
  await button('Replace publication');
  await closed();
  const shared = (await call(creator)).items[0];
  assert.equal(shared.definition.name, 'Morning team');
  await call(creator, 'editors', { id: shared.id, revision: shared.revision, editors: [] });
  await p.reload();
  await role('heading', 'My shift').waitFor();
  await manage('Morning team');
  assert.equal(await role('button', 'Update from personal surface').count(), 0);
  await button('Request a change');
  await p.getByRole('textbox', { name: 'Change request' }).fill('Please group by job');
  await button('Submit request');
  await closed();
  assert.equal((await call(creator)).items[0].requests[0].message, 'Please group by job');
  assert.deepEqual(errors, []);
  console.log(
    'PASS built-in Agent draft, private copy, reset, company publication, protected route and independent copy',
  );
} finally {
  await browser.close();
  await db.close();
}
