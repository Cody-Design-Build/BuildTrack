// Vendor bills: what we owe subcontractors and suppliers, and what we've paid them.
//
// A bill is a list of charges (each with a cost code, for job costing) entered from the vendor's
// invoice. It's Draft while someone checks it, Open once it's approved to pay, and Paid when
// payments cover it. Like invoices, Paid is never set by hand: recording or removing a payment
// moves the bill between Open and Paid. Payments are the kernel's (src/core/payable.ts), marked with
// billId instead of invoiceId; `billPayable` says how bills take them.
import { addDays, meOf, localIso, round2, uid, nextDocNumber, todayYmd } from '../../model';
import type { Activity, Db, Payment } from '../../data';
import type { Bill, BillLine, BillStatus } from './types';
import type { CostEntry, WaitingItem } from '../../plugins/sdk';
import { STATUS_TONE } from '../../colors';
import { deletePayablePayment, payableDocPayments, payableMoney, payableStage, recordPayablePayment, stageColors, whyNotPay, type Payable, type PayableStage } from '../payable';

export const BILL_STATUS_COLOR: Record<BillStatus, string> = {
  Draft: STATUS_TONE.draft,
  Open: STATUS_TONE.pending,
  Paid: STATUS_TONE.done,
  Void: STATUS_TONE.void,
};

/** Status changes made from the status menu. Paid isn't here: recording payments sets it. */
export const BILL_NEXT: Record<BillStatus, BillStatus[]> = {
  Draft: ['Open', 'Void'],
  Open: ['Draft', 'Void'],
  Paid: [],
  Void: [],
};

export const billLabel = (b: Pick<Bill, 'number'>) => `Bill ${b.number}`;

/** Human-facing display name: leads with the bill's own title, falling back to `Bill 12-1` when untitled. */
export const billDisplayName = (b: Pick<Bill, 'number' | 'title'>) => b.title.trim() || billLabel(b);
export const isBillEditable = (b: Pick<Bill, 'status'>) => b.status === 'Draft';

export const billAmount = (b: Pick<Bill, 'lines'>) => round2(b.lines.reduce((s, l) => s + (Number(l.amount) || 0), 0));

/** Payments made on a bill, oldest first. */
export const billPayments = (db: Db, billId: string): Payment[] => payableDocPayments(billPayable, db, billId);

/** What a bill is for, what has been paid on it, and what we still owe. */
export const billMoney = (db: Db, bill: Bill) => payableMoney(billPayable, db, bill);

export type BillStage = PayableStage<Bill>;
export const BILL_STAGES: BillStage[] = ['Draft', 'Open', 'Partially paid', 'Overdue', 'Paid', 'Void'];
export const BILL_STAGE_COLOR: Record<BillStage, string> = stageColors(BILL_STATUS_COLOR);

/** The status to show: an open bill is Overdue past its due date, or Partially paid once we've paid some. */
export const billStage = (db: Db, bill: Bill, today = todayYmd()): BillStage => payableStage(billPayable, db, bill, today);

/** Totals over a set of bills: approved (open + paid), paid, still owed, overdue, and drafts waiting. */
export function payables(db: Db, bills: Bill[], today = todayYmd()) {
  let billed = 0, paid = 0, overdue = 0, drafts = 0, dueSoon = 0;
  const soon = addDays(today, 7);
  for (const b of bills) {
    const m = billMoney(db, b);
    if (b.status === 'Draft') drafts += m.amount;
    if (b.status !== 'Open' && b.status !== 'Paid') continue;
    billed += m.amount;
    paid += m.paid;
    if (b.status === 'Open' && b.due && b.due < today) overdue += m.balance;
    else if (b.status === 'Open' && b.due && b.due <= soon) dueSoon += m.balance;
  }
  return { billed: round2(billed), paid: round2(paid), owed: round2(billed - paid), overdue: round2(overdue), dueSoon: round2(dueSoon), drafts: round2(drafts) };
}

/** A job's bills and the payments made on them, newest payment first. */
export function jobPayables(db: Db, jobId: string) {
  const bills = db.bills.filter((b) => b.jobId === jobId);
  const ids = new Set(bills.map((b) => b.id));
  const payments = db.payments.filter((p) => p.billId && ids.has(p.billId)).sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));
  return { ...payables(db, bills), bills, payments };
}

export const nextBillNumber = (db: Db, jobId: string) => nextDocNumber(db.bills, jobId);

