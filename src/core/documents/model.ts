// What is on a customer or vendor document (a bill, an invoice…), in one shape for every kind.
// Builders (billDocument, invoiceDocument, budgetDocument here; bidPackageDocument in the Bids
// plugin) fill it from the data and its rules; the template bundle (src/documents/, the built-in
// Standard) draws any of them. Amounts are numbers and dates are yyyy-mm-dd, so a renderer formats
// them its own way; sentences are already written.
import type { Db, Payment } from '../../data';
import { localIso } from '../../model';

/**
 * Words to print. Given in parts, each part is printed as its own text run, as the documents
 * each plugin used to draw did: Chromium places glyphs per run, so joining them would move text
 * by a fraction of a pixel.
 */
export type DocText = string | string[];

/** A row in the block of facts at the top right: "Number 12-3", "Due March 3, 2027". */
export type MetaRow = { label: string; text: string } | { label: string; date: string };

/** Who the document is to or about, and the project: a label, a name and a line or two. */
export interface DocParty {
  label: string;
  name: string;
  address?: string;
  note?: DocText; // a secondary line, e.g. the vendor's trade
}

/**
 * A table column. `text` is the description (a missing one, null, shows as a dash), `note` is
 * secondary text such as a cost code, `money` is an amount, `percent` a percentage,
 * `quantity` a count ("18 hr", "2400") and `blank` a space for the reader to fill in.
 */
export interface DocColumn {
  label: string;
  type: 'text' | 'note' | 'money' | 'percent' | 'quantity' | 'blank';
}

/** One cell per column: a string for text and quantity columns, a number for money and percentages, null for blanks. */
export type DocCell = string | number | null;

/**
 * A table row: a line with one cell per column (and a description under the first); a heading
 * across the table (with the title of what it heads, if any) or a smaller one inside a section;
 * a subtotal, "<of> subtotal", or the table's total, each then figures for the last columns; or a
 * whole group as one line, its name over what it includes, then figures for the other columns.
 */
export type DocRow =
  | { kind: 'line'; cells: DocCell[]; sub?: string; multiline?: boolean }
  | { kind: 'heading'; text: string; title?: string }
  | { kind: 'subheading'; text: string }
  | { kind: 'subtotal'; of: string; cells: DocCell[] }
  | { kind: 'total'; label: string; cells: DocCell[] }
  | { kind: 'group'; name: string; items: string[]; cells: DocCell[] };

/** A group of a scope of work: what's included, without prices. */
export interface DocScopeGroup {
  name: string;
  items: { name: string; quantity?: string; description?: string; multiline?: boolean }[];
}

/**
 * The lines, in sections (a budget billed, a group…); a scope of work with one price for it all;
 * or what to say when there's nothing.
 */
export type DocBody =
  | { kind: 'table'; columns: DocColumn[]; sections: DocRow[][] }
  | { kind: 'scope'; groups: DocScopeGroup[] }
  | { kind: 'empty'; text: string };

/** A signature line and its caption ("Customer signature — Maya Harper"), filled in with a date once signed. */
export interface DocSignature {
  caption: string;
  name?: string;
  date?: string;
}

/** A line in the totals block. A payment's amount is taken off; `grand` is the bottom line. */
export interface DocTotal {
  label: string;
  amount: number;
  payment?: Pick<Payment, 'date' | 'method' | 'reference'>;
  grand?: true;
}

export interface DocumentModel {
  kind: string; // its kind's id (src/core/documents/kinds.ts): 'proposal', 'invoice'…
  name: string; // what the document is called, e.g. "Bill 12-3"
  type: string; // the kind of document, printed large: "Bill", "Invoice", "Change Order"
  stamp?: string; // a status across the corner: Declined, Paid, Void…
  company: { name: string; license?: string };
  meta: MetaRow[];
  parties: DocParty[];
  title?: string;
  notes?: string | { missing: string }; // or what to say in their place
  body?: DocBody;
  files?: string[]; // names of the files that come with it
  totals: DocTotal[];
  closing: DocText; // the sentence under the totals
  approval?: { by: string; date: string }; // who signed it, and when
  signatures?: DocSignature[];
  agreementSignatures?: DocSignature[]; // available to attached pages even when the proposal is unsigned
}

export const companyOf = (db: Db): DocumentModel['company'] => ({ name: db.companyName, license: db.companyLicense });

/** The job a document is for, as its "Project" block. */
export function projectOf(db: Db, jobId: string): DocParty {
  const job = db.jobs.find((j) => j.id === jobId);
  return { label: 'Project', name: job?.name ?? '', address: job?.address };
}

/** "March 3, 2027" from a yyyy-mm-dd date (or the date part of a stored datetime). */
export const longDate = (ymd?: string) => (ymd ? new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '');

/** The local yyyy-mm-dd date of a stored datetime. */
export const localYmd = (iso: string) => localIso(new Date(iso)).slice(0, 10);

/** A person's or company's name and address, as a document shows who it's for. */
export function partyOf(db: Db, id: string) {
  const a = db.accounts.find((x) => x.id === id);
  if (a) return { name: a.name, address: a.address };
  const p = db.people.find((x) => x.id === id);
  return p && { name: `${p.firstName} ${p.lastName}`.trim(), address: p.address };
}
