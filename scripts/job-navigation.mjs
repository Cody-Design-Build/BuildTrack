// Run against the local sample app with node scripts/job-navigation.mjs http://localhost:5173
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const baseURL = process.argv[2] ?? 'http://localhost:5173';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const groups = ['Overview', 'Estimating', 'Financials', 'Schedule', 'Tasks', 'Procurement', 'Documents'];
try {
  for (const width of [1440, 1024, 390]) {
    const page = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const nav = name => page.getByRole('navigation', { name, exact: true });
    const tab = name => nav('Job sections').getByRole('link', { name, exact: true });
    const view = name => nav('Job views').getByRole('link', { name, exact: true });
    const returns = nav('Record navigation');
    const picker = page.getByRole('button', { name: /^Job sections/ });
    const sheet = page.getByRole('dialog', { name: 'Job sections' });
    const mobile = width < 768;
    const choose = async (group, sub) => {
      if (!mobile) {
        await tab(group).click();
        if (sub) await view(sub).click();
        return;
      }
      await picker.click();
      if (sub) {
        const area = sheet.getByRole('button', { name: group, exact: true });
        if (await area.getAttribute('aria-expanded') !== 'true') await area.click();
      }
      await sheet.getByRole('link', { name: sub ?? group, exact: true }).click();
      await sheet.waitFor({ state: 'hidden' });
    };
    await page.goto('/jobs/j12');
    if (mobile) {
      await picker.click();
      assert.equal(await sheet.locator('[aria-current="location"]').innerText(), 'Details');
      await sheet.getByRole('button', { name: 'Close' }).click();
      await sheet.waitFor({ state: 'hidden' });
      assert.equal(await nav('Job sections').count(), 0);
    } else {
      await tab('Overview').waitFor();
      assert.deepEqual(await nav('Job sections').getByRole('link').allTextContents(), groups);
    }
    for (const [group, sub, route] of [
      ['Overview', 'Activity log', 'log'], ['Schedule', 'Crew', 'crew'],
      ['Tasks', 'Completed', 'completed-tasks'], ['Procurement', null, 'procurement'],
      ['Financials', 'Job costing', 'costs'], ['Financials', 'Expenses', 'expenses'],
      ['Documents', 'Signed & attached', 'attached'],
    ]) {
      await choose(group, sub);
      await page.waitForURL('**/jobs/j12/' + route + '*');
      if (mobile) assert.ok((await picker.innerText()).includes(group));
      else assert.equal(await tab(group).getAttribute('aria-current'), 'location');
    }
    for (const [collection, group, sub, route, label] of [
      ['budgets', 'Estimating', 'Proposals', 'estimating', 'Job proposals'],
      ['budgets', 'Estimating', 'Change orders', 'change-orders', 'Job change orders'],
      ['bids', 'Estimating', 'Subcontractor bids', 'bids', 'Job bids'],
      ['invoices', 'Financials', 'Invoices', 'invoices', 'Job invoices'],
      ['bills', 'Financials', 'Bills', 'bills', 'Job bills'],
      ['packages', 'Documents', 'Packets', 'packets', 'Job packets'],
    ]) {
      const job = ['invoices', 'bills'].includes(collection) ? 'j11' : 'j12';
      const parent = '/jobs/' + job + '/' + route;
      await page.goto('/jobs/' + job);
      await choose(group, sub);
      const link = page.locator(`a[href^="/${collection}/"]`).first();
      const href = await link.getAttribute('href');
      await link.click();
      await returns.waitFor();
      if (mobile) assert.ok((await picker.innerText()).includes(group));
      else assert.equal(await tab(group).getAttribute('aria-current'), 'location');
      if (mobile) {
        assert.ok((await picker.innerText()).includes(sub));
      } else {
        assert.equal(await view(sub).getAttribute('aria-current'), 'location');
        assert.equal(await view(sub).getAttribute('href'), parent);
      }
      if (width === 1440) await page.getByRole('button', { name: 'Print / PDF' }).waitFor();
      await returns.getByText(label, {exact: true}).click();
      await page.waitForURL('**' + parent);
      await page.goto(href);
      await choose('Overview', 'Details');
      await page.waitForURL('**/jobs/' + job);
    }
    await page.goto('/jobs/j11/billing');
    await page.getByRole('region', { name: 'Billing summary' }).waitFor();
    await page.goto('/jobs/j12/documents?view=packets');
    await page.waitForURL('**/jobs/j12/packets');
    await page.goto('/jobs/j11/budgets');
    await page.waitForURL('**/jobs/j11/estimating');
    await page.goto('/proposals');
    await page.locator('a[href*="bud-j11"]').first().click();
    await returns.getByText('Proposals', { exact: true }).click();
    await page.waitForURL('**/proposals*');
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Job navigation passed at', width);
  }
} finally {
  await browser.close();
}
