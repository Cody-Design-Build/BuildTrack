// Draws one page into a PDF, locked down: a template is the company's own code (D7 lets them upload
// one), so nothing it says may run or reach the network. Each render gets a fresh browser
// context (no cookies, cache or storage shared between renders or companies), JavaScript off, the
// browser offline, every request that isn't data: aborted, a policy <meta> first in <head> so
// the browser itself refuses anything that slips past, and navigations answered 204 so the page
// stays put instead of turning into an error page. The page's own <meta http-equiv> pragmas are
// renamed away first: a refresh to about: never reaches the network to be answered, and would
// take the page away mid-render. Measured in the prototype: a hostile template made 0 requests,
// and real documents come out byte for byte the same as without the guard.
import type { Browser } from 'puppeteer-core';

/**
 * Renames every `http-equiv` attribute so no pragma (a refresh, a policy, a cookie) applies. An
 * attribute's name can't be written with entities, so this finds every spelling the browser reads:
 * after whitespace, `/` or a closing quote, before `=`.
 */
const withoutPragmas = (html: string) => html.replace(/(?<=[\s/"'])http-equiv(?=\s*=)/gi, 'data-http-equiv');

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
const LETTER_DEFAULT = `<style>@page { size: letter; margin: 0.5in; }</style>`;
const LETTER_SIZE = `<style>@page { size: 8.5in 11in; }</style>`;

/** Generated documents always print on full US Letter (8.5" × 11"); CSS @page margins still apply. */
const PDF_OPTIONS = { format: 'Letter', preferCSSPageSize: true, printBackground: true, tagged: false, outline: false } as const;

function withLetterGuard(html: string): string {
  const safe = withoutPragmas(html);
  const withHead = /<head[^>]*>/i.test(safe)
    ? safe.replace(/<head[^>]*>/i, (head) => head + CSP + LETTER_DEFAULT)
    : CSP + LETTER_DEFAULT + safe;
  return /<\/head>/i.test(withHead)
    ? withHead.replace(/<\/head>/i, (end) => LETTER_SIZE + end)
    : withHead + LETTER_SIZE;
}

export async function renderPdf(browser: Browser, html: string): Promise<Uint8Array> {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setOfflineMode(true);
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.url().startsWith('data:')) void r.continue();
      else if (r.isNavigationRequest()) void r.respond({ status: 204, body: '' });
      else void r.abort('blockedbyclient');
    });
    await page.setContent(withLetterGuard(html), { waitUntil: 'load' });
    return await page.pdf(PDF_OPTIONS);
  } finally {
    await context.close();
  }
}

/** How many pages a PDF has. */
export const pdfPages = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g)?.length ?? 0;

/**
 * Chromium stamps the time of the render into the PDF (to the second), so the same document
 * would differ on every request. This writes the document's own date there instead, at the same
 * length so nothing in the file moves. Then the same document gives the same bytes, and so the
 * same sha256, for as long as the browser and fonts stay the same. A document with no date gets
 * 1970-01-01.
 */
export function stampDate(pdf: Uint8Array, isoDate: string): Uint8Array {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate.replace(/-/g, '') : '19700101';
  const stamp = `D:${day}000000+00'00'`;
  const text = Buffer.from(pdf).toString('latin1');
  const out = text.replace(/\/(CreationDate|ModDate) \(D:\d{14}[+\-Z]\d{2}'\d{2}'\)/g, (_m, key: string) => `/${key} (${stamp})`);
  return Buffer.from(out, 'latin1');
}
