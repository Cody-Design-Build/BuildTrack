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

/** This instance's browser, launched once; launched again if it has closed or crashed. */
export async function browser(): Promise<Launched> {
  const current = launched && (await launched.catch(() => undefined));
  if (current?.browser.connected) return current;
  launched = launch();
  launched.catch(() => (launched = undefined));
  return launched;
}
