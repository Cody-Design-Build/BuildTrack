// Contract sources/v1: named data a company's own pages can show (a contract summary, the scope by
// area, the job's schedule…), offered by core and by the plugins that know the facts. Every value is
// a string already formatted by the rules documents use, or a list or group of them: a template
// can't format or compute, so no design can print a wrong number. Each source describes its output
// in `fields`, which is what a page's fields are checked against.
import type { Db } from '../../data';
import { money } from '../../model';
import type { PluginBase } from '../../plugins/sdk';
import { findDocument, type DocumentKind, type DocumentRef } from './kinds';
import { longDate, type DocumentModel } from './model';

/** One field of a source: words, a list of rows, or a group of named fields. `about` says what it holds. */
export type Field =
  | { type: 'text'; about: string }
  | { type: 'list'; about: string; fields: FieldSchema }
  | { type: 'group'; about: string; fields: FieldSchema };
export type FieldSchema = Record<string, Field>;

export const text = (about: string) => ({ type: 'text', about }) as const;
export const list = <F extends FieldSchema>(about: string, fields: F) => ({ type: 'list', about, fields }) as const;
export const group = <F extends FieldSchema>(about: string, fields: F) => ({ type: 'group', about, fields }) as const;

/** The data a schema describes: every field present, text as a string ('' when empty), a list as rows, a group as its fields. */
export type DataOf<S extends FieldSchema> = {
  [K in keyof S]: S[K] extends { type: 'list'; fields: infer F extends FieldSchema }
    ? DataOf<F>[]
    : S[K] extends { type: 'group'; fields: infer F extends FieldSchema }
      ? DataOf<F>
      : string;
};

/** Where a page is drawn: for a job, maybe with one of its documents (its model built once), maybe for one party. */
export interface DataAt {
  jobId: string;
  document?: { ref: DocumentRef; model: DocumentModel };
  partyId?: string; // who this copy goes to; otherwise the document's party, otherwise the job's customer
}

/** A named source. Left out, `S` is any schema: a list of sources holds each with its own. */
export interface DataSource<D extends Db = Db, S extends FieldSchema = any> {
  id: string; // lowercase words joined by underscores, as a page names it: contract_summary
  label: string;
  about: string; // what it holds, and what it needs (e.g. a proposal or change order)
  fields: S;
  /** Its data here, or undefined when it has nothing to say here (it needs a document and there's none of its kind). */
  build(db: D, at: DataAt): DataOf<S> | undefined;
}

/** An amount with cents, as documents print it, except that lines cancelling out to a hair below zero read $0.00, not -$0.00. */
export const amount = (n: number) => money(Math.abs(n) < 0.005 ? 0 : n, true);

/** Sources whose `db` is a plugin's own view of the data: `sourceFor<ScheduleDb>()({…})`. */
export const sourceFor = <D extends Db>() => <S extends FieldSchema>(s: DataSource<D, S>) => s;
export const defineSource = sourceFor<Db>();

/** Where to draw for this job and, when given, this document of it. */
export function dataAt(db: Db, kinds: DocumentKind[], jobId: string, ref?: DocumentRef, partyId?: string): DataAt {
  const found = ref && findDocument(db, kinds, ref.kind, ref.id);
  return { jobId, partyId, document: found ? { ref: ref!, model: found.kind.build(db, found.record) } : undefined };
}

/** Core's sources: a document's signature lines, as its own builder lays them out. */
const signatures = defineSource({
  id: 'signatures',
  label: 'Signatures',
  about: "The document's signature lines, each a caption, the name printed under it and the date once signed. Needs a document.",
  fields: { lines: list('Each signature line, in order', { caption: text('e.g. Customer signature'), name: text('Who signs, when known'), date: text('When it was signed, e.g. March 3, 2027') }) },
  build: (_db, at) => at.document && { lines: (at.document.model.agreementSignatures ?? at.document.model.signatures ?? []).map((s) => ({ caption: s.caption, name: s.name ?? '', date: longDate(s.date) })) },
});

/** Every source from core and from the plugins given (the ones that are on), in that order. */
export const dataSources = (plugins: Pick<PluginBase, 'dataSources'>[]): DataSource[] => [signatures, ...plugins.flatMap((p) => p.dataSources ?? [])];
