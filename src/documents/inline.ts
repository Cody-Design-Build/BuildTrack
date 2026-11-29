// A bundle's stylesheet with every file it names (fonts now, a company's images later) written in
// as data: URLs. A document is drawn where nothing else loads (the server's PDF render blocks
// every request that isn't data:, and the on-screen frame allows none), so whatever a template
// needs must be inside the page. No React and no browser APIs: the server and the app share it,
// each with its own way to find the files.
import type { Bundle } from './render';

/** A file a stylesheet names (e.g. "fonts/inter-latin-wght-normal.woff2"), as a data: URL; undefined when there's no such file. */
export type FindFile = (path: string) => string | undefined | Promise<string | undefined>;

const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

/**
 * The bundle with its stylesheet's url()s written in, and how many bytes that added to each page.
 * A file the stylesheet names that `find` can't give is an error, never a silent fallback: a
 * missing font would print the document in another typeface without anyone noticing.
 */
export async function inlineBundle(bundle: Bundle, find: FindFile): Promise<{ bundle: Bundle; bytes: number }> {
  const paths = [...new Set([...bundle.css.matchAll(URL_IN_CSS)].map((m) => m[2]).filter((p) => !p.startsWith('data:')))];
  const files = new Map<string, string>();
  for (const path of paths) {
    const url = await find(path);
    if (!url?.startsWith('data:')) throw new Error(`The document's stylesheet needs ${path}, which isn't available.`);
    files.set(path, url);
  }
  let bytes = 0;
  const css = bundle.css.replace(URL_IN_CSS, (whole, _quote: string, path: string) => {
    const url = files.get(path);
    if (!url) return whole;
    bytes += url.length - path.length;
    return `url(${url})`;
  });
  return { bundle: { ...bundle, css }, bytes };
}
