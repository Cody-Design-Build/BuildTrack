import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.setDefaultTimeout(12000);
  const messages = [];
  p.on('request', (r) => {
    if (r.url().endsWith('/api/send')) messages.push(r.postDataJSON());
  });
  await p.goto('http://127.0.0.1:5197/base/jobs');
  await p.locator('button[aria-label^="Inspect "]').first().click();
  await p.getByText('Ask Agent about this record').click();
  await p.getByText('Open field').click();
  const panel = p.locator('#page-agent');
  const send = async () => {
    await panel.getByLabel('Message', { exact: true }).fill('What page is this?');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await send();
  await panel.getByText(/^Page: Base/).waitFor();
  assert.equal(messages[0].page.rows.length, 1);
  await panel.getByLabel('Page context').selectOption('pin');
  await p.getByText(/Clear selection ·/).click();
  await send();
  await panel
    .getByText(/^Page: Base/)
    .nth(1)
    .waitFor();
  assert.deepEqual(messages[0].page, messages[1].page);
  await panel.getByLabel('Page context').selectOption('follow');
  await p.getByLabel('Search records').fill('unlikely-match-0000');
  await panel.getByText(/0 rows/).waitFor();
  await p.locator('header input[aria-label=Search]').first().press('Enter');
  await panel.getByText(/Surface · Jobs/).waitFor();
  await send();
  await panel.getByText('Page: Surface · Jobs').waitFor();
  assert.equal(messages[2].id, messages[1].id);
  await panel.getByLabel('Page context').selectOption('off');
  await send();
  await panel.getByText('Page: Unavailable').waitFor();
  assert(!messages[3].page);
  await panel.getByLabel('Open session settings').click();
  await panel.getByText('Open full workspace').click();
  await p.getByText('Page: Surface · Jobs').waitFor();
  console.log('PASS selected row, pin, filter, route change, context off and session handoff');
} finally {
  await b.close();
}