/** The cost code that matches a vendor's trade ("Electrical" → 11 Electrical), if there is one. */
export function tradeCostCode(db: Db, vendorId: string) {
  const trade = db.accounts.find((a) => a.id === vendorId)?.trade?.toLowerCase().trim();
  if (!trade) return '';
  return db.costCodes.find((c) => c.name.toLowerCase() === trade)?.id ?? db.costCodes.find((c) => c.name.toLowerCase().includes(trade))?.id ?? '';
}

export const newBillLine = (costCodeId = ''): BillLine => ({ id: uid('bl'), description: '', costCodeId, amount: 0 });

export function logBill(d: Db, bill: Bill, what: string): Activity {
  const job = d.jobs.find((j) => j.id === bill.jobId);
  const me = meOf(d)?.name ?? 'You';
  return {
    id: uid('a'),
    date: localIso(),
    partyId: bill.vendorId,
    jobId: bill.jobId,
    title: d.accounts.find((a) => a.id === bill.vendorId)?.name ?? '',
    doc: billLabel(bill),
    amount: Math.round(billAmount(bill)),
    text: `${what} by ${me}${job ? ` on ${job.name}` : ''}`,
    color: what === 'Created' ? STATUS_TONE.draft : BILL_STATUS_COLOR[bill.status],
    billId: bill.id,
  };
}

/** How bills take payments (src/core/payable.ts): money paid out while a bill is Open. */
export const billPayable: Payable<Bill> = {
  collection: 'bills',
  link: 'billId',
  open: 'Open',
  paid: 'Paid',
  colors: BILL_STATUS_COLOR,
  outgoing: true,
  noun: 'bill',
  label: billLabel,
  href: (b) => `/bills/${b.id}`,
  amount: (_db, b) => billAmount(b),
  log: logBill,
  recorded: 'Payment made',
};

/** What a new draft bill starts with besides the defaults (none: one empty line coded to the vendor's trade). */
interface DraftFill {
  title?: string;
  lines?: BillLine[];
  costCodeId?: string; // for the empty line, instead of the vendor's trade
  notes?: string;
  bidId?: string;
}

function addDraft<D extends Db>(d: D, jobId: string, vendorId: string, id: string, what: string, fill: DraftFill = {}): D {
  const t = localIso();
  const today = t.slice(0, 10);
  const bill: Bill = {
    id, jobId, vendorId, number: nextBillNumber(d, jobId), vendorRef: '', title: fill.title ?? '', status: 'Draft',
    date: today, due: addDays(today, 30), lines: fill.lines ?? [newBillLine(fill.costCodeId || tradeCostCode(d, vendorId))], notes: fill.notes ?? '', attachments: [],
    created: t, updated: t, ...(fill.bidId ? { bidId: fill.bidId } : {}),
  };
  const next = { ...d, bills: [...d.bills, bill] };
  return { ...next, activity: [...next.activity, logBill(next, bill, what)] };
}

/** A new draft bill from a vendor on a job, with one empty line coded to the vendor's trade. */
export const createBill = (d: Db, jobId: string, vendorId: string, id = uid('bill')): Db => addDraft(d, jobId, vendorId, id, 'Created');

/** An awarded bid, as far as a bill made against it needs to know. */
export interface BidAward {
  jobId: string;
  vendorId: string; // the sub it was awarded to
  bidId: string;
  title: string;
  costCodeId: string; // the package's cost code
  lines?: BillLine[]; // what's billed; one empty line coded to costCodeId (else the sub's trade) if left out
  notes?: string;
}

/**
 * A draft bill against an awarded bid, linked to it: the one awarding creates, or a later
 * (progress) bill on the same award. `what` is its activity entry.
 */
export const billFromAward = <D extends Db>(d: D, a: BidAward, id = uid('bill'), what = 'Created'): D =>
  addDraft(d, a.jobId, a.vendorId, id, what, { title: a.title, lines: a.lines, costCodeId: a.costCodeId, notes: a.notes, bidId: a.bidId });

/** Edits a draft bill. Attachments can be changed at any status: they don't change what's owed. */
export function editBill(d: Db, id: string, fn: (b: Bill) => Partial<Bill>): Db {
  const bill = d.bills.find((x) => x.id === id);
  if (!bill) return d;
  const p = fn(bill);
  if (!isBillEditable(bill)) {
    if (!p.attachments) return d;
    return { ...d, bills: d.bills.map((x) => (x.id === id ? { ...x, attachments: p.attachments!, updated: localIso() } : x)) };
  }
  if (p.lines) p.lines = p.lines.map((l) => ({ ...l, amount: round2(Number(l.amount) || 0) }));
  return { ...d, bills: d.bills.map((x) => (x.id === id ? { ...x, ...p, updated: localIso() } : x)) };
}

