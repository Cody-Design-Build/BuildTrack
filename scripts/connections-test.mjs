import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const origin = 'https://app.example.test';
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { StrictMode } from 'react';
    import { Connections } from './src/pages/Connections';
    createRoot(document.body).render(<StrictMode><Connections /></StrictMode>);` },
  bundle: true, jsx: 'automatic', write: false,
  plugins: [{ name: 'sample', setup(b) {
    b.onResolve({ filter: /\/cloud$/ }, () => ({ path: 'cloud', namespace: 'sample' }));
    b.onLoad({ filter: /.*/, namespace: 'sample' }, () => ({ contents: `
      export const cloud={auth:{getSession:async()=>({data:{session:{access_token:"sample"}}})}};
      const team = ["owner", "member", "other", "admin", "second"].map(id => ({
        email:id+"@example.test", user_id:id, role:id==="owner"||id==="second"?"owner":id==="admin"?"admin":"member", workspace_enabled:true
      }));
      export const workspaceTeam=async()=>team, companyTeam=workspaceTeam, signedInAccount=()=>team[0];
      export const currentCompany=()=>"company";` }));
  } }],
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const settings = origin + '/settings?section=connections';
  const callback = '#connection_state=sample&connection_code=example';
  let connected = false;
  let exchanges = 0;
  let workspace;
  const starts = [];
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.url() === settings) return route.fulfill({ contentType: 'text/html', body: '<body><script src="/test.js"></script></body>' });
    if (request.url() === origin + '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
    if (request.url() === 'https://provider.example.test/?state=sample') return route.fulfill({ status: 302, headers: { location: settings + callback } });
    if (request.url() !== origin + '/api/connections') return route.abort();
    assert.equal(request.headers().authorization, 'Bearer sample');
    const { action, company, code, state } = request.postDataJSON();
    assert.equal(company, 'company');
    if (action === 'admin') return route.fulfill({ json: {
      plaid: { environment: 'sandbox', items: [
        { name: 'Example Bank', accounts: 2, posted: 42, pending: 3, quiet_accounts: 1, last_success: '2026-06-30T12:00:00Z',
          latest_posted: '2026-06-12', stale: true, error: null },
      ] },
      apps: [{ id: 'sample', name: 'Example', ready: true }, { id: 'gusto', name: 'Gusto', ready: true, ownerId: 'owner' }],
      roles: { member: ['sample'], owner: ['gusto'] }, members: {},
    } });
    if (action === 'statuses') return route.fulfill({ json: {
      owner: { sample: connected ? 'connected' : 'disconnected' }, member: { sample: 'paused' },
    } });
    if (workspace && action === 'start') {
      starts.push(request.postDataJSON().edit);
      return route.fulfill({ status: 403 });
    }
    if (workspace && action === 'list') return route.fulfill({ json: [workspace] });
    if (action === 'start') return route.fulfill({ json: { url: 'https://provider.example.test/?state=sample' } });
    if (action === 'finish') {
      assert.equal(code, 'example');
      assert.equal(state, 'sample');
      connected = true;
      exchanges++;
    }
    if (action === 'disconnect') connected = false;
    return route.fulfill({ json: [{ id: 'sample', name: 'Example', connected }, { id: 'gusto', name: 'Gusto', connected: true }] });
  });
  await page.goto(settings);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByRole('heading', { name: 'My Connections' }).waitFor();
  await page.getByRole('heading', { name: 'Team Connector Permissions' }).waitFor();
  const feed = page.locator('section.card').filter({ hasText: 'Plaid bank feeds' });
  await feed.getByText('Check activity').waitFor();
  assert.match(await feed.innerText(), /2 accounts · 42 posted · 3 pending/);
  assert.match(await feed.innerText(), /1 account has no recent postings/);
  assert.match(await feed.innerText(), /Latest posting 2026-06-12/);
  assert.equal(await feed.getByRole('button').count(), 0);
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 800 });
  const row = id => page.locator('label').filter({ hasText: id + '@example.test' });
  await page.locator('summary').filter({ hasText: 'Example' }).click();
  await row('owner').getByText('Not connected').waitFor();
  await row('member').getByText('Paused').waitFor();
  assert.equal(await row('member').locator('select option:checked').innerText(), 'Default (allowed)');
  await row('other').getByText('Status unavailable').waitFor();
  const gusto = page.locator('details').filter({ hasText: 'Gusto' });
  await gusto.locator('summary').click();
  assert.equal(await gusto.getByRole('checkbox').count(), 0);
  assert.equal(await gusto.getByRole('combobox').count(), 1);
  assert.match(await gusto.innerText(), /owner@example.test/);
  assert.equal(await gusto.locator('select option:checked').innerText(), 'Default (off)');
  await button('Manage Gusto').waitFor();
  assert.equal(await button('View pay schedules').count(), 0);
  await button('Connect Example').click();
  await button('Manage Example').waitFor();
  assert.equal(page.url(), settings);
  await page.reload();
  await page.locator('summary').filter({ hasText: 'Example' }).click();
  await row('owner').getByText('Connected', { exact: true }).waitFor();
  await button('Manage Example').click();
  await button('Disconnect Example').click();
  await row('owner').getByText('Not connected').waitFor();
  await button('Connect Example').waitFor();
  await page.goto('about:blank');
  await page.goto(settings + callback);
  await page.getByRole('alert').waitFor();
  assert.equal(exchanges, 1);
  for (const [connected, edit] of [[false, false], [false, undefined], [true, false], [true, true]]) {
    workspace = { id: 'workspace', name: 'Google Workspace', connected, edit };
    await page.goto(settings);
    const section = page.getByRole('region', { name: workspace.name });
    await section.waitFor();
    assert.equal(await section.getByRole('button').count(), 1);
    if (connected) await button('Manage Google Workspace').click();
    const label = !connected ? 'Connect' : edit ? 'Change account' : 'Update permissions';
    await button(label + ' Google Workspace').click();
    await page.getByRole('alert').waitFor();
  }
  assert.deepEqual(starts, [true, false, true, true]);
  assert.deepEqual(errors, []);
  console.log('PASS personal connection, callback cleanup, reload, disconnect and replay denial');
} finally {
  await browser.close();
}
