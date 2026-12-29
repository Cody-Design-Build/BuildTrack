// Run against the local sample app with node scripts/job-navigation.mjs http://localhost:5173
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const baseURL = process.argv[2] ?? 'http://localhost:5173';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    page.setDefaultTimeout(6000);
    const sections = page.getByRole('navigation', { name: 'Job sections' });
    const tab = name => sections.getByRole('link', { name, exact: true });
    const proposal = page.locator('a[href*="bud-j11"]').first();
    const returns = page.getByRole('navigation', { name: 'Record navigation' });
    await page.goto('/jobs/j11');
    await tab('Billing').click();
    await page.getByRole('region', { name: 'Billing summary' }).waitFor();
    await proposal.click();
    await page.waitForURL('**/budgets/bud-j11*');
    await returns.waitFor();
    assert.equal(await tab('Billing').getAttribute('aria-current'), 'location');
    assert.equal(await tab('Overview').getAttribute('href'), '/jobs/j11');
    if (width === 1440) await page.getByRole('button', { name: 'Print / PDF' }).waitFor();
    await returns.getByText('Job billing').click();
    await page.waitForURL('**/jobs/j11/billing');
    await page.goto('/budgets/bud-j11');
    await tab('Costs').click();
    await page.waitForURL('**/jobs/j11/costs');
    await page.goto('/proposals');
    await proposal.click();
    await returns.getByText('Proposals').click();
    await page.waitForURL('**/proposals*');
    await page.close();
    console.log('Job navigation passed at', width);
  }
} finally {
  await browser.close();
}
