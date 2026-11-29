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
 * What a document's page may load: its own inline styles, and fonts from `fonts` alone: `data:`
 * where they are written into the page (inlineBundle in ./inline: the server's PDF render, which
 * blocks every request), or one directory of the app's own origin that holds the font files (the
 * app's frames). Nothing else from any address, no scripts, no forms. First in `<head>`, so it
 * covers the rest.
 */
export const documentPolicy = (fonts: string) => `default-src 'none'; style-src 'unsafe-inline'; font-src ${fonts}; base-uri 'none'; form-action 'none'`;
export const DOCUMENT_POLICY = documentPolicy('data:');

/** The document itself: what goes in the page's `<body>`, and what a live update replaces. */
export function documentBody(model: DocumentModel, bundle: Bundle = STANDARD): string {
  return `<div class="bd-page">${Mustache.render(bundle.document, documentView(model), bundle.partials)}</div>`;
}

/**
 * A whole HTML page holding the document once: the same page shows on screen, prints and makes a
 * PDF. `fonts` is where its policy lets fonts load from (see documentPolicy).
 */
export function renderDocument(model: DocumentModel, bundle: Bundle = STANDARD, fonts = 'data:'): string {
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy(fonts)}"><meta charset="utf-8"><title>${Mustache.escape(model.name)}</title><style>${bundle.css}</style></head><body>${documentBody(model, bundle)}</body></html>`;
}
