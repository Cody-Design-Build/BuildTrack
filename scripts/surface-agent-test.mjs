// Run with the offline scripts/native-agent.mjs harness.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  p.setDefaultTimeout(8000);
  await p.goto((process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197') + '/surface/new');
  const editor = p.getByLabel('Surface definition');
  const source = await editor.inputValue();
  await p.getByText("Preview pages", { exact: true }).click();
  await p.getByRole("heading", { name: "Morning dashboard" }).waitFor();
  await p.getByText("Hide preview", { exact: true }).click();
  await p.getByLabel('Open Agent', { exact: true }).click();
  await p.getByText('Open field').click();
  const sent = p.waitForRequest(r => r.url().endsWith('/api/send'));
  await p.getByLabel('Message', { exact: true }).fill('What page is this?');
  await p.getByRole('button', { name: 'Send', exact: true }).click();
  const { page, surfaceEnabled } = (await sent).postDataJSON();
  assert.equal(surfaceEnabled, true);
  assert.equal(page.label, 'Surface · Sidebar editor');
  assert.equal(JSON.parse(page.scope).view.unsaved, false);
  assert.equal(page.rows.map(row => JSON.parse(row).text).join(''), source);
  await p.getByText('Page: ' + page.label, { exact: true }).last().waitFor();
  await p.getByText(/^Working /).waitFor({ state: 'hidden' });

  // Exercise the real approved control path with an offline review transport.
  await p.evaluate(async () => {
    const { ActionReview, el, createRoot, MemoryRouter } = await import('/scripts/settings-review-fixture.ts');
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;inset:0 auto auto 30%;z-index:100;background:white';
    const root = createRoot(host);
    window.review = (tool, args) => {
      const action = {id:crypto.randomUUID(),source:'page',tool,args,conversation:'demo',expires:Date.now()+60000};
      root.render(el(MemoryRouter, {}, el(ActionReview, {key:action.id,owner:'demo',action,
        request: async (_, body) => {window.reply = body.reply;} })));
    };
    window.review('controls',{});
    window.finish = () => root.unmount();
  });
  const approve = p.getByRole('button',{name:'Approve once'});
  await approve.click();
  const id = await p.evaluate(() => window.reply.controls.find(c => c.label === 'Surface definition').id);
  const next = JSON.stringify({ name: 'Planning', pages: [{ id: 'review', title: 'Weekly review', blocks: [] }] });
  await p.evaluate(([id, value]) => window.review('fill', { id, value }), [id, next]);
  await approve.click();
  assert.equal(await editor.inputValue(), next);
  await p.evaluate(id => window.review('fill', { id, value: 'stale' }), id);
  await p.getByText(/This control changed/).waitFor();
  assert.ok(await approve.isDisabled());
  await p.evaluate(() => window.finish());
  assert.equal(await editor.inputValue(), next);
  assert.ok(p.url().endsWith('/surface/new'));
  await p.getByRole('button', { name: 'Save surface', exact: true }).click();
  await p.waitForURL(/\/surface\/[^/]+\/review$/);
  await p.reload();
  await p.getByText('Weekly review', { exact: true }).first().waitFor();
  await p.getByText("Edit surface", { exact: true }).click();
  await editor.fill(source);
  await p.getByText("Save surface", { exact: true }).click();
  const switcher = p.locator('#main-sidebar').getByLabel('Switch apps');
  const menu = p.locator('#main-sidebar').getByRole('navigation', { name: 'View pages' });
  await menu.getByRole('link', { name: 'Jobs', exact: true }).click();
  await p.waitForURL(url => url.pathname === '/jobs');
  assert.equal(await switcher.innerText(), 'Surface 2');
  await p.getByLabel('Open Agent', {exact:true}).click();
  await p.getByText('Open field').click();
  await p.getByLabel('Message', {exact:true}).waitFor();
  await switcher.click();
  await p.getByRole('menuitem', {name:'Create with Agent'}).click();
  assert.match(await p.getByLabel('Message', {exact:true}).inputValue(), /Surface 2/);
  const ask = p.waitForRequest(r => r.url().endsWith('/api/send'));
  await p.getByLabel('Message', {exact:true}).fill('Which view am I using?');
  await p.getByRole('button',{name:'Send',exact:true}).click();
  const { activeView } = (await ask).postDataJSON();
  assert.equal(activeView.page, 'jobs');
  assert.deepEqual(Object.keys(activeView).sort(), ['id', 'page']);
  await p.getByText(/^Working /).waitFor({state:'hidden'});
  await p.reload();
  await menu.waitFor();
  assert.equal(await menu.getByText('Back to Surface').count(), 0);
  await switcher.click();
  await p.getByRole('menuitem', {name:'BuildTrack',exact:true}).click();
  await p.waitForURL(url => url.pathname === '/');
  assert.equal(await switcher.innerText(), 'BuildTrack');
  await p.getByRole("menu").waitFor({ state: "detached" });
  await switcher.click();
  await p.getByRole('menuitem', {name:'Surface 2',exact:true}).click();
  await p.setViewportSize({width:390, height:844});
  await p.getByRole('navigation', {name:'Main (phone)'}).getByText('Morning dashboard').waitFor();
  await p.setViewportSize({width:1500, height:900});
  await menu.waitFor();
  await menu.getByRole("link", { name: "Two-week lookahead" }).click();
  await p.getByRole("heading", { name: "Two-week lookahead" }).waitFor();
  await p.getByText("Restore previous", { exact: true }).click();
  await p.getByRole("heading", { name: "Weekly review" }).waitFor();
  await p.getByLabel("Switch apps").first().click();
  await p.getByText("Planning", { exact: true }).last().waitFor();
  const bookmark = p.url();
  const settings = new URL('/settings?section=plugins', bookmark).href;
  await p.goto(settings);
  const toggle = p.getByRole('switch', { name: 'Personal sidebars' });
  await toggle.click();
  await p.reload();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await p.getByLabel('Switch apps').first().click();
  await p.getByRole('menu').waitFor();
  assert.equal(await p.getByText('New surface', { exact: true }).count(), 0);
  for (const route of [bookmark, bookmark + '/edit', new URL('/surface/new', bookmark).href]) {
    await p.goto(route);
    await p.waitForURL(url => url.pathname === '/');
    assert.equal(await editor.count(), 0);
  }
  await p.goto(settings);
  await toggle.click();
  await p.goto(bookmark);
  await p.getByRole('heading', { name: 'Weekly review' }).waitFor();
  console.log('PASS personal switch, blocked deep links and preserved definitions');
  // Start a fresh review outside the editor, with the same store and registry as the app.
  await p.goto(new URL('/', p.url()).href);
  await p.getByLabel('Open Agent', { exact: true }).waitFor();
  await p.evaluate(async () => {
    const { ActionReview, el, createRoot, MemoryRouter, StoreProvider } = await import('/scripts/settings-review-fixture.ts');
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;inset:0 auto auto 0;width:380px;z-index:100;background:white';
    const root = createRoot(host);
    window.review = (tool, args) => {
      const action = {id:crypto.randomUUID(),source:'page',tool,args,conversation:'demo',expires:Date.now()+60000};
      root.render(el(MemoryRouter, {}, el(StoreProvider, {}, el(ActionReview, {key:action.id,owner:'demo',action,
        request: async (_, body) => {window.reply = body.reply;} }))));
    };
  });
  const review = (tool, args) => p.evaluate(([tool, args]) => window.review(tool, args), [tool, args]);
  const definition = { ...JSON.parse(source), layout: 'conversation' };
  await review('sidebar_create', { definition });
  await p.getByText('Morning dashboard', { exact: true }).waitFor();
  await p.getByText(/Conversation-first · Shared sessions/).waitFor();
  await p.getByText('Decline', { exact: true }).click();
  await p.getByText('Declined', { exact: true }).waitFor();
  const list = async () => {
    await review('sidebar_list', {});
    await p.getByText('Share once').click();
    await p.getByText('Approved', { exact: true }).waitFor();
    return p.evaluate(() => window.reply.sidebars);
  };
  assert.equal((await list()).length, 1);
  await review('sidebar_create', { definition });
  await p.getByText('Approve and save').click();
  await p.getByText('Approved', { exact: true }).waitFor();
  const saved = (await list()).find(s => s.name === definition.name);
  assert.ok(saved);
  await review('sidebar_update', { ...saved, definition: { ...definition, name: 'Changed' } });
  await p.getByText('Approve and save').click();
  await p.getByText('Approved', { exact: true }).waitFor();
  await review('sidebar_undo', saved);
  await p.getByText(/Sidebar missing or changed/).waitFor();
  assert.equal((await list()).find(s => s.id === saved.id).name, 'Changed');
  console.log('PASS sidebar preview, decline, create, list, update and stale undo outside editor');
  console.log('PASS Surface editor context, reviewed fill, stale edit rejection and member save');
} finally {
  await browser.close();
}
