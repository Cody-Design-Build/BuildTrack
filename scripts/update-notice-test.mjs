// Run after npm run check:web. Simulate a deployment without updating a live server.
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { readFile } from 'node:fs/promises';

const build = JSON.parse(await readFile('dist/version.json', 'utf8'));
const server = await preview({ preview: { host: '127.0.0.1', port: 4198 } });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  await page.clock.install();
  page.setDefaultTimeout(4000);
  let live = build;
  await page.route('**/version.json', route => route.fulfill({ json: live }));
  await page.goto(server.resolvedUrls.local[0]);
  const update = page.getByRole('button', { name: 'Update', exact: true });
  await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
  await update.waitFor({ state: 'hidden' });
  live = { ...build, commit: 'abcdef1' };
  await page.clock.fastForward(60_000);
  await update.waitFor();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await update.waitFor();
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await update.click({ trial: true });
  }
  live = build;
  await Promise.all([page.waitForEvent('load'), update.click()]);
  await update.waitFor({ state: 'hidden' });
} finally {
  await browser.close();
  server.httpServer.close();
}
