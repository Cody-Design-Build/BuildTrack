// Real collection UI and owner RPCs. Substitute only the authenticated transport.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { db, company, owner, creator } from '../supabase/tests/surface-fixture.mjs';

await db.query("insert into auth.sessions values ('sample',$1)",[owner]);
await db.query("select set_config('test.uid',$1,false),set_config('test.session_id','sample',false)",[owner]);
await db.query(`insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','j6','{"id":"j6","name":"Sample job"}'),
  ($1,'team','u1','{"id":"u1","name":"Sample worker"}')`,[company]);
await db.exec('set role authenticated');
const depot=(await db.query("select public.create_collection($1,'Depots',array['Name']) as id",[company])).rows[0].id;
const depotRow=(await db.query("select public.write_collection_row($1,$2,null,null,array['Central shop']) as id",[company,depot])).rows[0].id;
process.env.VITE_TEST_SURFACES = '1';
const server = await createServer({ server: { host:'127.0.0.1', port:0, hmr:false }, logLevel:'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const [width,radius] of [[1440,0],[390,12]]) {
    const context = await browser.newContext({viewport:{width,height:860}});
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await context.route(/\/src\/(custom-collections\.ts|pages\/Settings\.tsx)(\?.*)?$/, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/^import .* from "\/src\/cloud.ts.*";$/m, `
        const currentCompany = () => '${company}';
        const cloud = { rpc: async (name,args) => (await fetch('/sample/' + name, { method:'POST',body:JSON.stringify(args) })).json() };
        const useCloudStatus = () => ({status:'online'});
        cloud.auth = { getUser: async () => ({data:{}}) };
        const companyTeam = async () => [{role:'owner',email:'owner@example.org'}];
      `);
      await route.fulfill({response,body});
    });
    await context.route('**/sample/**',async route => {
      const req = route.request();
      const name = req.url().split('/').pop();
      const args = JSON.parse(req.postData());
      const queries = {
        custom_collections:['custom_collections($1)',[args.company]],
        create_collection:['create_collection($1,$2,$3)',[args.company,args.name,args.fields]],
        define_collection:['define_collection($1,$2,$3::jsonb,$4)',[args.company,args.name,JSON.stringify(args.definitions),args.collection]],
        collection_rows:['collection_rows($1,$2)',[args.company,args.collection]],
        write_collection_row:['write_collection_row($1,$2,$3,$4,$5)',[args.company,args.collection,args.item,args.expected,args.values_list]],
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
    const name = 'Equipment ' + width;
    await page.goto(server.resolvedUrls.local[0]+'settings?section=collections');
    await button('New collection').waitFor();
    await page.evaluate(px => document.documentElement.style.setProperty('--radius',px+'px'),radius);
    await page.waitForFunction(px => getComputedStyle(Array.from(document.querySelectorAll("button")).find(el => el.textContent === "New collection")).borderTopLeftRadius === px, radius ? "9px":"0px");
    await button('New collection').click();
    await page.getByLabel('Collection name').fill(name);
    await page.getByLabel('Field 1').fill('Asset');
    await button('Add field').click();
    await page.getByLabel('Field 2',{exact:true}).fill('asset');
    assert.ok(await button('Review changes').isDisabled());
    await page.getByLabel('Field 2',{exact:true}).fill('Location');
    const save = async () => {
      await button('Review changes').click();
      await button('Save').click();
    };
    await save();
    await button('New row').click();
    await page.getByLabel('Asset',{exact:true}).fill('Drill');
    await page.getByLabel('Location',{exact:true}).fill('Shop');
    await save();
    await button('Edit row 1').click();
    await page.getByLabel('Location',{exact:true}).fill('Truck');
    await save();
    await page.getByText('Truck',{exact:true}).waitFor();
    await button('Add fields').click();
    const typed = [['Job link','job'],['Custodian','employee'],['Next service','date'],['Value','currency'],['Count','number'],['Condition','select'],['Depot','collection']];
    for(const [i,[label,type]] of typed.entries()){
      if(i)await button('Add field').click();
      await page.getByLabel('Field '+(i+3),{exact:true}).fill(label);
      await page.getByLabel('Type '+(i+3),{exact:true}).selectOption(type);
    }
    await page.getByRole('combobox',{name:'Linked collection'}).selectOption(depot);
    await page.getByLabel(/Choices/).fill('Ready\nIn service');
    await save();
    await button('Edit row 1').click();
    const input=label=>page.getByLabel(label,{exact:true});
    assert.equal(await input('Asset').inputValue(),'Drill');
    await input('Job link').selectOption('j6');
    await input('Custodian').selectOption('u1');
    await input('Depot').selectOption(depotRow);
    await input('Next service').fill('2028-01-02');
    await input('Count').fill('2');
    await input('Condition').selectOption('Ready');
    await input('Value').fill('1.234');
    assert.ok(await button('Review changes').isDisabled());
    await input('Value').fill('14.30');
    await save();
    await page.getByText('Ready',{exact:true}).waitFor();
    await page.getByText('Central shop',{exact:true}).waitFor();
    assert.equal(await page.getByText('Unavailable link',{exact:true}).count(),0);
    console.log('PASS append, typed fields, job and team links, reviewed updates',width);
    await button('Add to surface').click();
    await button('Save page').click();
    await page.getByText(/^Saved to /).waitFor();
    const library = await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('buildtrack.surfaces.v1:'))?.[1]);
    assert.ok(library.includes('"source":"custom"') && !library.includes('Truck'));
    await page.keyboard.press('Escape');
    const [surface] = JSON.parse(library);
    const [saved] = surface.versions[0].pages;
    const viewer = await context.newPage();
    viewer.setDefaultTimeout(10000);
    viewer.on('pageerror', e => errors.push(e.message));
    await viewer.goto(server.resolvedUrls.local[0]+'surface/'+surface.id+'/'+saved.id);
    await viewer.getByText('Truck',{exact:true}).waitFor();
    await viewer.getByText('Central shop',{exact:true}).waitFor();
    await viewer.getByRole('searchbox').fill('other');
    await viewer.getByText('No matching records.').waitFor();
    await viewer.getByRole('searchbox').fill('');
    const focus = () => viewer.evaluate(() => window.dispatchEvent(new Event('focus')));
    const unavailable = async () => {
      await viewer.getByText(/Collection unavailable/).waitFor();
      assert.doesNotMatch(await viewer.locator('body').innerText(), /Truck|Drill|Location|1 record/);
    };
    await db.query("select set_config('test.uid',$1,false)",[creator]);
    await focus();
    await unavailable();
    await db.exec('reset role');
    const role = crypto.randomUUID();
    await db.query("insert into permissions.roles values ($1,$2,$3)",[company,role,name]);
    await db.query('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
    await db.query("insert into permissions.grants(company_id,role_id,resource,action) values ($1,$2,$3,'read')",
      [company,role,'custom.'+saved.view.collection]);
    await db.query('insert into permissions.enforcement values ($1) on conflict do nothing',[company]);
    await db.exec('set role authenticated');
    await focus();
    await viewer.getByText('Truck',{exact:true}).waitFor();
    assert.doesNotMatch(await viewer.locator('body').innerText(),/Central shop/);
    await db.exec('reset role');
    await db.query('delete from permissions.grants where role_id=$1',[role]);
    await db.exec('set role authenticated');
    await focus();
    await unavailable();
    await db.query("select set_config('test.uid',$1,false)",[owner]);
    await viewer.close();
    console.log('PASS saved collection view, member denial, grant and revocation',width);
    await button('Delete row 1').click();
    await button('Delete row').click();
    await page.getByText('No rows yet.').waitFor();
    await button('All collections').click();
    await button('Open '+name).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button('Open '+name).click();
    await button('New row').click();
    await page.getByLabel('Asset',{exact:true}).fill('Pending');
    const check = async () => {
      const response = page.waitForResponse(r => r.url().endsWith('/sample/custom_collections'));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await response;
    };
    await check();
    assert.equal(await page.getByLabel('Asset',{exact:true}).inputValue(), 'Pending');
    await db.query("select set_config('test.uid',$1,false)",[creator]);
    await check();
    await page.getByText(/Access changed/).waitFor();
    assert.equal(await page.getByLabel('Asset',{exact:true}).count(),0);
    assert.equal(await button('New collection').count(),0);
    await db.query("select set_config('test.uid',$1,false)",[owner]);
    assert.deepEqual(errors,[]);
    await context.close();
    console.log('PASS collection creation, field validation and reviewed row operations', width, radius);
  }
} finally {
  await browser.close();
  await server.close();
  await db.close();
}
