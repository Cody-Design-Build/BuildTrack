// Draws a document from a template bundle: the model becomes a view (./view.ts) and the bundle's
// Mustache templates lay it out. No React and no browser APIs, so it runs in the app and on the
// server alike.
import Mustache from 'mustache';
import type { DocumentModel } from '../core/documents/model';
import type { StoredFile } from '../data';
import type { Layout } from '../core/documents/package';
import { documentView, type DocumentViewData } from './view';
import { STANDARD } from './standard';

/**
 * A set of templates: the document, the partials it uses by name, and its stylesheet. A partial
 * named after a kind of document (e.g. `invoice`) is that kind's layout in place of `document`.
 */
export interface Bundle {
  document: string;
  partials: Record<string, string>;
  css: string;
  /** Set on a company's own bundle (src/core/documents/bundle.ts), never on Standard: which version it is. */
  version?: { id: string; number: number };
  /**
   * The company's images and fonts its templates and stylesheet name as stored/<id>, kept in the
   * `files` bucket (src/files.ts). Whoever draws the bundle writes them in as data: (./inline.ts).
   */
  stored?: Record<string, StoredFile>;
  /**
   * Its pages (./pages.ts): a company's own, where it has them. Whoever draws a page uses
   * Standard's for anything missing here, so Standard itself carries none (they load only where
   * pages are drawn), and a version uploaded before pages existed draws Standard's.
   */
  pages?: Partial<PageFiles>;
  /**
   * Its package layouts by name (layouts/<name>.json, src/core/documents/package.ts): a company's
   * own, where its version has any. Without, Standard's are used (bundleLayouts).
   */
  layouts?: Record<string, Layout>;
}

/** What draws pages: written pages (Markdown), a data page and a block for each data source, the frame they're all drawn in, and its stylesheet. */
export interface PageFiles {
  /** The frame every page is drawn in: the words go where it says {{> content}}. */
  frame: string;
  /** Added to the bundle's stylesheet on every page. */
  css: string;
  /** Written pages by name (pages/<name>.md): Markdown with merge fields and blocks. */
  written: Record<string, string>;
  /** A data page's layout by source id. */
  data: Record<string, string>;
  /** A block's template by source id. */
  blocks: Record<string, string>;
}

/**
 * What a document's page may load: its own inline styles, and fonts from `fonts` alone: `data:`
 * where they are written into the page (inlineBundle in ./inline: the server's PDF render, which
 * blocks every request), or one directory of the app's own origin that holds the font files (the
 * app's frames). A company's own bundle (`own`) also has its images and fonts written in as data:,
 * so its page may show `data:` images and fonts and nothing else. Nothing from any address, no
 * scripts, no forms. First in `<head>`, so it covers the rest.
 */
export const documentPolicy = (fonts: string, own = false) =>
  `default-src 'none'; style-src 'unsafe-inline'; font-src ${own && fonts !== 'data:' ? `${fonts} data:` : fonts};${own ? " img-src data:;" : ''} base-uri 'none'; form-action 'none'`;
export const DOCUMENT_POLICY = documentPolicy('data:');

/** The document itself: what goes in the page's `<body>`, and what a live update replaces. */
export function documentBody(model: DocumentModel, bundle: Bundle = STANDARD): string {
  return viewBody(documentView(model), bundle);
}

/** A document's body from its view as it was made (a sent package's snapshot keeps views, so what was sent never changes). */
export function viewBody(view: DocumentViewData, bundle: Bundle = STANDARD): string {
  return `<div class="bd-page">${Mustache.render(layoutFor(bundle, view.kind), view, bundle.partials)}</div>`;
}

/** The template a kind of document draws with: its own layout when the bundle has one, else `document`. */
export const layoutFor = (bundle: Bundle, kind: string) => (Object.prototype.hasOwnProperty.call(bundle.partials, kind) ? bundle.partials[kind] : bundle.document);

/**
 * A whole HTML page holding the document once: the same page shows on screen, prints and makes a
 * PDF. `fonts` is where its policy lets fonts load from (see documentPolicy).
 */
export function renderDocument(model: DocumentModel, bundle: Bundle = STANDARD, fonts = 'data:'): string {
  return renderView(documentView(model), bundle, fonts);
}

/** renderDocument from a view as it was made. */
export function renderView(view: DocumentViewData, bundle: Bundle = STANDARD, fonts = 'data:'): string {
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy(fonts, !!bundle.version)}"><meta charset="utf-8"><title>${Mustache.escape(view.name)}</title><style>${bundle.css}</style></head><body>${viewBody(view, bundle)}</body></html>`;
}
