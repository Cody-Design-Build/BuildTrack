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
 * A whole HTML page holding the document twice, as the app does today: once for the screen and
 * once for print (`.print-only`, shown only when printing).
 */
export function renderDocument(model: DocumentModel, bundle: Bundle = STANDARD): string {
  const doc = Mustache.render(bundle.document, documentView(model), bundle.partials);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${Mustache.escape(model.name)}</title><style>${bundle.css}</style></head><body><div class="bt-doc-col">${doc}</div><div class="print-only">${doc}</div></body></html>`;
}
