import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage({ viewport: {width: 1500, height: 900} });
  p.setDefaultTimeout(8000);
  await p.goto('http://127.0.0.1:5197/settings?section=document-templates&secret=discard');
  await p.getByLabel('Open Agent', { exact: true }).click();
  await p.getByText('Open field').click();
  await p.getByLabel('Edit Home Improvement Contract').click();
  const editor = p.getByLabel('Page text', {exact:true});
  await editor.fill('Unsaved working copy');
  async function send(label) {
    const sent = p.waitForRequest(r => r.url().endsWith('/api/send'));
    await p.getByLabel('Message', {exact:true}).fill('What page is this?');
    await p.getByRole('button', {name:'Send',exact:true}).click();
    const {page} = (await sent).postDataJSON();
    assert.equal(page.label, label);
    assert.ok(!page.scope.includes('discard'));
    await p.getByText('Page: ' + label, {exact:true}).last().waitFor();
    await p.getByText(/^Working /).waitFor({state:'hidden'});
    return page;
  }
  const title = 'Settings · Document templates · Home Improvement Contract';
  const first = await send(title);
  assert.equal(JSON.parse(first.scope).view.target.path, 'pages/construction-agreement.md');
  assert.equal(JSON.parse(first.rows[0]).text,'Unsaved working copy');
  await p.getByLabel('Open session settings').click();
  await p.getByText('Open full workspace').click();
  await p.getByText('Return to Settings').waitFor();
  assert.deepEqual((await send(title)).rows,first.rows);
  await p.getByText('Return to Settings').click();
  assert.equal(await editor.inputValue(),'Unsaved working copy');
  // Exercise the real review component against the open editor with a local approval transport.
  await p.evaluate(async () => {
    const { ActionReview, el, createRoot, MemoryRouter } = await import('/scripts/settings-review-fixture.ts');
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;inset:0 auto auto 30%;z-index:100;background:white';
    const root = createRoot(host);
    window.review = (tool, args, source = 'page') => {
      const action = {id:crypto.randomUUID(),source,tool,args,conversation:'demo',expires:Date.now()+60000};
      root.render(el(MemoryRouter, {}, el(ActionReview, {key:action.id,owner:'demo',action,
        request: async (_, body) => {window.reply = body.reply;} })));
    };
    window.review('controls',{});
    window.finish = () => root.unmount();
  });
  const approve = p.getByRole('button',{name:'Approve once'});
  await approve.click();
  const id = await p.evaluate(() => window.reply.controls.find(c => c.label === 'Page text').id);
  await p.evaluate(id => window.review('fill', {id,find:'working',value:'revised'}),id);
  await approve.click();
  await p.waitForFunction(() => document.querySelector('[data-template-source]').value === 'Unsaved revised copy');
  await p.evaluate(id => window.review('fill', {id,find:'revised',value:'stale'}),id);
  await p.getByText(/This control changed/).waitFor();
  assert.ok(await approve.isDisabled());
  await p.evaluate(() => window.review('gusto_update_payroll', { entries: [{ amount: '1234.56', memo: 'x'.repeat(900) + 'Last entry' }] }, 'gusto'));
  await p.getByText('Review Gusto request').waitFor();
  const review = p.getByLabel('Review Agent action');
  await review.getByText('1234.56', {exact: true}).waitFor();
  await review.getByText(/Last entry$/).waitFor();
  await review.getByText('Technical details').click();
  assert.equal(JSON.parse(await review.locator('pre').innerText()).entries[0].memo, 'x'.repeat(900) + 'Last entry');
  assert.equal(await p.getByRole('button', {name:/Allow for this chat|Always allow/}).count(), 0);
  await approve.click();
  await p.waitForFunction(() => window.reply === true);
  await p.evaluate(() => window.finish());
  assert.equal(await editor.inputValue(),'Unsaved revised copy');
  await p.getByRole('button',{name:'Save version',exact:true}).click();
  await p.getByLabel('Edit Home Improvement Contract').click();
  assert.equal(await editor.inputValue(), 'Unsaved revised copy');
  const saved = await send(title);
  assert.notEqual(JSON.parse(saved.scope).view.target.version, 'standard');
  assert.equal(JSON.parse(saved.scope).view.target.unsaved, false);
  await p.getByText('Advanced · Template kits and version history').click();
  await p.getByLabel('Version 1',{exact:true}).getByRole('button',{name:'Preview'}).click();
  const show = p.getByLabel('Version 1',{exact:true}).getByRole('combobox',{name:'Show'});
  await show.selectOption('page:cover-letter');
  const preview = await send('Settings · Document templates · Cover letter');
  assert.equal(JSON.parse(preview.scope).view.target.path,'pages/cover-letter.md');
  assert.equal(JSON.parse(preview.scope).view.target.number,1);
  await p.getByRole('button',{name:'General',exact:true}).click();
  const general = await send('Settings · General');
  assert.equal(JSON.parse(general.scope).view.section, 'general');
  assert.deepEqual(general.rows, []);
  console.log('PASS settings target, draft, expansion and section reset');
} finally {
  await browser.close();
}
