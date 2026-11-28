// What is on a customer or vendor document (a bill, an invoice…), in one shape for every kind.
// Builders (billDocument, invoiceDocument…) fill it from core's data and rules; one renderer
// (src/components/DocumentView.tsx) draws any of them. Amounts are numbers and dates are
// yyyy-mm-dd, so a renderer formats them its own way; sentences are already written.
import type { Db } from '../../data';

/** A row in the block of facts at the top right: "Number 12-3", "Due March 3, 2027". */
export type MetaRow = { label: string; text: string } | { label: string; date: string };

/** Who the document is to or about, and the project: a label, a name and a line or two. */
export interface DocParty {
  label: string;
  name: string;
  address?: string;
  note?: string; // a secondary line, e.g. the vendor's trade
}

/**
 * A table column. `text` is the description (a missing one, null, shows as a dash), `note` is
 * secondary text such as a cost code, `money` is an amount, `percent` a percentage.
 */
export interface DocColumn {
  label: string;
  type: 'text' | 'note' | 'money' | 'percent';
}

/** One cell per column: a string for text columns, a number for money and percentages. */
export type DocCell = string | number | null;

/**
 * A table row: a line with one cell per column; a heading across the table (with the title of
 * what it heads, if any) or a smaller one inside a section; or a subtotal, "<of> subtotal" then
 * figures for the last columns.
 */
export type DocRow =
  | { kind: 'line'; cells: DocCell[] }
  | { kind: 'heading'; text: string; title?: string }
  | { kind: 'subheading'; text: string }
  | { kind: 'subtotal'; of: string; cells: DocCell[] };

/** The lines, in sections (a budget billed, a group…), or what to say when there are none. */
export type DocBody = { kind: 'table'; columns: DocColumn[]; sections: DocRow[][] } | { kind: 'empty'; text: string };

/** A line in the totals block. A payment's amount is taken off; `grand` is the bottom line. */
export interface DocTotal {
  label: string;
  amount: number;
  payment?: { date: string; method: string; reference: string };
  grand?: true;
}

export type DocumentKind = 'bill' | 'invoice';

export interface DocumentModel {
  kind: DocumentKind;
  name: string; // what the document is called, e.g. "Bill 12-3"
  type: string; // the kind of document, printed large: "Bill", "Invoice"
  stamp?: string; // a status across the corner: Draft, Paid, Void…
  company: { name: string; license?: string };
  meta: MetaRow[];
  parties: DocParty[];
  title?: string;
  notes?: string;
  body: DocBody;
  totals: DocTotal[];
  closing: string; // the sentence under the totals
}

export const companyOf = (db: Db): DocumentModel['company'] => ({ name: db.companyName, license: db.companyLicense });

/** "March 3, 2027" from a yyyy-mm-dd date (or the date part of a stored datetime). */
export const longDate = (ymd?: string) => (ymd ? new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '');

/** A person's or company's name and address, as a document shows who it's for. */
export function partyOf(db: Db, id: string) {
  const a = db.accounts.find((x) => x.id === id);
  if (a) return { name: a.name, address: a.address };
  const p = db.people.find((x) => x.id === id);
  return p && { name: `${p.firstName} ${p.lastName}`.trim(), address: p.address };
}
