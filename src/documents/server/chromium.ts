// The browser that draws PDFs: one per function instance, launched on first use and kept while
// the instance lives. On Vercel (Linux x64) it's @sparticuz/chromium, a headless shell made for
// functions. CHROME_PATH names another Chrome or Chromium instead, for machines where that
// package can't run (macOS, Windows, ARM) and for the tests.
import puppeteer, { type Browser } from 'puppeteer-core';

export interface Launched {
  browser: Browser;
  /** How long the launch took, unpacking the browser included. */
  launchMs: number;
}

let launched: Promise<Launched> | undefined;

async function launch(): Promise<Launched> {
  const started = performance.now();
  const chromePath = process.env.CHROME_PATH;
  let browser: Browser;
  if (chromePath) {
    browser = await puppeteer.launch({ executablePath: chromePath, headless: true, pipe: true, args: ['--no-sandbox'] });
  } else {
    const { default: chromium } = await import('@sparticuz/chromium');
    // its defaults loosen web security for pages that run code; these pages never do
    const args = chromium.args.filter((a) => !/disable-web-security|allow-running-insecure-content/.test(a));
    browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), headless: 'shell', pipe: true, args });
  }
  return { browser, launchMs: Math.round(performance.now() - started) };
}

/**
 * This instance's browser, launched once and launched again after it closes or crashes. The
 * launch is stored before anything awaits, so requests arriving together share one browser, and
 * one that has disconnected is closed (its process killed) as it's replaced.
 */
export function browser(): Promise<Launched> {
  if (launched) return launched;
  const current = launch();
  launched = current;
  const forget = () => {
    if (launched === current) launched = undefined;
  };
  current.then(
    ({ browser }) => browser.once('disconnected', () => (forget(), void browser.close().catch(() => {}))),
    forget,
  );
  return current;
}
