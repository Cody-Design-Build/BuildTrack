// What a document template sees: a DocumentModel (src/core/documents/model.ts) with every
// decision already made. Money and dates are formatted strings, column spans are counted, and
// each optional part is null when it does not show. Templates are Mustache, which has no logic,
// so a template can lay a document out but cannot compute or format a figure.
//
// Every key is always present (null when empty). Mustache looks a missing key up in the outer
// sections, so a row without `label` would print the document's label instead. A choice
// between kinds (a body, a row, a cell) is one key per kind, all null but the one that applies.
//
// Text the app prints as several runs (DocText) stays a list: templates print each part and put
// <!----> between parts, which keeps them separate text nodes, as Chromium needs to place the
// glyphs exactly where the React renderer did.
import { money } from '../model';
import { longDate, type DocCell, type DocColumn, type DocRow, type DocText, type DocumentModel } from '../core/documents/model';

/** Exactly one key holds a value; the others are null. */
type OneOf<T> = { [K in keyof T]: { [P in keyof T]: P extends K ? T[P] : null } }[keyof T];

export type CellView = OneOf<{
  text: { value: string; dash: boolean; sub: string | null; multiline: boolean };
  note: { value: string };
  money: { value: string };
  percent: { value: string };
  quantity: { value: string };
  blank: Record<string, never>;
}>;

export type RowView = OneOf<{
  line: { cells: CellView[] };
  heading: { span: number; text: string; title: string | null };
  subheading: { span: number; text: string };
  subtotal: { span: number | null; of: string; cells: CellView[] };
  total: { span: number | null; label: string; cells: CellView[] };
  group: { name: string; items: string; cells: CellView[] };
}>;

export interface TableView {
  invoice: boolean;
  columns: { label: string; numeric: boolean }[];
  sections: { rows: RowView[] }[];
}

export interface ScopeView {
  groups: { name: string; items: { name: string; has_quantity: boolean; quantity: string; description: string | null; multiline: boolean }[] }[];
}

export type BodyView = OneOf<{ table: TableView; scope: ScopeView; empty: { text: string } }>;

export interface TotalView {
  label: string;
  amount: string;
  grand: boolean;
  payment: { date: string; method: string; reference: string | null } | null;
}

export interface DocumentViewData {
  kind: string;
  name: string;
  type: string;
  stamp: string | null;
  stamp_paid: boolean;
  company: { name: string; license: string | null };
  meta: { label: string; text: string }[];
  parties: { label: string; name: string; address: string | null; note: string[] | null }[];
  title: string | null;
  notes: string | null;
  notes_missing: string | null;
  body: BodyView | null;
  files: string[] | null;
  totals: TotalView[] | null;
  closing: string[];
  approval: { by: string; date: string } | null;
  signatures: { caption: string; has_name: boolean; name: string; date: string | null }[] | null;
  keep: boolean;
}

/**
 * The keys of DocumentViewData, at every depth: a nested object for an object, a one-item list
 * for a list, `true` for a value. The type makes this list match the interfaces exactly, so
 * checks that walk a view or a template's names can trust it.
 */
type Schema<T> = [T] extends [(infer U)[]] ? [Schema<U>] : [T] extends [object] ? { [K in keyof T & string]-?: Schema<NonNullable<T[K]>> } : true;

const CELLS: Schema<CellView[]> = [{ text: { value: true, dash: true, sub: true, multiline: true }, note: { value: true }, money: { value: true }, percent: { value: true }, quantity: { value: true }, blank: {} }];

export const VIEW_SCHEMA: Schema<DocumentViewData> = {
  kind: true,
  name: true,
  type: true,
  stamp: true,
  stamp_paid: true,
  company: { name: true, license: true },
  meta: [{ label: true, text: true }],
  parties: [{ label: true, name: true, address: true, note: [true] }],
  title: true,
  notes: true,
  notes_missing: true,
  body: {
    table: {
      invoice: true,
      columns: [{ label: true, numeric: true }],
      sections: [{
        rows: [{
          line: { cells: CELLS },
          heading: { span: true, text: true, title: true },
          subheading: { span: true, text: true },
          subtotal: { span: true, of: true, cells: CELLS },
          total: { span: true, label: true, cells: CELLS },
          group: { name: true, items: true, cells: CELLS },
        }],
      }],
    },
    scope: { groups: [{ name: true, items: [{ name: true, has_quantity: true, quantity: true, description: true, multiline: true }] }] },
    empty: { text: true },
  },
  files: [true],
  totals: [{ label: true, amount: true, grand: true, payment: { date: true, method: true, reference: true } }],
  closing: [true],
  approval: { by: true, date: true },
  signatures: [{ caption: true, has_name: true, name: true, date: true }],
  keep: true,
};

/**
 * Whether the totals and closing are kept together on one printed page. Every kind but a proposal
 * or a change order is, as the React renderer decided.
 */
const keepsClosingTogether = (kind: DocumentModel['kind']) => kind !== 'proposal' && kind !== 'change-order';

