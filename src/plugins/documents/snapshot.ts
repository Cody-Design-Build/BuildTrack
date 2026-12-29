// The frozen copy of a sent package (PackageSnapshot in ./types.ts): every part as it was when it
// was marked as sent (a document's view, a page's words, a data page's source) and, per recipient,
// the merge fields and sources' data its pages were drawn with. The package page draws a sent
// package from this, through the same templates path as a draft (drawParts, in the sealed frame),
// so a later edit to the job or the document doesn't change what it shows. It's data: words people
// typed, escaped by the templates as any record's are. No React; micromark comes with it (the
// written pages' words are read from the bundle), so only the package page and Mark as sent load it.
import { mergeFields } from '../../core/documents/merge';
import type { Bundle } from '../../documents/render';
import { documentView } from '../../documents/view';
import { drawParts, type DrawablePart } from '../../documents/assemble';
import { pageFiles, pageTitle } from '../../documents/pages';
import { partType, resolvePackage, type PackageContext } from './packages';
import type { DocPackage, DocumentsDb, PackageSnapshot, SnapshotPart } from './types';

/** What `pkg` shows now, for each of its recipients, frozen: drawn with `bundle`'s written pages, numbered through unless `numbering` is false. */
export function makeSnapshot(db: DocumentsDb, ctx: PackageContext, pkg: DocPackage, bundle: Bundle, numbering = true): PackageSnapshot {
  const state = resolvePackage(db, ctx, pkg);
  const written = pageFiles(bundle).written;
  const parts = state.parts.map(({ record, name, resolved, warnings }): SnapshotPart => {
    const type = partType(record.part);
    if (!resolved) return { name, type, missing: warnings };
    if ('document' in resolved) return { name, type, view: documentView(resolved.document.model) };
    if ('page' in resolved) {
      const text = written[resolved.page];
      return text === undefined ? { name, type, missing: [`There's no page "${resolved.page}" (pages/${resolved.page}.md).`] } : { name, type, text, title: pageTitle(resolved.page) };
    }
    if ('data' in resolved) return { name, type, data: { id: resolved.data.id, label: resolved.data.label } };
    if ('text' in resolved) return { name, type, text: resolved.text, title: resolved.title };
    return { name, type, file: resolved.file };
  });
  // nothing to show is kept as null, since JSON drops undefined and a source left out reads as one that's off
  const copies = pkg.to.map((to) => {
    const at = { ...state.at, partyId: to };
    return { to, fields: mergeFields(db, at), data: Object.fromEntries(ctx.sources.map((s) => [s.id, s.build(db, at) ?? null])) };
  });
  return { v: 1, name: pkg.name, numbering, parts, copies };
}

/** A snapshot's part drawn for the page: as the draft's parts are (DrawnPackagePart), without the record. */
export interface DrawnSnapshotPart {
  name: string;
  type: string;
  drawn?: ReturnType<typeof drawParts>['parts'][number];
  warnings: string[];
}

/** Reads a snapshot file's text, or says it isn't one. */
export function readSnapshot(text: string): PackageSnapshot | string {
  try {
    const s = JSON.parse(text) as PackageSnapshot;
    return s && s.v === 1 && Array.isArray(s.parts) && Array.isArray(s.copies) ? s : "The sent copy isn't one BuildTrack can read.";
  } catch {
    return "The sent copy isn't one BuildTrack can read.";
  }
}

/** Every part of the snapshot drawn with `bundle` for its copy to `to` (else the first copy), fonts loading from `fonts`. */
export function drawSnapshot(snapshot: PackageSnapshot, to: string | undefined, bundle: Bundle, fonts = 'data:'): DrawnSnapshotPart[] {
  const copy = snapshot.copies.find((c) => c.to === to) ?? snapshot.copies[0];
  const fields = copy?.fields ?? {};
  const data = Object.fromEntries(Object.entries(copy?.data ?? {}).map(([k, v]) => [k, v ?? undefined]));
  return snapshot.parts.map((p): DrawnSnapshotPart => {
    if ('missing' in p) return { name: p.name, type: p.type, warnings: p.missing };
    const part: DrawablePart = 'view' in p ? { view: p.view } : 'text' in p ? { text: p.text, title: p.title } : 'data' in p ? { data: p.data } : { file: p.file };
    const out = drawParts([part], fields, data, bundle, fonts);
    return { name: p.name, type: p.type, drawn: out.parts[0], warnings: out.warnings };
  });
}
