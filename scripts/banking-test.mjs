import assert from 'node:assert/strict';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { build as viteBuild } from 'vite';

// Use the app's actual theme, responsive utilities and page components.
const styles = await viteBuild({
  configFile: false, logLevel: 'error', plugins: [tailwindcss()],
  build: { write: false, rollupOptions: { input: 'src/index.css' } },
});
const css = styles.output.find(asset => asset.fileName.endsWith('.css')).source;
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import { Banking } from './src/plugins/records/Banking';
    createRoot(document.getElementById('root')).render(<MemoryRouter><Banking /></MemoryRouter>);` },
  bundle: true, jsx: 'automatic', write: false, define: { 'import.meta.env.VITE_CONNECTIONS': '"1"' },
  plugins: [{ name: 'sample', setup(b) {
    b.onResolve({ filter: /\/(cloud|store|components\/Layout)$/ }, args => ({ path: args.path, namespace: 'sample' }));
    b.onLoad({ filter: /\/store$/, namespace: 'sample' }, () => ({ contents: `
      export const useStore=()=>({db:{jobs:[{id:'job',name:'Sample job'}],costCodes:[{id:'cc',number:'10',name:'Trim'}]}});` }));
    b.onLoad({ filter: /\/cloud$/, namespace: 'sample' }, () => ({ contents: `
      export const cloud={rpc:async(name,p)=>{
        if(name==='bank_coding')return {data:JSON.parse(localStorage.coding||'{}')};
        if(name!=='save_bank_coding'||p.job!=='job'||p.code!=='cc'||p.expected!==0) throw Error();
        localStorage.coding=JSON.stringify({[p.entry_key]:{category:p.label,job:p.job,code:p.code,revision:1}});
        return {data:1};
      },auth:{getSession:async()=>({data:{session:{access_token:"sample"}}})}};
      export const currentCompany=()=>"company";` }));
    b.onLoad({ filter: /\/Layout$/, namespace: 'sample' }, () => ({
      resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { PageView, PageHeaderView } from './src/components/Page';
        export function Page({title, actions, ...props}) {
          return <PageView {...props} header={<PageHeaderView title={title} actions={actions} crumb="Demo" />} />;
        }`,
    }));
  } }],
});

