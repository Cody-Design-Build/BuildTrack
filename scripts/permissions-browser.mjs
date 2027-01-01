// Real owner UI, role proposals and approval RPCs. Substitute only the authenticated transport.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { db, company, owner, creator } from '../supabase/tests/surface-fixture.mjs';

await db.query("insert into auth.sessions values ('sample',$1)",[owner]);
await db.query("select set_config('test.uid',$1,false),set_config('test.session_id','sample',false)",[owner]);
await db.query(`insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','oak','{"id":"oak","name":"Oak Street"}'),
  ($1,'jobs','pine','{"id":"pine","name":"Pine Street"}')`,[company]);
await db.exec('set role authenticated');
const server = await createServer({ server: { host:'127.0.0.1', port:0, hmr:false }, logLevel:'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const [width,radius] of [[1440,0],[390,12]]) {
    const page = await browser.newPage({viewport:{width,height:860}});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/\/src\/(lib\/useIsAdmin\.ts|pages\/PermissionsSettings\.tsx)(\?.*)?$/, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/^import .* from "\/src\/cloud.ts.*";$/m, `
        const currentCompany = () => '${company}';
        const cloud = { rpc: async (name,args) => (await fetch('/sample/' + name, { method:'POST',body:JSON.stringify(args) })).json() };
        const signedInAccount = () => ({email:'owner@example.org'});
        const companyTeam = async () => [{role:'owner',email:'owner@example.org'}];
      `);
      await route.fulfill({response,body});
    });
    await page.route('**/sample/**',async route => {
      const req = route.request();
      const name = req.url().split('/').pop();
      const args = JSON.parse(req.postData());
      const queries = {
        permissions_state:['permissions_state($1)',[company]],
        propose_permissions:['propose_permissions($1,$2,$3)',[company,args.revision,args.change]],
        apply_permissions:['apply_permissions($1,$2)',[company,args.proposal]],
        discard_permissions:['discard_permissions($1,$2)',[company,args.proposal]],
      };
      const [sql,params] = queries[name];
      try {
        const data = (await db.query('select public.'+sql+' as value',params)).rows[0].value;
        await route.fulfill({json:{data,error:null}});
      } catch (error) {
        console.error(error.message);
        await route.fulfill({json:{error:{message:error.message}}});
      }
    });
    const button = name => page.getByRole('button',{name,exact:true});
    const name = 'Manager ' + width;
    await page.goto(server.resolvedUrls.local[0]+'settings?section=permissions');
    await button('New role').waitFor();
    await page.evaluate(px => document.documentElement.style.setProperty('--radius',px+'px'),radius);
    await page.waitForFunction(px => getComputedStyle(Array.from(document.querySelectorAll("button")).find(el => el.textContent === "New role")).borderTopLeftRadius === px, radius ? "9px":"0px");
    assert.equal(await button('New role').evaluate(el => getComputedStyle(el).borderTopLeftRadius), radius ? '9px':'0px');
    await button('New role').click();
    await page.getByLabel('Role name').fill(name);
    await page.getByLabel(new RegExp(creator)).check();
    await page.getByLabel('jobs / read_assigned',{exact:true}).selectOption('review');
    await page.getByText('Assigned actions grant no access until you select jobs.').waitFor();
    await page.getByLabel('Find jobs').fill('oak');
    await page.getByLabel('Oak Street (oak)').check();
    assert.equal(await page.getByLabel('Pine Street (pine)').count(),0);
    await page.getByLabel('jobs.financials / read',{exact:true}).selectOption('disabled');
    await button('Review changes').click();
    const approve = button('Approve change');
    await approve.waitFor();
    await page.getByText('Jobs after · Oak Street (oak)').waitFor();
    assert.ok(await approve.evaluate(el => !!el.closest('[data-agent-ui]')));
    await approve.evaluate(el => el.click());
    assert.equal((await db.query('select public.permissions_state($1) as state',[company])).rows[0].state.roles.length,0);
    await approve.click();
    await button('Edit '+name).waitFor();
    await page.getByLabel('Preview member').selectOption(creator);
    await page.getByText('jobs / read_assigned · Agent review · '+name).waitFor();
    await page.getByText('Selected jobs · Oak Street (oak)').waitFor();
    await button('Edit '+name).click();
    assert.ok(await page.getByLabel('Oak Street (oak)').isChecked());
    await page.getByLabel('jobs / read',{exact:true}).selectOption('disabled');
    await button('Review changes').click();
    await approve.click();
    await page.getByLabel('Preview member').selectOption(creator);
    await page.getByText('A broader grant covers all jobs for this action.').waitFor();
    await button('Edit '+name).click();
    await button('Review deletion').click();
    await button('Discard proposal').click();
    await page.getByText('Proposal discarded.').waitFor();
    await button('Edit '+name).click();
    await button('Review deletion').click();
    await approve.click();
    await page.getByText('Create a role to group actions and assign members.').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS role editor, trusted approval, preview, discard, deletion', width, radius);
  }
} finally {
  await browser.close();
  await server.close();
  await db.close();
}
