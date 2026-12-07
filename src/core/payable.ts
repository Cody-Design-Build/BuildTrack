// Documents that take payments: customer invoices (money in) and vendor bills (money out).
//
// Payments are the kernel's records (`payments`): each is for one document, linked by a field
// named after its kind (invoiceId, billId). A plugin describes its kind of document once with a
// `Payable` and gets the rest from here: the payments on a document, what's paid and owed, the
// status to show, and recording or removing a payment, which also moves the document between
// its open status and Paid. Paid is never set by hand.
//
// Pure: no React or browser APIs, so the agent server can use it too.
import type { Activity, Db, Payment, StoredFile } from '../data';
import { localIso, round2, todayYmd, uid } from '../model';
import { describedAs } from './history/described';
import type { RecordChange } from './history/types';
import type { ChangeToUndo } from './history/undo';
import { STATUS_TONE } from '../colors';

/** What every payable document has. */
export interface PayableDoc {
  id: string;
  jobId: string;
  status: string;
  due: string; // yyyy-mm-dd
  updated: string;
  statusDates?: Partial<Record<string, string>>;
}

/** The Db lists that hold records of type T. */
type ListOf<T> = Extract<{ [K in keyof Db]: Db[K] extends T[] ? K : never }[keyof Db], keyof Db>;

/** How one kind of document takes payments. */
export interface Payable<T extends PayableDoc> {
  /** The Db list the documents are in. */
  collection: ListOf<T>;
  /** The field on a Payment that names the document it paid. */
  link: 'invoiceId' | 'billId';
  /** The status that takes payments (e.g. Sent, Open); it turns `paid` once they cover it. */
  open: T['status'];
  paid: T['status'];
  /** Each status's colour. */
  colors: Record<T['status'], string>;
  /** Money we pay out (a bill) rather than receive (an invoice). */
  outgoing: boolean;
  /** "invoice", "bill": for sentences. */
  noun: string;
  label(doc: T): string;
  href(doc: T): string;
  /** What the document is for. */
  amount(db: Db, doc: T): number;
  /** The document's activity entry (who, which document, its amount); `what` is what happened. */
  log(db: Db, doc: T, what: string): Activity;
  /** The activity wording for a new payment, e.g. "Payment received". */
  recorded: string;
}

export type PayableStage<T extends PayableDoc> = T['status'] | 'Partially paid' | 'Overdue';

/** A kind's status colours plus the two stages payments add. */
export const stageColors = <S extends string>(colors: Record<S, string>): Record<S | 'Partially paid' | 'Overdue', string> =>
  ({ ...colors, 'Partially paid': STATUS_TONE.progress, Overdue: STATUS_TONE.alert });

const docsOf = <T extends PayableDoc>(kind: Payable<T>, db: Db) => db[kind.collection] as unknown as T[];

/** Payments made on a document, oldest first. */
export function payableDocPayments<T extends PayableDoc>(kind: Payable<T>, db: Db, docId: string): Payment[] {
  return db.payments.filter((p) => p[kind.link] === docId).sort((a, b) => a.date.localeCompare(b.date) || a.created.localeCompare(b.created));
}

/**
 * What a document is for, what has been paid on it, and what is still owed (only once it's
 * open or paid). `amount` can be passed when the caller has already worked it out.
 */
export function payableMoney<T extends PayableDoc>(kind: Payable<T>, db: Db, doc: T, amount = kind.amount(db, doc)) {
  const pays = payableDocPayments(kind, db, doc.id);
  const paid = round2(pays.reduce((s, p) => s + p.amount, 0));
  const balance = doc.status === kind.open || doc.status === kind.paid ? round2(amount - paid) : 0;
  // lastPaid: date (yyyy-mm-dd) of the most recent payment, '' if none
  return { amount, paid, balance, payments: pays.length, lastPaid: pays.length ? pays[pays.length - 1].date : '' };
}

/** The status to show: an open document is Overdue past its due date, or Partially paid once some is paid. */
export function payableStage<T extends PayableDoc>(kind: Payable<T>, db: Db, doc: T, today: string, amount = () => kind.amount(db, doc)): PayableStage<T> {
  if (doc.status !== kind.open) return doc.status;
  if (doc.due && doc.due < today && payableMoney(kind, db, doc, amount()).balance > 0) return 'Overdue';
  return payableDocPayments(kind, db, doc.id).length ? 'Partially paid' : kind.open;
}

function logPayment<T extends PayableDoc>(kind: Payable<T>, d: Db, doc: T, p: Payment, what: string): Activity {
  const job = d.jobs.find((j) => j.id === doc.jobId);
  return {
    ...kind.log(d, doc, what),
    amount: Math.round(p.amount),
    text: `${what}: ${p.method}${p.reference ? ` #${p.reference}` : ''}${job ? ` on ${job.name}` : ''}`,
    color: kind.colors[kind.paid as T['status']],
  };
}

