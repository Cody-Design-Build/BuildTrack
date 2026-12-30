import { documentTitle } from '../../core/documents/title';
// Prints a package where there's no server to make its PDF (local, a preview, the demo): its
// documents and pages drawn in one sealed frame, in order, and printed from there, as Print / PDF
// prints a document. Job files can't go in a print, nor can "Page N of M" run through it; only the
// PDF function merges and numbers. Used for a layout from Download PDF's menu and for a draft on
// its package page. Loaded only when someone prints a package, so micromark
// (src/documents/pages.ts) stays out of the app's first load.
import type { Db } from '../../data';
import type { DocumentKind, DocumentRef } from '../../core/documents/kinds';
import { dataAt, type DataAt, type DataSource } from '../../core/documents/data';
import { mergeFields } from '../../core/documents/merge';
import { resolveParts, type Layout, type PartSpec } from '../../core/documents/package';
import type { Bundle } from '../../documents/render';
import { drawParts, packageHtml } from '../../documents/assemble';
import { FONTS, printPage } from '../../components/DocumentFrame';

/** Prints `parts` drawn at `at` with `bundle` (the screen's, its fonts the app's own), as `title`. Returns what was left out and why. */
export async function printParts(db: Db, kinds: DocumentKind[], sources: DataSource[], at: DataAt, parts: PartSpec[], title: string, bundle: Bundle): Promise<string[]> {
  const resolved = resolveParts(db, kinds, sources, at, parts);
  const drawn = drawParts(resolved.pages, mergeFields(db, at), Object.fromEntries(sources.map((s) => [s.id, s.build(db, at)])), bundle, FONTS);
  const files = drawn.parts.filter((p) => 'file' in p).map((p) => `${p.title} is a job file, which only a downloaded PDF can hold, so it isn't printed.`);
  await printPage(packageHtml(drawn.parts, title, bundle, FONTS), title);
  return [...resolved.warnings, ...drawn.warnings, ...files];
}

/** Prints `layout` for the document `ref`. Returns what was left out and why. */
export const printLayout = (db: Db, kinds: DocumentKind[], sources: DataSource[], ref: DocumentRef, layout: Layout, bundle: Bundle) =>
  printParts(db, kinds, sources, dataAt(db, kinds, ref.jobId, ref), layout.parts, documentTitle(db, ref.jobId, layout.label, ref.number || ref.id), bundle);
