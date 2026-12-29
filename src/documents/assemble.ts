// Draws a package's parts (src/core/documents/package.ts): each document, page and data page as the
// whole HTML page it is on its own, and all of them in one page for the browser to print. No React
// and no browser APIs, so the PDF function (./server/http.ts) and the app's print share it. A
// document part is drawn exactly as the document alone is (renderDocument), so its pages in a
// package are the pages of "Proposal only". Files are passed through: only the server can merge them.
import type { StoredFile } from '../data';
import type { ResolvedPart } from '../core/documents/package';
import { documentBody, documentPolicy, renderDocument, renderView, viewBody, type Bundle } from './render';
import type { DocumentViewData } from './view';
import { pageFiles, pageHtml, pageTitle, renderDataPage, renderPage, type PageSources } from './pages';
import Mustache from 'mustache';

/** A part drawn: a whole HTML page (`html`, with its body as `body`), or a file only the server can merge. */
export type DrawnPart =
  | { title: string; html: string; body: string; page: boolean }
  | { title: string; file: StoredFile };

/** What can be drawn: a part found now, or one as a sent package's snapshot kept it (a document's view, a data page's source by id and label). */
export type DrawablePart = ResolvedPart | { view: DocumentViewData } | { data: { id: string; label: string } };

/**
 * Each part drawn with the bundle, the merge fields and the sources' data, in order. A page the
 * bundle doesn't have, a data page with nothing to show here and an empty page are left out;
 * `warnings` say so, and pass on what each page's drawing says (an empty merge field), each named
 * after its part. `fonts` is where the pages' policy lets fonts load from (documentPolicy).
 */
export function drawParts(parts: DrawablePart[], fields: object, sources: PageSources, bundle: Bundle, fonts = 'data:'): { parts: DrawnPart[]; warnings: string[] } {
  const files = pageFiles(bundle);
  const out: DrawnPart[] = [];
  const warnings: string[] = [];
  const page = (title: string, drawn: { body: string; warnings: string[] }) => {
    warnings.push(...drawn.warnings.map((w) => `${title}: ${w}`));
    out.push({ title, body: drawn.body, html: pageHtml(drawn.body, title, bundle, fonts), page: true });
  };
  for (const part of parts) {
    if ('document' in part) {
      const { model } = part.document;
      out.push({ title: model.name, body: documentBody(model, bundle), html: renderDocument(model, bundle, fonts), page: false });
    } else if ('view' in part) {
      out.push({ title: part.view.name, body: viewBody(part.view, bundle), html: renderView(part.view, bundle, fonts), page: false });
    } else if ('page' in part) {
      const markdown = files.written[part.page];
      if (markdown === undefined) warnings.push(`There's no page "${part.page}" (pages/${part.page}.md), so it's left out.`);
      else page(pageTitle(part.page), renderPage(markdown, fields, sources, bundle));
    } else if ('data' in part) {
      const { data: source } = part;
      if (files.data[source.id] === undefined) warnings.push(`There's no data page for ${source.label} (data-pages/${source.id}.mustache), so it's left out.`);
      else if (sources[source.id] === undefined) warnings.push(`${source.label} has nothing to show here, so its page is left out.`);
      else page(source.label, renderDataPage(source, fields, sources, bundle));
    } else if ('text' in part) {
      if (!part.text.trim()) warnings.push(`${part.title} has no words, so it's left out.`);
      else page(part.title, renderPage(part.text, fields, sources, bundle));
    } else out.push({ title: part.file.name, file: part.file });
  }
  return { parts: out, warnings };
}

/**
 * One HTML page holding every drawn page and document, in order, each from a new sheet: what the
 * app prints when there's no server to make the PDF. Files aren't in it. Pages' stylesheet is
 * added when it holds a page.
 */
export function packageHtml(parts: DrawnPart[], title: string, bundle: Bundle, fonts = 'data:'): string {
  const drawn = parts.filter((p): p is Extract<DrawnPart, { html: string }> => 'html' in p);
  const pagesCss = drawn.some((p) => p.page) ? `<style>${pageFiles(bundle).css}</style>` : '';
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy(fonts, !!bundle.version)}"><meta charset="utf-8"><title>${Mustache.escape(title)}</title><style>${bundle.css}</style>${pagesCss}<style>body > .bd-page + .bd-page { break-before: page; }</style></head><body>${drawn.map((p) => p.body).join('')}</body></html>`;
}
