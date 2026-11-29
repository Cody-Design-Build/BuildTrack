// checkBundle: everything BuildTrack checks in a company's document templates before keeping them
// (./bundle-check.ts), and what only an upload can check, since it needs the screen's plugins and
// micromark: every merge field and data source a page names, against the sources the features
// that are on offer, every link and image in a written page, and the pages and data pages each
// package layout names. Pages are drawn with their links
// and images left out whatever this says (src/documents/pages.ts), so a page drawn later, after a
// feature is switched off, never breaks: what it can't show it says.
import { STANDARD_PAGES } from '../../documents/standard/pages';
import { markdownHtml } from '../../documents/pages';
import { VIEW_SCHEMA } from '../../documents/view';
import { analyseBundle, BUILT_IN_KINDS, layoutNameOf, pageFileOf, partOf, type BundleInput, type BundleProblem, type Schema } from './bundle-check';
import type { DataSource, FieldSchema } from './data';
import { MERGE_FIELDS } from './merge';
import { parseLayout } from './layout-check';

/** A source's fields as the checker reads a schema: text is a leaf, a list one item's fields, a group its fields. */
function schemaOf(fields: FieldSchema): Schema {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.type === 'text' ? true : f.type === 'list' ? [schemaOf(f.fields)] : schemaOf(f.fields)]));
}

/** Everything a page can name: the merge fields, and each source by its id. */
export const pageSchema = (sources: Pick<DataSource, 'id' | 'fields'>[]): Schema => ({ ...(schemaOf(MERGE_FIELDS) as Record<string, Schema>), ...Object.fromEntries(sources.map((s) => [s.id, schemaOf(s.fields)])) });

export interface CheckSources {
  /** The sources the features that are on offer. */
  offered: Pick<DataSource, 'id' | 'fields'>[];
  /** Every source any feature has, on or off; the offered ones when left out. */
  known?: Pick<DataSource, 'id' | 'fields'>[];
}

const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;
const decoded = (address: string) => { try { return decodeURI(address); } catch { return address; } };

/** A written page's links and images, which documents can't have: a merge field in a link's address is named as such, since Markdown garbles it. */
export function pageLinkProblems(path: string, markdown: string): BundleProblem[] {
  const html = markdownHtml(markdown);
  const out: BundleProblem[] = [];
  const line = (address: string) => {
    const at = markdown.indexOf(address);
    return at < 0 ? undefined : lineAt(markdown, at);
  };
  for (const [, href] of html.matchAll(/<a href="([^"]*)"/g)) {
    if (href.startsWith('#')) continue;
    const address = decoded(href).replace(/&amp;/g, '&');
    const field = /\{\{\s*([^}]*?)\s*\}\}/.exec(address);
    out.push(field
      ? { path, line: line(field[0]), what: `puts the merge field {{${field[1]}}} in a link's address, where Markdown would garble it (as ${href}). Documents can't link anywhere: write {{${field[1]}}} as words.`, stops: true }
      : { path, line: line(address), what: `links to ${address}. Documents can't link anywhere: write the address as words.`, stops: true });
  }
  for (const [, src] of html.matchAll(/<img src="([^"]*)"/g)) {
    const address = decoded(src).replace(/&amp;/g, '&');
    out.push({ path, line: line(address), what: `shows the image ${address}. Pages can't show images: put a logo in pages/page.mustache, as an image from theme/assets/.`, stops: true });
  }
  return out;
}

/**
 * What a package layout names that the bundle can't draw: a page that is neither the bundle's nor
 * Standard's, a data page for a source no feature has, or one whose feature is off (noted only: it
 * is left out of the package until that feature is on).
 */
function layoutProblems(files: BundleInput, sources?: CheckSources): BundleProblem[] {
  const own = (kind: 'written' | 'data') => new Set(Object.keys(files).map(pageFileOf).filter((f) => f?.kind === kind).map((f) => f!.name));
  const written = new Set([...Object.keys(STANDARD_PAGES.written), ...own('written')]);
  const dataPages = new Set([...Object.keys(STANDARD_PAGES.data), ...own('data')]);
  const known = sources && new Set((sources.known ?? sources.offered).map((s) => s.id));
  const offered = sources && new Set(sources.offered.map((s) => s.id));
  const out: BundleProblem[] = [];
  for (const [path, text] of Object.entries(files)) {
    const name = layoutNameOf(path);
    const layout = name && typeof text === 'string' ? parseLayout(name, text).layout : undefined;
    for (const part of layout?.parts ?? []) {
      if ('page' in part && !written.has(part.page)) out.push({ path, what: `uses the page "${part.page}", but there's no pages/${part.page}.md. The pages are ${[...written].sort().join(', ')}.`, stops: true });
      if (!('data' in part)) continue;
      if (known && !known.has(part.data)) out.push({ path, what: `uses the data "${part.data}", which BuildTrack doesn't have. GUIDE.md lists every source.`, stops: true });
      else if (!dataPages.has(part.data)) out.push({ path, what: `uses the data page "${part.data}", but there's no data-pages/${part.data}.mustache.`, stops: true });
      else if (offered && !offered.has(part.data)) out.push({ path, what: `uses the data "${part.data}", which no feature that's on offers, so its page is left out until that's turned on.`, stops: false });
    }
  }
  return out;
}

/**
 * What's wrong with a bundle, file by file. Any problem that `stops` means it can't be kept or
 * drawn. With `sources`, pages' names are checked against the merge fields and those sources too.
 */
export function checkBundle(files: BundleInput, sources?: CheckSources): BundleProblem[] {
  const pages = sources && { schema: pageSchema(sources.known ?? sources.offered), offered: sources.offered.map((s) => s.id), known: (sources.known ?? sources.offered).map((s) => s.id), blocks: STANDARD_PAGES.blocks };
  const { problems } = analyseBundle(files, VIEW_SCHEMA as Schema, BUILT_IN_KINDS, pages);
  const links = Object.entries(files).flatMap(([path, text]) => (partOf(path) === 'page' && typeof text === 'string' ? pageLinkProblems(path, text) : []));
  return [...problems, ...links, ...layoutProblems(files, sources)];
}
