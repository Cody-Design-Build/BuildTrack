// Draws a document from a template bundle: the model becomes a view (./view.ts) and the bundle's
// Mustache templates lay it out. No React and no browser APIs, so it runs in the app and on the
// server alike.
import Mustache from 'mustache';
import type { DocumentModel } from '../core/documents/model';
import type { StoredFile } from '../data';
import { documentView } from './view';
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
  return `<div class="bd-page">${Mustache.render(layoutFor(bundle, model.kind), documentView(model), bundle.partials)}</div>`;
}

/** The template a kind of document draws with: its own layout when the bundle has one, else `document`. */
export const layoutFor = (bundle: Bundle, kind: string) => (Object.prototype.hasOwnProperty.call(bundle.partials, kind) ? bundle.partials[kind] : bundle.document);

/**
 * A whole HTML page holding the document once: the same page shows on screen, prints and makes a
 * PDF. `fonts` is where its policy lets fonts load from (see documentPolicy).
 */
export function renderDocument(model: DocumentModel, bundle: Bundle = STANDARD, fonts = 'data:'): string {
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy(fonts, !!bundle.version)}"><meta charset="utf-8"><title>${Mustache.escape(model.name)}</title><style>${bundle.css}</style></head><body>${documentBody(model, bundle)}</body></html>`;
}
