import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.setDefaultTimeout(12000);
  const messages = [];
  p.on('request', (r) => {
    if (r.url().endsWith('/api/send')) messages.push(r.postDataJSON());
  });
  await p.goto('http://127.0.0.1:5197/base/jobs');
  await p.locator('button[aria-label^="Inspect "]').first().click();
  await p.getByText('Ask Agent about this record').click();
  await p.getByText('Open field').click();
  const panel = p.locator('#page-agent');
  const input = panel.getByLabel('Message', {exact:true});
  await input.waitFor();
  assert.equal(await p.locator('header input[aria-label=Search]').count(),0);
  const left = p.getByLabel('Collapse sidebar',{exact:true});
  const right = p.getByLabel('Close Agent',{exact:true});
  const color = button => button.evaluate(el=>getComputedStyle(el).color);
  assert.equal(await color(left),await color(right));
  assert.equal((await left.boundingBox()).x,1400-(await right.boundingBox()).x-(await right.boundingBox()).width);
  assert.equal(await panel.evaluate(el=>el.getBoundingClientRect().top+parseFloat(getComputedStyle(el,'::before').top)),0);
  assert.ok(await panel.evaluate(el=>getComputedStyle(el,'::before').borderLeftColor===getComputedStyle(el).borderLeftColor));
  const checkPicker = async () => {
    const trigger = panel.getByTitle('Switch sessions');
    const anchor = trigger.locator('..');
    await trigger.click();
    const picker = p.getByRole('dialog',{name:'Switch sessions'});
    await picker.waitFor();
    await picker.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const [row, menu] = await Promise.all([anchor.boundingBox(), picker.boundingBox()]);
    assert.ok(Math.abs(menu.x-row.x) < 1 && Math.abs(menu.width-row.width) < 1);
    const bounds = await panel.boundingBox();
    assert.ok(Math.abs(menu.y-row.y-row.height) < 1);
    assert.ok(Math.abs(row.y-bounds.y) < 1 && Math.abs(row.x-bounds.x-1) < 1);
    assert.ok(Math.abs(row.width-bounds.width+1) < 1);
    const history = panel.locator('.overflow-y-auto.overscroll-contain').first();
    assert.ok((await history.boundingBox()).y >= row.y+row.height-1);
    await p.keyboard.press('Escape');
    await picker.waitFor({state:'hidden'});
    const scroll = await history.evaluate(node => {
      node.firstElementChild.style.minHeight = '200vh';
      node.scrollTop = 200;
      return node.scrollTop;
    });
    assert.ok(scroll > 0);
    assert.equal((await anchor.boundingBox()).y, row.y);
    await history.evaluate(node => node.firstElementChild.style.removeProperty('min-height'));
  };
  await checkPicker();
  const measure = () => input.evaluate(node => {
    const form = node.form;
    const panel = node.closest('aside');
    return {
      gap: panel.getBoundingClientRect().bottom - form.getBoundingClientRect().bottom,
      height: node.clientHeight, scroll: node.scrollHeight,
      padding: parseFloat(getComputedStyle(form).paddingTop),
      font: getComputedStyle(node).fontFamily,
      shadow: getComputedStyle(form).boxShadow,
      radius: getComputedStyle(form).borderRadius,
      send: getComputedStyle(form.querySelector('[type=submit]')).borderRadius,
    };
  });
  await p.evaluate(()=>document.documentElement.style.setProperty('--radius','0px'));
  const initial = await measure();
  assert.ok(initial.gap >= 0 && initial.gap < 24, JSON.stringify(initial));
  assert.equal(initial.radius,'0px');
  assert.equal(initial.send,'0px');
  await input.fill('line\n'.repeat(4));
  const growing = await measure();
  assert.ok(growing.height > initial.height, JSON.stringify({initial,growing}));
  await input.fill('line\n'.repeat(50));
  const capped = await measure();
  assert.ok(capped.scroll > capped.height && capped.height <= 270);
  assert.equal(capped.gap,initial.gap);
  await input.fill('');
  assert.equal((await measure()).height,initial.height);
  await p.evaluate(()=>document.documentElement.style.setProperty('--radius','12px'));
  assert.equal((await measure()).radius,'12px');
  await p.setViewportSize({width:390,height:740});
  await p.evaluate(()=>{
    const root=document.documentElement;
    root.dataset.density='compact';
    root.dataset.surface='flat';
    root.style.setProperty('--app-font','monospace');
  });
  await input.fill('wrapped words '.repeat(100));
  await checkPicker();
  const phone = await measure();
  assert.ok(phone.gap >= 0 && phone.gap < 24 && phone.scroll > phone.height, JSON.stringify(phone));
  assert.equal(phone.shadow,'none');
  assert.match(phone.font,/monospace/);
  await p.evaluate(()=>document.documentElement.dataset.density='spacious');
  assert.ok((await measure()).padding > phone.padding);
  await p.setViewportSize({width:1400,height:900});
  const send = async () => {
    await panel.getByLabel('Message', { exact: true }).fill('What page is this?');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await send();
  await panel.getByText(/^Page: Base/).waitFor();
  const rename = panel.getByLabel('Rename current session');
  const checkControls = async () => {
    await p.mouse.move(0,0);
    const pencil = rename.locator('svg');
    assert.equal(await pencil.evaluate(el=>getComputedStyle(el).opacity),'1');
    const edit = await pencil.boundingBox();
    const arrow = await panel.getByTitle('Switch sessions').locator('svg').boundingBox();
    const plus = await panel.getByTitle('New session',{exact:true}).locator('svg').boundingBox();
    assert.ok(plus.x>arrow.x && Math.abs(plus.y-arrow.y)<1);
    assert.ok(Math.abs(edit.y+edit.height/2-arrow.y-arrow.height/2)<1);
    assert.equal(await rename.evaluate(el=>getComputedStyle(el.nextElementSibling).borderLeftWidth),'1px');
  };
  await checkControls();
  await rename.click();
  await panel.getByLabel('New session name').fill('Sample title spanning two lines in the narrow session panel');
  await panel.getByLabel('New session name').press('Enter');
  await panel.getByTitle('Sample title spanning two lines in the narrow session panel').waitFor();
  await checkControls();
  await p.setViewportSize({width:390,height:740});
  await checkControls();
  await p.setViewportSize({width:1400,height:900});
  await checkPicker();
  await input.fill('Keep this draft');
  await panel.getByTitle('Switch sessions').click();
  const sessions = p.getByRole('dialog',{name:'Switch sessions'});
  const currentRow = sessions.locator('button[aria-pressed=true][aria-description]').locator('..');
  const settle = currentRow.getByRole('button',{name:/^Settle Sample title/});
  await settle.click();
  await settle.waitFor({state:'detached'});
  await sessions.getByRole('button',{name:'Settled',exact:true}).click();
  const reopen = currentRow.getByRole('button',{name:/^Reopen Sample title/});
  await reopen.click();
  await reopen.waitFor({state:'detached'});
  await sessions.getByRole('button',{name:'Active',exact:true}).click();
  await settle.waitFor();
  await p.keyboard.press('Escape');
  assert.equal(await input.inputValue(),'Keep this draft');
  assert.equal(messages[0].page.rows.length, 1);
  assert.equal(await panel.getByLabel('Page context').count(),0);
  await p.getByText(/Clear selection ·/).click();
  await p.getByLabel('Search records').fill('unlikely-match-0000');
  await send();
  await panel.getByText(/^Page: Base/).nth(1).waitFor();
  assert.equal(messages[1].page.rows.length,0);
  await p.getByLabel('Switch apps').filter({visible:true}).first().click();
  await p.getByRole('menuitem',{name:'BuildTrack'}).click();
  await p.locator('#main-sidebar').getByRole('link',{name:'Jobs',exact:true}).click();
  await p.waitForURL('**/jobs**');
  await send();
  await panel.getByText('Page: Surface · Jobs').waitFor();
  assert.equal(messages[2].id, messages[1].id);
  assert.equal(JSON.parse(messages[2].page.scope).path,'/jobs');
  await panel.getByLabel('Open session settings').click();
  await panel.getByText('Open full workspace').click();
  await p.getByText('Page: Surface · Jobs').waitFor();
  console.log('PASS automatic selected row, filter, route change and session handoff');
} finally {
  await b.close();
}
