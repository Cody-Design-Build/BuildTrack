import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1280, 390]) {
    const p = await browser.newPage({ viewport: { width, height: 880 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const button = (name) => p.getByRole('button', { name, exact: true });
    const field = (name) => p.getByLabel(name, { exact: true });
    await p.goto('http://127.0.0.1:' + (process.env.TEST_PORT || 4173) + '/crew');
    await button('Both').waitFor();
    assert.equal(await p.locator('.crew-grid thead th').count(), 9);
    const cells = p.locator('.crew-cell');
    await button('Previous').click();
    await cells.first().click();
    await p.getByRole('dialog').getByRole('combobox').selectOption('@site');
    await field('Site').fill('Shop');
    await field('Hours worked').fill('7.5');
    await button('Submit hours').click();
    await button('Review (1)').waitFor();
    await button('Scheduled').click();
    await button('Select cells').click();
    await cells.nth(1).click();
    await cells.nth(8).click();
    await button('Fill selection (2)').click();
    await p.getByRole('dialog').getByRole('combobox').selectOption({ index: 2 });
    await field('Hours (optional)').fill('8');
    await button('Save schedule').click();
    await p.locator('.crew-block').first().waitFor();
    assert.equal(await p.locator('.crew-block').count(), 2);
    await button('Next').click();
    await button('Copy previous week').click();
    await button('Copy 2 shifts').click();
    await p.locator('.crew-block').first().waitFor();
    assert.equal(await p.locator('.crew-block').count(), 2);
    await button('Previous').click();
    await button('Both').click();
    await cells.nth(1).click();
    await button('Confirm worked').click();
    await button('Review (2)').waitFor();
    await button('Worked').click();
    assert.equal(await p.locator('.crew-block').count(), 2);
    assert.equal(await p.locator('.crew-total').first().innerText(), '15h 30m');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    console.log('Weekly entry, schedule copy, confirmation and totals passed', width);
    await p.close();
  }
} finally {
  await browser.close();
}