/**
 * Why a bill can't move to `to` right now ('' when it can): only along BILL_NEXT, never back or
 * void once paid on, and only approved to pay when it's for something.
 */
export function whyNotMoveBill(db: Db, bill: Bill, to: BillStatus): string {
  const label = billLabel(bill);
  if (!BILL_NEXT[bill.status].includes(to)) return `${label} is ${bill.status}; it can move to ${BILL_NEXT[bill.status].join(', ') || 'nothing else'}.`;
  if ((to === 'Void' || to === 'Draft') && db.payments.some((p) => p.billId === bill.id)) return `${label} has payments recorded; remove them before ${to === 'Void' ? 'voiding it' : 'moving it back to draft'}.`;
  // A credit from a vendor (a negative amount) can be approved; a bill for nothing can't.
  if (to === 'Open' && Math.abs(billAmount(bill)) < 0.005) return `${label} has no amount yet.`;
  return '';
}

/** Whether the status menu can move a bill to `to` right now. */
export const canMoveBill = (db: Db, bill: Bill, to: BillStatus) => !whyNotMoveBill(db, bill, to);

export function setBillStatus(d: Db, id: string, status: BillStatus): Db {
  const src = d.bills.find((x) => x.id === id);
  if (!src || !canMoveBill(d, src, status)) return d;
  const t = localIso();
  const statusDates = { ...src.statusDates, [status]: t };
  if (status === 'Draft') delete statusDates.Open;
  const bill: Bill = { ...src, status, updated: t, statusDates };
  const next = { ...d, bills: d.bills.map((x) => (x.id === id ? bill : x)) };
  const what = status === 'Open' ? 'Approved to pay' : status === 'Draft' ? 'Moved back to draft' : `Marked as ${status.toLowerCase()}`;
  return { ...next, activity: [...next.activity, logBill(next, bill, what)] };
}

export function deleteBill(d: Db, id: string): Db {
  const bill = d.bills.find((x) => x.id === id);
  if (!bill || !isBillEditable(bill)) return d;
  return { ...d, bills: d.bills.filter((x) => x.id !== id) };
}

/** Why a payment can't be recorded on this bill ('' when it can). */
export const whyNotPayBill = (d: Db, billId: string, amount: number) => whyNotPay(billPayable, d, billId, amount);

/** Records money paid on an open bill; the bill turns Paid when it's covered. */
export const recordBillPayment = (d: Db, p: Omit<Payment, 'id' | 'jobId' | 'created' | 'invoiceId'> & { billId: string; id?: string }): Db =>
  recordPayablePayment(billPayable, d, p);

/** Removes a payment made on a bill (e.g. a voided check); a paid bill goes back to Open. */
export const deleteBillPayment = (d: Db, paymentId: string): Db => deletePayablePayment(billPayable, d, paymentId);

/** costs/v1: each line of an approved (open or paid) bill is actual cost, with its share of what's been paid. */
export function billCostEntries(db: Db, jobId?: string): CostEntry[] {
  return db.bills.flatMap((bill) => {
    if ((jobId && bill.jobId !== jobId) || (bill.status !== 'Open' && bill.status !== 'Paid')) return [];
    const total = billAmount(bill);
    const paid = db.payments.filter((p) => p.billId === bill.id).reduce((s, p) => s + p.amount, 0);
    const vendor = db.accounts.find((a) => a.id === bill.vendorId)?.name;
    return bill.lines.map((l) => ({
      jobId: bill.jobId, costCodeId: l.costCodeId, kind: 'actual' as const, amount: l.amount,
      paid: total ? (paid * l.amount) / total : 0, vendorId: bill.vendorId, date: bill.date,
      label: `${billLabel(bill)}${vendor ? ` · ${vendor}` : ''}${l.description ? ` · ${l.description}` : ''}`,
      source: { plugin: 'buildtrack.bills', id: bill.id, href: `/bills/${bill.id}` },
    }));
  });
}

/** waiting/v1: bills still to be checked and approved. */
export const draftBills = (db: Db): WaitingItem[] =>
  db.bills.filter((b) => b.status === 'Draft').map((b) => ({ id: b.id, partyId: b.vendorId, label: billLabel(b), ...(b.title.trim() ? { title: b.title.trim() } : {}), amount: billAmount(b), href: `/bills/${b.id}` }));
