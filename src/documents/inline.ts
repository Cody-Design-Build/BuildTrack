// A bundle's stylesheet with every file it names (fonts now, a company's images later) pointed at
// where whoever draws the document has it: the app's frames name the app's own copies (by URL, on
// its own origin); the server's PDF render, which blocks every request, writes them in as data:
// URLs. No React and no browser APIs: the server and the app share it, each with its own files.
import type { Bundle } from './render';

/** A file a stylesheet names (e.g. "fonts/inter-latin-wght-normal.woff2"), as a data: URL; undefined when there's no such file. */
export type FindFile = (path: string) => string | undefined | Promise<string | undefined>;

const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

/** The files a bundle's stylesheet names, each once (not those already written in as data:). */
const filesIn = (bundle: Bundle) => [...new Set([...bundle.css.matchAll(URL_IN_CSS)].map((m) => m[2]).filter((p) => !p.startsWith('data:')))];

/**
 * The bundle with each file its stylesheet names replaced by `urls`' URL for it, and how many bytes
 * that added to each page. A file `urls` lacks is an error, never a silent fallback: a missing font
 * would print the document in another typeface without anyone noticing.
 */
export function withFiles(bundle: Bundle, urls: Record<string, string>): { bundle: Bundle; bytes: number } {
  const missing = filesIn(bundle).filter((path) => !urls[path]);
  if (missing.length) throw new Error(`The document's stylesheet needs ${missing.join(', ')}, which isn't available.`);
  let bytes = 0;
  const css = bundle.css.replace(URL_IN_CSS, (whole, _quote: string, path: string) => {
    const url = urls[path];
    if (!url) return whole;
    bytes += url.length - path.length;
    return `url(${url})`;
  });
  return { bundle: { ...bundle, css }, bytes };
}

/** The bundle with its stylesheet's files written in as data: URLs, for a page drawn where nothing loads. */
export async function inlineBundle(bundle: Bundle, find: FindFile): Promise<{ bundle: Bundle; bytes: number }> {
  const urls: Record<string, string> = {};
  for (const path of filesIn(bundle)) {
    const url = await find(path);
    if (url?.startsWith('data:')) urls[path] = url;
  }
  return withFiles(bundle, urls);
}
