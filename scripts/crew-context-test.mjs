import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
try {
  const page = await browser.newPage({viewport:{width:1880,height:890}});
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole('button',{name,exact:true});
  await page.goto('http://127.0.0.1:'+(process.env.TEST_PORT || '5197')+'/crew');
  await button('Filters & tools').click();
  await button('Open Agent').click();
  await button('Open field').click();
  const message = page.getByLabel('Message',{exact:true});
  await message.waitFor();
  assert.equal(await page.getByLabel('Page context').count(),0);
  await page.getByLabel('Filter by employee').selectOption({label:'Alex Chen'});
  await message.fill('Mark Avery Reed as an employee.');
  await page.getByRole('button',{name:'Send',exact:true,disabled:false}).waitFor({timeout:15000});
  const sending = page.waitForRequest(req => req.url().endsWith('/__agent/api/send'));
  await message.press('Enter');
  const payload = (await sending).postDataJSON();
  assert.equal(payload.text,'Mark Avery Reed as an employee.');
  assert.equal(payload.page.label, 'Crew board');
  assert.deepEqual(payload.page.rows.map(row=>JSON.parse(row)),[{employee:'Alex Chen'}]);
  await page.getByText(/Offline preview/).first().waitFor();
  assert.doesNotMatch(JSON.stringify(payload.page),/@|payroll|rate|mapping|snapshot/i);
  console.log('PASS automatic Crew context with filtered roster');
} finally { await browser.close(); }
