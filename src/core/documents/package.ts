// Packages: one PDF made of parts, a document with pages around it (a cover letter, data pages, the
// construction agreement) and, later, files from the job. A layout is a package a company sends
// often, kept in its document templates as layouts/<name>.json: which kinds of document it is for,
// its parts in order, and whether "Page N of M" is stamped through the whole PDF. Download PDF lists
// one entry per layout for a document's kind; the PDF function (src/documents/server/http.ts) makes
// it, and with no server the app prints its pages in one frame (src/documents/assemble.ts draws
// them). Plain code with no drawing and no checks in it (those are ./layout-check.ts), so the
// app's first load can list layouts and stay small.
import type { Db, StoredFile } from '../../data';
import type { Bundle } from '../../documents/render';
import { STANDARD_LAYOUT_FILES } from '../../documents/standard/layouts';
import { documentRefs, findDocument, type DocumentKind, type DocumentRef } from './kinds';
import type { DataAt, DataSource } from './data';
import type { DocumentModel } from './model';

/** The packet opened by default on a document's tab, independent of any in-session selection. */
export function latestDraftFor<T extends { status: string; about?: { kind: string; id: string }; updated: string }>(
  packages: readonly T[], document: { kind: string; id: string },
): T | undefined {
  return packages
    .filter(p => p.status === 'Draft' && p.about?.kind === document.kind && p.about.id === document.id)
    .sort((a, b) => b.updated.localeCompare(a.updated))[0];
}

/** One part of a package: a document (the one it's sent with, or another of the job's), a data page, a written page, a one-off page, or a file. */
export type PartSpec =
  | { document: 'this' | { kind: string; id: string } }
  | { data: string }
  | { page: string }
  | { text: string; title: string }
  | { file: StoredFile };

export const hasConstructionAgreement = (parts: PartSpec[]) =>
  parts.some(part => 'page' in part && part.page === 'construction-agreement');

/** A layout: layouts/<name>.json in a bundle. `label` is how Download PDF's menu names it. */
export interface Layout {
  name: string;
  label: string;
  for: string[]; // kinds of document, e.g. ['proposal']
  numbering: boolean; // "Page N of M" on every page, the job's files' pages too
  parts: PartSpec[];
}

/** A part found: the document built, the source, the page's name (drawn later, with the bundle), the words, or the file. */
export type ResolvedPart =
  | { document: { ref: DocumentRef; model: DocumentModel } }
  | { data: DataSource }
  | { page: string }
  | { text: string; title: string }
  | { file: StoredFile };

/** The most parts one package has. */
export const MAX_PARTS = 40;
/** A layout's or page's name: lowercase words joined by hyphens. */
export const LAYOUT_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** A layout's name as people read it, when it gives no label: proposal-contract → Proposal contract. */
export const nameAsWords = (name: string) => name.replace(/-+/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** A layout as its file in a kit. */
export const layoutJson = (l: Layout) => `${JSON.stringify({ label: l.label, for: l.for, numbering: l.numbering, parts: l.parts }, null, 2)}\n`;

let standard: Record<string, Layout> | undefined;
/** Standard's layouts, read as they are: its own files, which the check passes (./layout-check.ts reads a company's). */
export function standardLayouts(): Record<string, Layout> {
  return (standard ??= Object.fromEntries(Object.entries(STANDARD_LAYOUT_FILES).map(([name, text]) => {
    const raw = JSON.parse(text) as Omit<Layout, 'name'>;
    return [name, { name, label: raw.label ?? nameAsWords(name), for: raw.for, numbering: raw.numbering !== false, parts: raw.parts }];
  })));
}

/** A bundle's layouts: its own when it has any, else Standard's (a version uploaded before layouts existed has none). */
export const bundleLayouts = (bundle?: Pick<Bundle, 'layouts'>): Record<string, Layout> =>
  (bundle?.layouts && Object.keys(bundle.layouts).length ? bundle.layouts : standardLayouts());

/** The layouts for a kind of document, by label. */
export const layoutsFor = (bundle: Pick<Bundle, 'layouts'> | undefined, kind: string): Layout[] =>
  Object.values(bundleLayouts(bundle)).filter((l) => l.for.includes(kind)).sort((a, b) => a.label.localeCompare(b.label));

/**
 * The parts of a package drawn at `at` (a job, and the document it's sent with), each found: what
 * can't be is left out, and `warnings` say why. Parts come from one job: a document of another job
 * is left out. A data page whose source no feature that's on offers is left out. Pages are only
 * named here; the drawing reads them from the bundle.
 */
export function resolveParts(db: Db, kinds: DocumentKind[], sources: DataSource[], at: DataAt, parts: PartSpec[], packet: PartSpec[] = parts): { pages: ResolvedPart[]; warnings: string[] } {
  const pages: ResolvedPart[] = [];
  const warnings: string[] = [];
  for (const part of parts) {
    if ('document' in part) {
      if (part.document === 'this') {
        if (at.document) pages.push({ document: at.document });
        else warnings.push("The package has no document of its own, so {\"document\": \"this\"} is left out.");
        continue;
      }
      const { kind, id } = part.document;
      const found = findDocument(db, kinds, kind, id);
      const ref = found && documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === found.record.id);
      if (!found || !ref) warnings.push(`There's no ${kinds.find((k) => k.id === kind)?.label.toLowerCase() ?? `document of the kind "${kind}"`} "${id}", so it's left out.`);
      else if (found.record.jobId !== at.jobId) warnings.push(`${ref.name} is for another job, so it's left out: a package's parts come from one job.`);
      else pages.push({ document: { ref, model: found.kind.build(db, found.record) } });
    } else if ('data' in part) {
      const source = sources.find((s) => s.id === part.data);
      if (source) pages.push({ data: source });
      else warnings.push(`No feature that's on offers the data "${part.data}", so its page is left out.`);
    } else if ('page' in part) pages.push({ page: part.page });
    else if ('text' in part) pages.push({ text: part.text, title: part.title });
    else pages.push({ file: part.file });
  }
  // Keep the original model available for the agreement's signature block.
  if (hasConstructionAgreement(packet)) {
    for (const page of pages) {
      if ('document' in page && page.document.model.kind === 'proposal') {
        page.document = { ...page.document, model: { ...page.document.model, closing: '', signatures: undefined } };
      }
    }
  }
  return { pages, warnings };
}
