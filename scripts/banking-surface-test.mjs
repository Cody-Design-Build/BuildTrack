// Run with VITE_CONNECTIONS=1 node scripts/native-agent.mjs. No live bank connection.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await browser.newPage();
  p.setDefaultTimeout(7000);
  let owner = true;
  await p.route('**/src/lib/useIsAdmin.ts*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'export function useIsAdmin(){return ' + owner + '}',
    }),
  );
  await p.goto((process.env.SURFACE_TEST_URL || 'http://127.0.0.1:5197') + '/');
  await p.getByLabel('Open Agent', { exact: true }).waitFor();
  await p.evaluate(async () => {
    const {
      ActionReview,
      el,
      createRoot,
      MemoryRouter,
      useLocation,
      ActiveViewProvider,
      StoreProvider,
      SurfaceDestinations,
    } = await import('/scripts/settings-review-fixture.ts');
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;inset:0 auto auto 0;width:380px;z-index:100;background:white';
    const root = createRoot(host);
    function Route() {
      const path = useLocation().pathname;
      return el('output', { id: 'review-path' }, path);
    }
    window.review = (tool, args) => {
      const action = {
        id: crypto.randomUUID(),
        source: 'page',
        tool,
        args,
        conversation: 'demo',
        expires: Date.now() + 60000,
      };
      root.render(
        el(
          MemoryRouter,
          {},
          el(Route),
          el(
            StoreProvider,
            {},
            el(
              SurfaceDestinations,
              {},
              el(
                ActiveViewProvider,
                {},
                el(ActionReview, {
                  key: action.id,
                  owner: 'demo',
                  action,
                  request: async (_, body) => {
                    if (body.claimSurface) return { claim: action.id };
                    if (body.reply?.saved && body.surfaceClaim !== action.id) throw Error('Missing claim');
                    window.reply = body.reply;
                  },
                }),
              ),
            ),
          ),
        ),
      );
    };
  });
  const review = (tool, args) => p.evaluate(([tool, args]) => window.review(tool, args), [tool, args]);
  const definition = { name: 'Accounting', pages: [{ id: 'banking', title: 'Banking', blocks: [], to: '/banking' }] };
  const pages = [
    ...definition.pages,
    { id: 'notes', title: 'Wizzy Woo', blocks: [], composition: { rows: [] } },
    {
      id: 'health',
      title: 'Overview',
      blocks: [],
      composition: {
        rows: [
          [{ kind: 'text', text: 'Work by status' }],
          [{ kind: 'bar', source: 'tasks', title: 'Task status', groupBy: 'status' }],
        ],
      },
    },
  ];
  await review('sidebar_create', { definition: { ...definition, pages } });
  await p.getByText('Built-in page · Banking (/banking)', { exact: true }).waitFor();
  await p.getByRole('button', { name: 'Approve and open' }).click();
  await p.waitForFunction(() => document.querySelector('#review-path')?.textContent.endsWith('/banking'));
  const url = new URL(await p.locator('#review-path').innerText(), p.url()).href;
  await p.goto(url);
  await p.waitForURL((u) => u.pathname === '/banking');
  const rail = p.locator('#main-sidebar');
  assert.equal(await rail.getByLabel('Switch apps').innerText(), 'Accounting');
  await rail.getByRole('link', { name: 'Banking', exact: true }).waitFor();
  await rail.getByRole('link', { name: 'Wizzy Woo' }).click();
  await p.getByRole('heading', { name: 'Wizzy Woo' }).waitFor();
  assert.equal(await p.getByLabel('Search all widgets').count(), 0);
  await rail.getByRole('link', { name: 'Overview' }).click();
  await p.getByText('Work by status', { exact: true }).waitFor();
  await p.getByRole('list', { name: 'Task status' }).waitFor();
  owner = false;
  await p.goto(url);
  await p.getByText(/Banking · Page unavailable/).waitFor();
  assert.equal(await rail.getByRole('link', { name: 'Banking', exact: true }).count(), 0);
  console.log('PASS Accounting review, approval, Banking destination and restricted viewer');
} finally {
  await browser.close();
}
