// Run against an offline Vite demo. Stub only the Files view's hosted dependencies.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(9000);
    await page.route('**/src/plugins/documents/Files.tsx*', async (route) => {
      const res = await route.fetch();
      const body = (await res.text())
        .replace(
          /^import .* from "\/src\/nativeWorkspace.ts.*";$/m,
          `
    class WorkspaceError extends Error{}
    const hostedAgent=true;
    const hostedRequest=(path,id,body)=>fetch('/sample/'+path,{method:'POST',body:JSON.stringify(body)});
   `,
        )
        .replace(
          /^import .* from "\/src\/cloud.ts.*";$/m,
          `
    const cloud={rpc:async(fn,args)=>({data:await (await fetch('/sample/index',{method:'POST',body:JSON.stringify(args)})).json()}),auth:{getSession:async()=>({data:{session:{user:{id:'test',email:'test@example.org'}}}})}};
    const currentCompany=()=>'sample';
   `,
        );
      await route.fulfill({ response: res, body });
    });
    let wrong = false;
    await page.route('**/sample/api/dropbox', (route) => {
      const { parts, file } = route.request().postDataJSON();
      const headers = { 'X-Employee': wrong ? 'other@example.org' : 'test@example.org' };
      return route.fulfill(
        file
          ? { headers, body: 'sample' }
          : {
              headers,
              json: parts.length
                ? [
                    { name: 'Drawing.pdf', folder: false },
                    { name: 'Notes.txt', folder: false },
                  ]
                : [{ name: 'Plans', folder: true }],
            },
      );
    });
    let details = {
      id: 'id:draw',
      version: 1,
      rev: '12',
      path: '/Team/Example/Plans/Latest.pdf',
      size: 12,
      modified: '2026-01-01T00:00:00Z',
      autoTags: ['drawings'],
      tags: [],
      links: [],
    };
    await page.route('**/sample/index', (route) => {
      const { company, command } = route.request().postDataJSON();
      assert.equal(company, 'sample');
      if (command.op === 'rename') {
        details = { ...details, rename: { status: 'queued', name: command.name } };
        return route.fulfill({ json: details.rename });
      }
      if (command.op === 'edit') {
        assert.equal(command.version, details.version);
        details = { ...details, version: details.version + 1, tags: command.tags, links: command.links };
        return route.fulfill({ json: details });
      }
      return route.fulfill({
        json: {
          ready: true,
          canRename: true,
          checked: '2026-01-01T00:00:00Z',
          files: command.query === 'none' ? [] : [details],
        },
      });
    });
    await page.goto((process.argv[2] || 'http://127.0.0.1:5216') + '/files?source=team');
    await page.getByRole('button', { name: 'Plans', exact: true }).click();
    const drawing = page.getByRole('button', { name: 'Drawing.pdf', exact: true });
    await drawing.waitFor();
    assert.ok(await page.getByRole('button', { name: 'Notes.txt' }).isDisabled());
    const [download] = await Promise.all([page.waitForEvent('download'), drawing.click()]);
    assert.equal(download.suggestedFilename(), 'Drawing.pdf');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Copy to library' }).click();
    await page.getByRole('button', { name: 'Organize Drawing.pdf' }).waitFor();
    wrong = true;
    await page.getByRole('button', { name: 'Team Dropbox' }).click();
    await page.getByText(/Team files unavailable/).waitFor();
    console.log('PASS team folder, download, copy and account guard', width);
    await page.getByRole('button', { name: 'Company search' }).click();
    await page.getByText('drawings', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Organize Latest.pdf' }).click();
    await page.getByPlaceholder('Plans, permits, approved').fill('issued');
    await page.getByText('Save details', { exact: true }).click();
    await page.getByText('issued', { exact: true }).waitFor();
    details = { ...details, path: '/Team/Example/Plans/Revised.pdf' };
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByText('Revised.pdf', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    page.once('dialog', async (d) => {
      page.once('dialog', (confirm) => confirm.accept());
      await d.accept('New.pdf');
    });
    await page.getByText('Rename in Dropbox', { exact: true }).click();
    await page.getByText('Rename queued · New.pdf').waitFor();
    await page.getByPlaceholder('Search Dropbox paths and tags').fill('none');
    await page.getByText('No files found.', { exact: true }).waitFor();
    console.log('PASS indexed name changes, shared tags and empty results', width);
    await page.close();
  }
} finally {
  await browser.close();
}
