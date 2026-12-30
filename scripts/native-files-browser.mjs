// Real Files page, migrations and RLS. Only the Supabase transport and object bytes are simulated.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const db = new PGlite();
await db.exec(readFileSync('supabase/tests/mock-supabase.sql', 'utf8'));
for (const file of readdirSync('supabase/migrations')
  .filter((f) => f.endsWith('.sql'))
  .sort())
  await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
const user = '11111111-1111-1111-1111-111111111111';
await db.exec(`
select public.invite_owner('owner@example.org','Example Company');
insert into auth.users(id,email) values ('${user}','owner@example.org');
insert into auth.sessions values('test','${user}');
select set_config('test.uid','${user}',false),set_config('test.email','owner@example.org',false),set_config('test.session_id','test',false);
set role authenticated;
select public.accept_invites();
reset role;
insert into files_private.rollout select id,'${user}' from public.companies;
insert into files_private.spaces(company_id,pilot_user) select id,'${user}' from public.companies;
set role authenticated;
`);
const company = (await db.query('select company_id from public.workspace_access()')).rows[0].company_id;
const objects = new Map();
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(
      /\/src\/(useFilesAccess\.ts|plugins\/documents\/(Files\.tsx|native-storage\.ts))(\?.*)?$/,
      async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /^import .* from "\/src\/cloud.ts.*";$/m,
          `
    const currentCompany=()=>'${company}';
    const cloud={rpc:async (fn,args)=>(await fetch('/test/'+fn,{method:'POST',body:JSON.stringify(args)})).json(),
      storage:{from:bucket=>({
      upload:async (key,file)=>({error:!(await fetch('/test/'+bucket+'/'+key,{method:'POST',body:file})).ok}),
      download:async key=>({data:await (await fetch('/test/'+bucket+'/'+key)).blob()})})}};
  `,
        );
        await route.fulfill({ response, body });
      },
    );
    await page.route('**/test/**', async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname.slice(6);
      if (path.startsWith('native-files/')) {
        const key = path.slice('native-files/'.length);
        if (req.method() === 'POST') {
          const bytes = req.postDataBuffer();
          await db.query(
            "insert into storage.objects(bucket_id,name,metadata) values('native-files',$1,$2)",
            [key, { size: bytes.length }],
          );
          objects.set(key, bytes);
          return route.fulfill({ status: 200, body: '' });
        }
        assert.equal(
          (await db.query("select id from storage.objects where bucket_id='native-files' and name=$1", [key]))
            .rows.length,
          1,
        );
        return route.fulfill({ body: objects.get(key) });
      }
      const args = req.postDataJSON();
      try {
        const data =
          path === 'files_access'
            ? await db.query('select public.files_access($1) r', [company])
            : await db.query('select public.native_files($1,$2) r', [company, args.command]);
        return route.fulfill({ json: { data: data.rows[0].r } });
      } catch (e) {
        return route.fulfill({ json: { error: { message: e.message, code: e.code } } });
      }
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const folder = 'Plans ' + width;
    const file = 'Sample ' + width + '.txt';
    const action = async (name, op) => {
      await button('Actions for ' + name).click();
      await page.getByRole('menuitem', { name: op, exact: true }).click();
    };
    await page.goto(server.resolvedUrls.local[0] + 'files');
    await page.getByRole('navigation', { name: 'File sources' }).getByText('Pilot files').waitFor();
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill(folder);
    await button('Create folder').click();
    await button(folder).click();
    await page
      .locator('section input[type=file]')
      .setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from('example') });
    await button(file).click();
    const [download] = await Promise.all([page.waitForEvent('download'), button('Download').click()]);
    assert.equal(readFileSync(await download.path(), 'utf8'), 'example');
    await page.keyboard.press('Escape');
    await action(file, 'Rename');
    const renamed = 'Revised ' + width + '.txt';
    await page.getByLabel('Name', { exact: true }).fill(renamed);
    await button('Save').click();
    await action(renamed, 'Move');
    await page.getByLabel('Destination').selectOption('');
    await button('Save').click();
    await page.getByText('This folder is empty', { exact: true }).waitFor();
    await page.getByPlaceholder('Search all folders').fill(renamed);
    await action(renamed, 'Move to trash');
    await button('Move to trash').click();
    await button('Trash').click();
    await button('Restore').click();
    await page.getByText('Trash is empty', { exact: true }).waitFor();
    await button('Exit trash').click();
    await button(renamed).waitFor();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const photo = 'Example ' + width + '.png';
    await page
      .locator('section input[type=file]')
      .setInputFiles({ name: photo, mimeType: 'image/png', buffer: png });
    await button(photo).click();
    await page.getByRole('img', { name: photo }).waitFor();
    await page.waitForFunction(() => document.querySelector('[role=dialog] img')?.naturalWidth === 1);
    await page.keyboard.press('Escape');
    await page
      .locator('section input[type=file]')
      .setInputFiles({ name: photo, mimeType: 'image/png', buffer: png });
    await page.getByText(/Name already in use/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS native folders, upload, download, rename, move, search, trash and restore', width);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
  await db.close();
}
