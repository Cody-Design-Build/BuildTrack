// A bundle with every file it names (Standard's fonts, a company's images and fonts) pointed at
// where whoever draws the document has it: the app's frames name the app's own copies of Inter (by
// URL, on its own origin) and write a company's files in as data: URLs; the server's PDF render,
// which blocks every request, writes them all in as data: URLs. No React and no browser APIs: the
// server and the app share it, each with its own files.
//
// A file is named fonts/<file> (one of Standard's Inter files) or stored/<id> (a company's own,
// Bundle.stored): in the stylesheet as url(…), and in a company's templates as url(…) or the value
// of src, href, xlink:href or poster (src/core/documents/bundle.ts puts them there).
import type { Bundle } from './render';

/** A file a bundle names (e.g. "fonts/inter-latin-wght-normal.woff2"), as a data: URL; undefined when there's no such file. */
export type FindFile = (path: string) => string | undefined | Promise<string | undefined>;

const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const FILE_IN_TEMPLATE = /(\b(?:src|href|xlink:href|poster)\s*=\s*)(["'])((?:stored|fonts)\/[^"'\s]+)\2|url\(\s*(['"]?)((?:stored|fonts)\/[^'")\s]+)\4\s*\)/g;

const templates = (bundle: Bundle) => [bundle.document, ...Object.values(bundle.partials)];

/** The files a bundle names, each once (not those already written in as data:, nor #fragments). */
const filesIn = (bundle: Bundle) => [...new Set([
  ...[...bundle.css.matchAll(URL_IN_CSS)].map((m) => m[2]).filter((p) => !p.startsWith('data:') && !p.startsWith('#')),
  ...(bundle.version ? templates(bundle).flatMap((t) => [...t.matchAll(FILE_IN_TEMPLATE)].map((m) => m[3] ?? m[5])) : []),
])];

/**
 * The bundle with each file it names replaced by `urls`' URL for it, and how many bytes that added
 * to each page's stylesheet. A file `urls` lacks is an error, never a silent fallback: a missing font
 * would print the document in another typeface without anyone noticing.
 */
export function withFiles(bundle: Bundle, urls: Record<string, string>): { bundle: Bundle; bytes: number } {
  const missing = filesIn(bundle).filter((path) => !urls[path]);
  if (missing.length) throw new Error(`The document's ${bundle.version ? 'templates need' : 'stylesheet needs'} ${missing.join(', ')}, which isn't available.`);
  let bytes = 0;
  const css = bundle.css.replace(URL_IN_CSS, (whole, _quote: string, path: string) => {
    const url = urls[path];
    if (!url) return whole;
    bytes += url.length - path.length;
    return `url(${url})`;
  });
  if (!bundle.version) return { bundle: { ...bundle, css }, bytes };
  const fill = (t: string) => t.replace(FILE_IN_TEMPLATE, (_whole, attr: string | undefined, q: string, a: string | undefined, _q2: string, b: string | undefined) =>
    (attr ? `${attr}${q}${urls[a!]}${q}` : `url(${urls[b!]})`));
  return { bundle: { ...bundle, css, document: fill(bundle.document), partials: Object.fromEntries(Object.entries(bundle.partials).map(([k, t]) => [k, fill(t)])) }, bytes };
}

/** The bundle with its files written in as data: URLs, for a page drawn where nothing loads. */
export async function inlineBundle(bundle: Bundle, find: FindFile): Promise<{ bundle: Bundle; bytes: number }> {
  const urls: Record<string, string> = {};
  for (const path of filesIn(bundle)) {
    const url = await find(path);
    if (url?.startsWith('data:')) urls[path] = url;
  }
  return withFiles(bundle, urls);
}

/** The data: URL of a file's bytes. */
export function dataUrl(type: string, bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type || 'application/octet-stream'};base64,${btoa(binary)}`;
}
