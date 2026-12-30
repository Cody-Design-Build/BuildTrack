import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => console.log(e.message));
    await page.goto((process.argv[2] || 'http://localhost:5216') + '/files');
    await page.getByRole('heading', { name: 'Files', exact: true }).waitFor();
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: 'Sample plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('sample') });
    const edit = page.getByRole('button', { name: 'Organize Sample plan.pdf' });
    await edit.click();
    await page.getByPlaceholder('Plans, permits, approved').fill('Plans, plans, revision');
    await page.getByPlaceholder('Search jobs, documents or companies').fill('a');
    await page
      .getByRole('button', { name: /^\+ .* · jobs/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Save details' }).click();
    await page.getByText('revision', { exact: true }).waitFor();
    await page.reload();
    await page.getByText('revision', { exact: true }).waitFor();
    await page.getByPlaceholder('Search files, tags or records').fill('plans');
    assert.equal(await edit.count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    console.log('PASS', width);
    await page.close();
  }
} finally {
  await browser.close();
}