const origin = 'https://app.example.test';
const items = Array.from({ length: 51 }, (_, i) => ({
  id: String(100 - i), date: i === 50 ? '2026-02-01' : '2026-02-02',
  bank: i === 50 ? 'Second Bank' : 'Example Bank', account: i === 50 ? 'Business Card' : 'Example Bank Business Checking •••• 0012',
  description: i === 50 ? 'Refund sample' : 'Purchase ' + i, merchant: null,
  amount: i === 50 ? '-42.25' : i === 1 ? '1234567.89' : '11.99', currency: 'USD', pending: i === 50,
}));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let denied = false;
  let access = 'reader';
  let revokeNext = false;
  const cursors = [];
  await page.route('**/*', async route => {
    const req = route.request();
    if (req.url() === origin + '/banking') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><link rel="stylesheet" href="/test.css"><div id="root"></div><script src="/test.js"></script>' });
    if (req.url() === origin + '/test.css') return route.fulfill({ contentType: 'text/css', body: css });
    if (req.url() === origin + '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
    if (req.url() !== origin + '/api/connections') return route.abort();
    assert.equal(req.method(), 'POST');
    assert.equal(req.headers().authorization, 'Bearer sample');
    const { action, company, cursor } = req.postDataJSON();
    if (action === 'banking_access') return route.fulfill(denied ? {status:403} : {json:{access}});
    assert.equal(action, 'banking');
    assert.equal(company, 'company');
    cursors.push(cursor ?? null);
    if (denied || (cursor && revokeNext)) return route.fulfill({ status: 403 });
    return route.fulfill({ json: cursor ? { access, items: items.slice(30), next: null } : { access, items: items.slice(0, 30), next: 'more' } });
  });
  await page.goto(origin + '/banking');
  await page.addStyleTag({ content: '* { transition: none !important }' });
  const next = page.getByRole('button', { name: /^Next/ });
  const refund = page.getByText('Refund sample', { exact: true }).first();
  await next.waitFor();
  assert.ok(await next.evaluate(el => !!el.closest('[data-agent-ui]')));
  const statusLink = page.getByText('Bank feed status');
  assert.equal(await statusLink.count(), 0);
  assert.equal(await page.getByText("Code transaction").count(), 0);
  assert.deepEqual(cursors, [null, 'more']);
  // Keep the viewport wide while the Agent pane takes space from Banking.
  await page.setViewportSize({ width: 1600, height: 900 });
  const card = page.locator('[data-slot="card"]').filter({ has: next });
  for (const width of [1480, 980, 760, 560, 320, 1480]) {
    await card.evaluate((el, w) => { el.style.width = w + 'px'; }, width);
    const layout = await card.locator('table').evaluate(table => {
      const row = table.rows[1];
      return { width: table.clientWidth, account: row.cells[2].offsetWidth,
        height: row.offsetHeight, overflow: table.parentElement.scrollWidth > table.parentElement.clientWidth };
    });
    assert.equal(layout.overflow, false);
    if (width >= 980) {
      assert.ok(layout.account >= layout.width * 0.25, JSON.stringify(layout));
      assert.ok(layout.height <= 64, JSON.stringify(layout));
    }
    if (width <= 560) assert.equal(layout.account, 0);
    await page.getByText('-$1,234,567.89', { exact: true }).waitFor();
  }
  await card.evaluate(el => el.style.removeProperty('width'));
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    for (const radius of [0, 12]) {
      await page.evaluate(r => document.documentElement.style.setProperty('--radius', r + 'px'), radius);
      assert.equal(await next.evaluate(el => getComputedStyle(el).borderTopLeftRadius), radius * 0.75 + 'px');
      assert.ok(await page.locator('.page').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
  }
  assert.equal(await page.getByText('-$11.99', { exact: true }).count(), 49);
  await next.click();
  await refund.waitFor();
  await page.getByText('+$42.25', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^Previous/ }).click();
  await refund.waitFor({ state: 'hidden' });
  const search = page.getByLabel('Search transactions');
  await search.fill('0012');
  assert.equal(await page.getByText('-$11.99', { exact: true }).count(), 49);
  await search.clear();
  await page.getByLabel('Account', { exact: true }).selectOption({ label: 'Second Bank · Business Card' });
  await refund.waitFor();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await search.fill('REFUND');
  await refund.waitFor();
  await search.clear();
  await page.getByLabel('Bank', { exact: true }).selectOption({ label: 'Second Bank' });
  await refund.waitFor();
  const status = page.getByLabel('Status', { exact: true });
  await status.selectOption({ label: 'Posted' });
  await refund.waitFor({ state: 'hidden' });
  await status.selectOption({ label: 'Pending' });
  await refund.waitFor();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Direction').selectOption({ label: 'Money in' });
  await refund.waitFor();
  await page.getByLabel('From', { exact: true }).fill('2026-02-02');
  await page.getByText('No transactions match these filters.').waitFor();
  await page.getByLabel('To', { exact: true }).fill('2026-02-01');
  await page.getByText('Choose an end date on or after the start date.').waitFor();
  await page.setViewportSize({width:1280,height:800});
  access = 'owner';
  await page.reload();
  await statusLink.waitFor();
  await page.getByLabel('Needs coding').check();
  await page.getByRole('button', {name:/Purchase 0/}).click();
  await page.getByLabel('Accounting category').fill('Materials');
  await page.getByLabel('Job', {exact:true}).selectOption('job');
  await page.getByLabel('Cost code', {exact:true}).selectOption('cc');
  await page.getByRole('button',{name:'Save coding'}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button', {name:/Purchase 0/}).count(),0);
  await page.reload();
  await page.getByText('Materials · Sample job · 10 Trim').waitFor();
  revokeNext = true;
  await page.getByRole('button', { name:'Refresh' }).click();
  await page.getByText(/Banking access unavailable/).waitFor();
  assert.equal(await page.getByText('Purchase 0', {exact:true}).count(), 0);
  revokeNext = false;
  await page.reload();
  await statusLink.waitFor();
  denied = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText(/Banking access unavailable/).waitFor();
  assert.equal(await statusLink.count(), 0);
  await page.reload();
  await page.getByText(/Banking access unavailable/).waitFor();
  assert.equal(await refund.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS Banking cursor, pagination, search, filters, reader and owner access, revocation, responsive layout and corners');
} finally {
  await browser.close();
}
