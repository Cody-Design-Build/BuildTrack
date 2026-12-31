import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const origin = 'https://app.example.test';
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import { createRoot } from 'react-dom/client';
    import { SkillSettings } from './src/pages/SkillSettings';
    createRoot(document.getElementById("root")).render(<SkillSettings/>);`,
  },
  write: false,
  bundle: true,
  jsx: 'automatic',
  plugins: [
    {
      name: 'sample',
      setup(b) {
        b.onResolve({ filter: /\/(cloud|nativeWorkspace|NativeAgent)$/ }, (args) => ({ path: args.path, namespace: 'fake' }));
        b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({
          contents: `
      export const cloud={auth:{getSession:async()=>({data:{session:{user:{id:'a',email:'user@example.org'}}}})}};
      export const useWorkspaceStartup=()=>'ready';
      export const hostedAgent=true; export class WorkspaceError extends Error {}
      export async function openAgentSettings(path){
        const request=async(route,body)=>(await hostedRequest(route,"a",body)).json();
        return { request, data: await request(path) };
      }
      export async function hostedRequest(path,id,body){return fetch('/'+path,{method:body?'POST':'GET',body:JSON.stringify(body)});}`,
        }));
      },
    },
  ],
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const library = {
    admin: true,
    personal: [],
    company: [{ id: 'demo', title: 'Example', audience: 'off', markdown: 'Sample procedure', revision: 0 }],
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.route('**/*', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width"><div id="root"></div><script src="/bundle.js"></script>',
      });
    if (path === '/bundle.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
    if (path === '/auth/handoff') return route.fulfill({ status: 204 });
    assert.equal(path, '/api/skills');
    if (req.method() === 'POST') {
      const entry = JSON.parse(req.postData());
      if (entry.kind === 'company') Object.assign(library.company[0], entry, { mine: true, active: true });
      else library.personal = [{ ...entry, revision: 1 }];
    }
    return route.fulfill({ json: library, headers: { 'X-Employee': 'user@example.org' } });
  });
  await page.goto(origin);
  await page.getByLabel('Example access').selectOption('tester');
  await page.waitForFunction(
    () => document.querySelector('select')?.value === 'tester' && !document.querySelector('select').disabled,
  );
  assert.equal(library.company[0].audience, 'tester');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('New personal skill').click();
  await page.getByLabel('Skill ID').fill('example');
  await page.getByLabel('Instructions', { exact: true }).fill('Sample instructions');
  await page.getByText('Save skill').click();
  await page.getByText('Turn off').click();
  await page.getByText('Turn on').waitFor();
  assert.equal(library.personal[0].enabled, false);
  library.admin = false;
  await page.reload();
  await page.getByText('Required', { exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox').count(), 0);
  assert.equal(await page.getByText('Edit skills and review Agent drafts').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS company access, personal editing and member controls');
} finally {
  await browser.close();
}