const cents = (n: number) => money(n, true);
const numeric = (c: DocColumn) => c.type !== 'text' && c.type !== 'note';
/** Empty strings print nothing in the app, so a template gets null for them. */
const orNull = (s: string | undefined) => (s ? s : null);
const runs = (t: DocText | undefined) => (t === undefined || t === '' ? [] : Array.isArray(t) ? t : [t]);

const NO_CELL = { text: null, note: null, money: null, percent: null, quantity: null, blank: null };
function cell(column: DocColumn, value: DocCell, sub?: string, multiline = false): CellView {
  switch (column.type) {
    case 'text':
      return { ...NO_CELL, text: { value: value == null ? '' : String(value), dash: value == null, sub: orNull(sub), multiline } };
    case 'note':
      return { ...NO_CELL, note: { value: value == null ? '' : String(value) } };
    case 'money':
      return { ...NO_CELL, money: { value: cents(Number(value)) } };
    case 'percent':
      return { ...NO_CELL, percent: { value: `${Math.round(Number(value) * 10) / 10}%` } };
    case 'quantity':
      return { ...NO_CELL, quantity: { value: value == null ? '' : String(value) } };
    case 'blank':
      return { ...NO_CELL, blank: {} };
  }
}

const NO_ROW = { line: null, heading: null, subheading: null, subtotal: null, total: null, group: null };
function row(r: DocRow, columns: DocColumn[]): RowView {
  const n = columns.length;
  switch (r.kind) {
    case 'line':
      return { ...NO_ROW, line: { cells: r.cells.map((v, i) => cell(columns[i], v, i === 0 ? r.sub : undefined, i === 0 && !!r.multiline)) } };
    case 'heading':
      return { ...NO_ROW, heading: { span: n, text: r.text, title: orNull(r.title) } };
    case 'subheading':
      return { ...NO_ROW, subheading: { span: n, text: r.text } };
    case 'subtotal':
    case 'total': {
      const span = n - r.cells.length;
      const tail = columns.slice(span);
      const shared = { span: span > 1 ? span : null, cells: r.cells.map((v, i) => cell(tail[i], v)) };
      return r.kind === 'subtotal' ? { ...NO_ROW, subtotal: { ...shared, of: r.of } } : { ...NO_ROW, total: { ...shared, label: r.label } };
    }
    case 'group':
      return { ...NO_ROW, group: { name: r.name, items: r.items.join(' · '), cells: r.cells.map((v, i) => cell(columns[i + 1], v)) } };
  }
}

function body(model: DocumentModel): BodyView | null {
  const b = model.body;
  if (!b) return null;
  const none = { table: null, scope: null, empty: null };
  if (b.kind === 'empty') return { ...none, empty: { text: b.text } };
  if (b.kind === 'scope') {
    return {
      ...none,
      scope: {
        groups: b.groups.map((g) => ({
          name: g.name,
          items: g.items.map((l) => ({ name: l.name, has_quantity: l.quantity !== undefined, quantity: l.quantity ?? '', description: orNull(l.description), multiline: !!l.multiline })),
        })),
      },
    };
  }
  return {
    ...none,
    table: {
      invoice: model.kind === 'invoice',
      columns: b.columns.map((c) => ({ label: c.label, numeric: numeric(c) })),
      sections: b.sections.map((rows) => ({ rows: rows.map((r) => row(r, b.columns)) })),
    },
  };
}

export function documentView(model: DocumentModel): DocumentViewData {
  const note = (t: DocText | undefined) => (t ? runs(t) : null);
  return {
    kind: model.kind,
    name: model.name,
    type: model.type,
    stamp: orNull(model.stamp),
    stamp_paid: model.stamp === 'Paid',
    company: { name: model.company.name, license: orNull(model.company.license) },
    meta: model.meta.map((r) => ({ label: r.label, text: 'text' in r ? r.text : longDate(r.date) })),
    parties: model.parties.map((p) => ({ label: p.label, name: p.name, address: orNull(p.address), note: note(p.note) })),
    title: orNull(model.title),
    notes: typeof model.notes === 'string' ? orNull(model.notes) : null,
    notes_missing: typeof model.notes === 'object' ? orNull(model.notes.missing) : null,
    body: body(model),
    files: model.files?.length ? model.files : null,
    totals: model.totals.length
      ? model.totals.map((t) => ({
          label: t.label,
          amount: cents(t.amount),
          grand: !!t.grand,
          payment: t.payment ? { date: longDate(t.payment.date), method: t.payment.method ?? '', reference: orNull(t.payment.reference) } : null,
        }))
      : null,
    closing: runs(model.closing),
    approval: model.approval ? { by: model.approval.by, date: longDate(model.approval.date) } : null,
    signatures: model.signatures
      ? model.signatures.map((s) => ({ caption: s.caption, has_name: s.name !== undefined, name: s.name ?? '', date: s.date ? longDate(s.date) : null }))
      : null,
    keep: keepsClosingTogether(model.kind),
  };
}
