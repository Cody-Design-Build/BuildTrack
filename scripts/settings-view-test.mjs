import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1800, height: 900 } });
  page.setDefaultTimeout(8000);
  const close = page.getByRole('button', { name: 'Close Settings' });
  async function checkClosePosition() {
    const card = await page.locator('.page .card').first().boundingBox();
    const button = await close.boundingBox();
    assert.ok(Math.abs(button.x + button.width - card.x - card.width) < 2, 'Close aligns with the Settings card');
    assert.ok(button.width >= 40 && button.height >= 40);
    assert.ok(await close.evaluate(el => parseFloat(getComputedStyle(el).borderRadius) < el.offsetHeight / 2), "Close uses the standard button corners");
  }
  const sidebar = page.locator('#main-sidebar');
  const switcher = sidebar.getByLabel('Switch apps');
  for (const [path, name] of [['/agent', 'Agent'], ['/base/jobs', 'Base'], ['/', 'BuildTrack']]) {
    await page.goto('http://127.0.0.1:5197' + path);
    if (name === 'Agent') await page.getByText('Open field').click();
    await sidebar.getByLabel(/Profile for/).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await page.waitForURL('**/settings');
    await checkClosePosition();
    if (name === 'Agent') await sidebar.getByLabel('Search sessions').waitFor();
    if (name === 'Base') await sidebar.getByRole('link', { name: 'Overview' }).waitFor();
    assert.equal(await switcher.getAttribute('title'), name);
    await page.getByRole('button', { name: 'Navigation', exact: true }).click();
    assert.equal(await switcher.getAttribute('title'), name);
    await close.click();
    await page.waitForURL(url => url.pathname === path);
    assert.equal(new URL(page.url()).pathname, path);
    await page.goForward();
    await page.getByRole('navigation', { name: 'Settings sections' }).waitFor();
    assert.equal(await switcher.getAttribute('title'), name);
  }
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const corners = page.getByRole('slider', { name: /Exact size/ });
  for (const [key, setting, expected] of [['Home', '0px', '0px'], ['End', '20px', '15px'], ['Home', '0px', '0px']]) {
    await corners.press(key);
    await page.waitForFunction(expected => getComputedStyle(document.documentElement)
      .getPropertyValue('--radius').trim() === expected, setting);
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter(animation => animation.transitionProperty?.includes('radius'))
      .map(animation => animation.finished)));
    const mismatches = await page.getByRole('button').evaluateAll((buttons, expected) =>
      buttons.filter(button => getComputedStyle(button).borderTopLeftRadius !== expected)
        .map(button => button.getAttribute('aria-label') || button.textContent.trim().slice(0, 25)), expected);
    assert.deepEqual(mismatches, [], 'Buttons follow Appearance → Corners');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:5197/settings?section=profile');
  await checkClosePosition();
  await close.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL('http://127.0.0.1:5197/');
} finally {
  await browser.close();
}