/** Moves a document between open and paid to match its payments. */
function settle<T extends PayableDoc>(kind: Payable<T>, d: Db, docId: string, paidOn: string): Db {
  const doc = docsOf(kind, d).find((x) => x.id === docId);
  if (!doc || (doc.status !== kind.open && doc.status !== kind.paid)) return d;
  const { balance } = payableMoney(kind, d, doc);
  const status = balance <= 0.005 ? kind.paid : kind.open;
  if (status === doc.status) return d;
  const statusDates: Partial<Record<string, string>> = { ...doc.statusDates };
  if (status === kind.paid) statusDates[kind.paid] = `${paidOn}T12:00:00`;
  else delete statusDates[kind.paid];
  const next = { ...doc, status, statusDates, updated: localIso() } as T;
  const out = { ...d, [kind.collection]: docsOf(kind, d).map((x) => (x.id === docId ? next : x)) } as Db;
  return { ...out, activity: [...out.activity, kind.log(out, next, status === kind.paid ? 'Paid in full' : 'Reopened (payment removed)')] };
}

/** A payment to record: everything but what's filled in here. The link field names the document. */
export type PaymentInput = Omit<Payment, 'id' | 'jobId' | 'created'> & { id?: string };

/** Why a payment can't be recorded on this document ('' when it can): only open documents take payments. */
export function whyNotPay<T extends PayableDoc>(kind: Payable<T>, d: Db, docId: string, amount: number): string {
  const doc = docsOf(kind, d).find((x) => x.id === docId);
  if (!doc) return `That ${kind.noun} no longer exists.`;
  if (doc.status !== kind.open) return `${kind.label(doc)} is ${doc.status}; payments are recorded only while ${/^[aeiou]/.test(kind.noun) ? 'an' : 'a'} ${kind.noun} is ${kind.open}.`;
  if (!(amount > 0)) return 'A payment needs an amount above zero.';
  return '';
}

/** Records a payment on an open document (named by its link field); it turns paid when it's covered. */
export function recordPayablePayment<T extends PayableDoc>(kind: Payable<T>, d: Db, p: PaymentInput): Db {
  const docId = p[kind.link] ?? '';
  if (whyNotPay(kind, d, docId, p.amount)) return d;
  const doc = docsOf(kind, d).find((x) => x.id === docId)!;
  const { receipt, ...rest } = p;
  const payment: Payment = {
    ...rest,
    ...(receipt ? { receipt } : {}),
    id: p.id ?? uid('pay'),
    jobId: doc.jobId,
    amount: round2(p.amount),
    created: localIso(),
  };
  const out = { ...d, payments: [...d.payments, payment] };
  return settle(kind, { ...out, activity: [...out.activity, logPayment(kind, out, doc, payment, kind.recorded)] }, doc.id, payment.date);
}

/** Attaches or clears an optional receipt / lien waiver on an existing payment record. */
export function setPaymentReceipt(db: Db, paymentId: string, receipt: StoredFile | undefined): Db {
  const existing = db.payments.find((p) => p.id === paymentId);
  if (!existing) return db;
  if (!receipt && !existing.receipt) return db;
  const updated: Payment = receipt
    ? { ...existing, receipt }
    : (({ receipt: _old, ...rest }) => rest)(existing);
  return describedAs(
    { ...db, payments: db.payments.map((p) => (p.id === paymentId ? updated : p)) },
    receipt ? `Attached receipt ${receipt.name} to payment` : `Removed receipt from payment`,
  );
}

/** Removes a payment on this kind of document (e.g. a bounced check); a paid one reopens. */
export function deletePayablePayment<T extends PayableDoc>(kind: Payable<T>, d: Db, paymentId: string): Db {
  const p = d.payments.find((x) => x.id === paymentId);
  const docId = p?.[kind.link];
  if (!p || !docId) return d;
  const doc = docsOf(kind, d).find((x) => x.id === docId);
  const out = { ...d, payments: d.payments.filter((x) => x.id !== paymentId) };
  if (!doc) return out;
  return settle(kind, { ...out, activity: [...out.activity, logPayment(kind, out, doc, p, 'Payment removed')] }, doc.id, p.date);
}

// ── Undo (src/core/history/undo.ts) ─────────────────────────────────────────────────────────

/**
 * Undo can't put a document back to a status that takes no payments (a draft) while payments on
 * it remain, those this change recorded aside (undo removes them). Worded like `whyNotMoveBill`.
 */
export function whyNotUndoStatus<T extends PayableDoc>(kind: Payable<T>, d: Db, change: ChangeToUndo): string {
  const recorded = new Set(change.records.filter((r) => r.collection === 'payments' && r.op === 'insert').map((r) => r.recordId));
  for (const r of change.records) {
    if (r.collection !== kind.collection || r.op !== 'update') continue;
    const [was, left] = [r.before as T, r.after as T];
    if (was.status === left.status || was.status === kind.open || was.status === kind.paid) continue;
    if (d.payments.some((p) => p[kind.link] === r.recordId && !recorded.has(p.id))) {
      return `${kind.label(left)} has payments recorded; remove them before moving it back to ${was.status.toLowerCase()}.`;
    }
  }
  return '';
}

/** After an undo, each document it touched, or whose payments it touched, is open or paid as its remaining payments say. */
export function settleAfterUndo<T extends PayableDoc>(kind: Payable<T>, d: Db, restored: RecordChange[]): Db {
  const ids = new Set<string>();
  for (const r of restored) {
    if (r.collection === kind.collection) ids.add(r.recordId);
    if (r.collection === 'payments') {
      const docId = ((r.before ?? r.after) as Payment)[kind.link];
      if (docId) ids.add(docId);
    }
  }
  return [...ids].reduce((out, id) => {
    const doc = docsOf(kind, out).find((x) => x.id === id);
    return doc ? settle(kind, out, id, payableMoney(kind, out, doc).lastPaid || todayYmd()) : out;
  }, d);
}
