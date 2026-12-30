import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1280, 390]) {
    const p = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(6000);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const field = (name) => p.getByLabel(name, { exact: true });
    await p.goto('http://127.0.0.1:' + (process.env.TEST_PORT || 4173) + '/crew?panel=Report%20hours');
    await field('Work date').waitFor();
    await button('Previous day').click();
    await field('Select all employees').check();
    await field('Location for selected employees').selectOption('other');
    await field('Site for selected employees').fill('Office');
    await field('Hours for selected employees').fill('6.5');
    await button('Add shift').click();
    await button('Add location for Alex Chen').click();
    await field('Location for Alex Chen 2').selectOption({ index: 2 });
    await field('Hours for Alex Chen 2').fill('1:30');
    assert.equal(await p.locator('.daily').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true);
    await button('Submit hours').click();
    await p.getByText(/submitted for review/).waitFor();
    await p.reload();
    await button('Copy yesterday').click();
    assert.equal(await field('Hours for Alex Chen 2').inputValue(), '01:30');
    await button('Submit hours').click();
    await p.getByText(/submitted for review/).waitFor();
    await button('Board').click();
    await p
      .getByText('Review (8)', { exact: true })
      .or(p.getByText('Review (4)', { exact: true }))
      .waitFor();
    await button('Filters & tools').click();
    await button('By job').click();
    await button('Scheduled').click();
    await button('Schedule crew').click();
    await p.getByText('Assignment note', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log('Daily report, split, copy, review and schedule passed', width);
    await p.close();
  }
} finally {
  await browser.close();
}
