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
  const { page } = (await sent).postDataJSON();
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
  await p.getByRole('button', { name: 'Save sidebar', exact: true }).click();
  await p.waitForURL(/\/surface\/[^/]+\/review$/);
  await p.reload();
  await p.getByText('Weekly review', { exact: true }).first().waitFor();
  await p.getByText("Edit sidebar", { exact: true }).click();
  await editor.fill(source);
  await p.getByText("Save sidebar", { exact: true }).click();
  await p.getByRole("link", { name: "Two-week lookahead" }).click();
  await p.getByRole("heading", { name: "Two-week lookahead" }).waitFor();
  await p.getByText("Restore previous", { exact: true }).click();
  await p.getByRole("heading", { name: "Weekly review" }).waitFor();
  await p.getByLabel("Switch apps").first().click();
  await p.getByText("Planning", { exact: true }).last().waitFor();
  console.log('PASS Surface editor context, reviewed fill, stale edit rejection and member save');
} finally {
  await browser.close();
}
