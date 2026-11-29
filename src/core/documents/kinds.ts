// Contract documents/v1: every kind of document (a proposal, an invoice, a bid package…),
// registered by the plugin whose records make it. The Documents page, a job's Documents tab and a
// person's or company's page list them all through documentRefs(); later, PDFs and packages find
// one with findDocument() and draw it with the kind's own builder.
import type { Db } from '../../data';
import type { DocumentModel } from './model';
import type { SentRule } from './sent';

/** One document in a list: what it is, who and which job it's for, where it stands, and where its page is. */
export interface DocumentRef {
  kind: string; // the kind's id, e.g. 'proposal'
  collection: string; // the list its record is in
  id: string;
  jobId: string;
  partyId: string; // who it's to or from; '' when nobody in particular (a bid package)
  name: string; // "Invoice 12-3"
  title: string; // what it's about, e.g. "Kitchen remodel"; '' when none
  number: string;
  status: string; // as its own rules show it, e.g. Overdue
  color: string; // the status colour its own screens use
  date: string; // yyyy-mm-dd, the date the document shows
  amount?: number; // what it's for; missing when it has no amount of its own (a bid package)
  href: string;
}

/** What every document record has. */
export interface DocumentRecord {
  id: string;
  jobId: string;
  number: string;
}

/** What a kind says about one of its records; documentRefs() adds the rest from the record. */
export type DocumentFacts = Omit<DocumentRef, 'kind' | 'collection' | 'id' | 'jobId' | 'number'>;

/** A kind of document. Its id is stable: lists filter by it and a layout is named after it. */
export interface DocumentKind<D extends Db = Db, R extends DocumentRecord = DocumentRecord> {
  id: string;
  label: string; // "Change order"
  plural: string; // "Change orders"
  collection: keyof D & string;
  /** Which records in the list are this kind, when the list holds more than one (proposals and change orders). */
  is?(record: R): boolean;
  build(db: D, record: R): DocumentModel;
  /** How each of these records appears in a list, in the same order. Given many at once, so lookups are made once. */
  refs(db: D, records: R[]): DocumentFacts[];
  /** How one of these is marked as sent, by the kind's own status rules (./sent.ts). None: it never changes when sent (a bill). */
  sent?: SentRule<D>;
}

const recordsOf = (db: Db, kind: DocumentKind): DocumentRecord[] => {
  const all = ((db as unknown as Record<string, unknown>)[kind.collection] ?? []) as DocumentRecord[];
  return kind.is ? all.filter((r) => kind.is!(r)) : all;
};

/** Every document of the given kinds, newest first, optionally only one kind's, one job's or one party's. */
export function documentRefs(db: Db, kinds: DocumentKind[], filter: { kind?: string; jobId?: string; partyId?: string } = {}): DocumentRef[] {
  const refs: DocumentRef[] = [];
  for (const kind of kinds) {
    if (filter.kind && kind.id !== filter.kind) continue;
    const records = recordsOf(db, kind).filter((r) => !filter.jobId || r.jobId === filter.jobId);
    kind.refs(db, records).forEach((facts, i) => {
      const r = records[i];
      if (!filter.partyId || facts.partyId === filter.partyId) refs.push({ kind: kind.id, collection: kind.collection, id: r.id, jobId: r.jobId, number: r.number, ...facts });
    });
  }
  return refs.sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number, undefined, { numeric: true }));
}

/** One document of a kind, by its id or its number ("12-3"). */
export function findDocument(db: Db, kinds: DocumentKind[], kind: string, idOrNumber: string): { kind: DocumentKind; record: DocumentRecord } | undefined {
  const k = kinds.find((x) => x.id === kind);
  if (!k) return undefined;
  const records = recordsOf(db, k);
  const record = records.find((r) => r.id === idOrNumber) ?? records.find((r) => r.number === idOrNumber);
  return record && { kind: k, record };
}

/**
 * One document by its id or number, of `kind` when given, else of any kind: what it is, or why
 * not (`missing` when there's none), naming each when several kinds share the number.
 */
export function pickDocument(db: Db, kinds: DocumentKind[], kind: string | undefined, idOrNumber: string): { kind: DocumentKind; record: DocumentRecord } | { why: string; missing: boolean } {
  const found = (kind ? [kind] : kinds.map((k) => k.id)).flatMap((k) => findDocument(db, kinds, k, idOrNumber) ?? []);
  if (found.length === 1) return found[0];
  if (found.length) return { why: `More than one document is numbered ${idOrNumber}: ${found.map((f) => `${f.kind.label} ${f.record.number} (kind ${f.kind.id})`).join(', ')}. Say which kind.`, missing: false };
  const label = kind ? kinds.find((k) => k.id === kind)?.label.toLowerCase() ?? kind : 'document';
  return { why: `No ${label} numbered or with id "${idOrNumber}". Kinds: ${kinds.map((k) => k.id).join(', ')}; list_records or search_records find them.`, missing: true };
}

/** The document a record is, if it is one: the kind of the plugins that are on whose list holds it. */
export function documentOf(db: Db, kinds: DocumentKind[], collection: string, id: string): { kind: DocumentKind; record: DocumentRecord } | undefined {
  for (const kind of kinds) {
    if (kind.collection !== collection) continue;
    const record = recordsOf(db, kind).find((r) => r.id === id);
    if (record) return { kind, record };
  }
  return undefined;
}

/** One way to get a document as a PDF, as Download PDF's menu lists it: the document alone, or a package from a layout (its name). */
export interface PdfChoice {
  id: string;
  label: string;
  layout?: string;
}

/** The ways to download a document of this kind: the document alone, then a package from each of the kind's layouts (layoutsFor in ./package.ts). */
export const pdfChoices = (kind: Pick<DocumentKind, 'label'>, layouts: { name: string; label: string }[] = []): PdfChoice[] => [
  { id: 'document', label: `${kind.label} only` },
  ...layouts.map((l) => ({ id: `layout:${l.name}`, label: l.label, layout: l.name })),
];
