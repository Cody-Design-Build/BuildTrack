import assert from 'node:assert/strict';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { build as viteBuild } from 'vite';

// Use the app's actual theme, responsive utilities and page components.
const styles = await viteBuild({
  configFile: false, logLevel: 'error', plugins: [tailwindcss()],
  build: { write: false, rollupOptions: { input: 'src/index.css' } },
});
const css = styles.output.find(asset => asset.fileName.endsWith('.css')).source;
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { useState } from 'react';
    import { FinancialNavigation } from './src/plugins/records/FinancialNavigation';
    function Fixture() {
      const [tab, select] = useState('overview');
      return <FinancialNavigation tab={tab} select={select} tabs={[
        { id: 'invoices', label: 'Invoices', flow: 'in' },
        { id: 'expenses', label: 'Expenses', flow: 'out' },
      ]} />;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);` },
  bundle: true, jsx: 'automatic', write: false,
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const nav = page.getByRole('navigation');
  await nav.waitFor();
  for (const width of [1200, 600, 320]) {
    await page.locator('#root').evaluate((el, w) => el.style.width = w + 'px', width);
    assert.equal(await nav.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    for (const [group, item] of [['Money in', 'Invoices'], ['Money out', 'Expenses']]) {
      await nav.getByText(group).click();
      await page.getByRole('menuitemradio', { name: item }).press('Enter');
      await nav.locator('.active').getByText(item).waitFor();
    }
    await nav.getByText('Transactions').click();
    assert.equal(await nav.locator('.active').innerText(), 'Transactions');
  }
} finally {
  await browser.close();
}
