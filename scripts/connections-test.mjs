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
      export const workspaceTeam=async()=>[], companyTeam=async()=>[], signedInAccount=()=>null;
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
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.url() === settings) return route.fulfill({ contentType: 'text/html', body: '<body><script src="/test.js"></script></body>' });
    if (request.url() === origin + '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
    if (request.url() === 'https://provider.example.test/?state=sample') return route.fulfill({ status: 302, headers: { location: settings + callback } });
    if (request.url() !== origin + '/api/connections') return route.abort();
    assert.equal(request.headers().authorization, 'Bearer sample');
    const { action, company, code, state } = request.postDataJSON();
    assert.equal(company, 'company');
    if (action === 'start') return route.fulfill({ json: { url: 'https://provider.example.test/?state=sample' } });
    if (action === 'finish') {
      assert.equal(code, 'example');
      assert.equal(state, 'sample');
      connected = true;
      exchanges++;
    }
    if (action === 'disconnect') connected = false;
    return route.fulfill({ json: [{ id: 'sample', name: 'Example', connected }] });
  });
  await page.goto(settings);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Connect Example').click();
  await button('Disconnect Example').waitFor();
  assert.equal(page.url(), settings);
  await page.reload();
  await button('Disconnect Example').click();
  await button('Connect Example').waitFor();
  await page.goto('about:blank');
  await page.goto(settings + callback);
  await page.getByRole('alert').waitFor();
  assert.equal(exchanges, 1);
  assert.deepEqual(errors, []);
  console.log('PASS personal connection, callback cleanup, reload, disconnect and replay denial');
} finally {
  await browser.close();
}
