// Draws a document from a template bundle: the model becomes a view (./view.ts) and the bundle's
// Mustache templates lay it out. No React and no browser APIs, so it runs in the app and on the
// server alike.
import Mustache from 'mustache';
import type { DocumentModel } from '../core/documents/model';
import { documentView } from './view';
import { STANDARD } from './standard';

/** A set of templates: the document, the partials it uses by name, and its stylesheet. */
export interface Bundle {
  document: string;
  partials: Record<string, string>;
  css: string;
}

/**
 * What a document's page may load: its own inline styles, and fonts written into it as `data:`
 * URLs (inlineBundle in ./inline). Nothing from any address, no scripts, no forms. First in `<head>`, so it covers the rest.
 */
export const DOCUMENT_POLICY = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";

/** The document itself: what goes in the page's `<body>`, and what a live update replaces. */
export function documentBody(model: DocumentModel, bundle: Bundle = STANDARD): string {
  return `<div class="bd-page">${Mustache.render(bundle.document, documentView(model), bundle.partials)}</div>`;
}

/** A whole HTML page holding the document once: the same page shows on screen, prints and makes a PDF. */
export function renderDocument(model: DocumentModel, bundle: Bundle = STANDARD): string {
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${DOCUMENT_POLICY}"><meta charset="utf-8"><title>${Mustache.escape(model.name)}</title><style>${bundle.css}</style></head><body>${documentBody(model, bundle)}</body></html>`;
}
