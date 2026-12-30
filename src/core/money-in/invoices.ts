import { nextNumber } from './numbering';
// Progress invoicing: billing percentages of approved budget lines.
//
// Each invoice stores, per budget line, the percent complete TO DATE. A line an invoice doesn't
// mention stays where it was. "Previously billed" percent for a draft is the sum of what every
// sent or paid invoice on the job billed for that line; when an invoice is sent, that percent is
// frozen on it (billedFrom), so voiding another invoice later never changes an invoice the customer
// already has; the voided amount simply becomes billable again on the next draft.
//
// What a line bills follows its budget's money rule (rules.ts):
//   - LEGACY: (to date − previously billed) percent × the line's unrounded price, rounded to the
//     cent on each invoice. Main's arithmetic, unchanged.
//   - EXACT: the line's price billed to date (billedAt, exact to the cent) less what the sent and
//     paid invoices actually billed for it, so invoices that take a line to 100% bill exactly its
//     price between them, whichever were voided on the way. A line the draft leaves where it was
//     bills nothing, unless it is complete: then it bills what is left of its price. Sending the
//     invoice freezes what it billed for these lines, and what had been billed before, in cents
//     (billedCents), so it prints the same forever.
// A sent invoice without billedCents was sent under the legacy rule, by this version before any
// budget was exact or by a browser still running an older one, so every line on it prints as the
// legacy rule bills it: what that browser showed when it was sent.
//
// Payments are separate records against one invoice (core's, src/core/payable.ts; how invoices
// take them is `invoicePayable`). An invoice's balance is its amount minus its payments; it turns
// Paid when the balance reaches zero and back to Sent if a payment is removed. Paid is never set
// by hand.
import { addDays, cents, meOf, localIso, round2, uid, todayYmd } from '../../model';
import type { Activity, Db, Payment } from '../../data';
import type { Budget, BudgetLine, Invoice, InvoiceStatus, LineBilling } from './types';
import { addBudgets, linesByBudget } from './budgets';
import { EXACT, LEGACY, moneyRule } from './rules';
import { STATUS_TONE } from '../../colors';
import type { WaitingItem } from '../../plugins/sdk';
import { deletePayablePayment, payableDocPayments, payableMoney, payableStage, recordPayablePayment, stageColors, whyNotPay, type Payable, type PayableStage } from '../payable';

export const INVOICE_STATUS_COLOR: Record<InvoiceStatus, string> = {
  Draft: STATUS_TONE.draft,
  Sent: STATUS_TONE.pending,
  Paid: STATUS_TONE.done,
  Void: STATUS_TONE.void,
};

/** Status changes made from the status menu. Paid isn't here: recording payments sets it. */
export const INVOICE_NEXT: Record<InvoiceStatus, InvoiceStatus[]> = {
  Draft: ['Sent'],
  Sent: ['Void'],
  Paid: [],
  Void: [],
};

export const invoiceLabel = (i: Pick<Invoice, 'number'>) => `Invoice ${i.number}`;

/** Human-facing display name: leads with the invoice's own title, falling back to `Invoice 12-1` when untitled. */
export const invoiceDisplayName = (i: Pick<Invoice, 'number' | 'title'>) => i.title.trim() || invoiceLabel(i);
export const isInvoiceEditable = (i: Pick<Invoice, 'status'>) => i.status === 'Draft';

const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/** EXACT rule: what a line priced at `value` has been billed, exactly to the cent, once it is `pct` percent complete. */
export const billedAt = (value: number, pct: number) => cents([value], [pct]) / 100;

/**
 * EXACT rule: what a draft bills for a line, in cents: its price billed to date less what earlier
 * invoices billed for it (`before`). Nothing when the draft leaves the line's amount to date where
 * it was, unless the line is complete, so a complete line always ends at exactly its price.
 */
export function lineBill(value: number, prevPct: number, toDatePct: number, before: number): number {
  const toDate = cents([value], [toDatePct]);
  return toDate !== cents([value], [prevPct]) || toDatePct >= 100 ? toDate - before : 0;
}

/** Approved budgets on a job, proposals first, in the order they were created. */
export function billableBudgets(db: Db, jobId: string): Budget[] {
  return db.budgets
    .filter((b) => b.jobId === jobId && b.status === 'Approved')
    .sort((a, b) => Number(a.kind === 'Change Order') - Number(b.kind === 'Change Order') || a.created.localeCompare(b.created));
}

const counts = (i: Invoice) => i.status === 'Sent' || i.status === 'Paid';

/** Percent of each line an invoice itself billed (to date minus what was billed before it). */
function billedBy(inv: Invoice): Map<string, number> {
  const from = inv.billedFrom ?? {};
  const out = new Map<string, number>();
  for (const id of new Set([...Object.keys(inv.progress), ...Object.keys(from)])) {
    const delta = (inv.progress[id] ?? from[id] ?? 0) - (from[id] ?? 0);
    if (delta) out.set(id, delta);
  }
  return out;
}

/** Percent of each budget line billed before this invoice. */
export function previousProgress(db: Db, inv: Invoice): Map<string, number> {
  if (!isInvoiceEditable(inv) && inv.billedFrom) return new Map(Object.entries(inv.billedFrom));
  const prev = new Map<string, number>();
  for (const other of db.invoices) {
    if (other.jobId !== inv.jobId || other.id === inv.id || !counts(other)) continue;
    for (const [id, pct] of billedBy(other)) prev.set(id, (prev.get(id) ?? 0) + pct);
  }
  return prev;
}

export interface InvoiceRow {
  line: BudgetLine;
  value: number; // the line's price (its "scheduled value")
  prevPct: number;
  prevAmount: number;
  toDatePct: number;
  thisAmount: number;
}

export interface InvoiceSection {
  budget: Budget;
  rows: InvoiceRow[];
  value: number;
  prevAmount: number;
  thisAmount: number;
  toDateAmount: number;
}

/**
 * The invoice's sections (one per included budget) with every line's billing worked out, each
 * under its budget's money rule (see the top of this file).
 */
export function invoiceSections(db: Db, inv: Invoice, byBudget = linesByBudget(db)): InvoiceSection[] {
  const prev = previousProgress(db, inv);
  const draft = isInvoiceEditable(inv);
  let before: Map<string, number> | undefined;
  return inv.budgetIds
    .map((id) => db.budgets.find((b) => b.id === id))
    .filter((b): b is Budget => !!b)
    .map((budget) => {
      const lines = byBudget.get(budget.id) ?? [];
      if (!moneyRule(budget).exact || !(draft || inv.billedCents)) return legacySection(budget, lines, inv, prev);
      const frozen = draft ? undefined : inv.billedCents;
      const billing = (line: BudgetLine, value: number, prevPct: number, toDatePct: number): LineBilling => {
        if (frozen) return frozen[line.id] ?? { before: 0, now: 0 };
        const was = (before ??= billedBefore(db, inv, byBudget)).get(line.id) ?? 0;
        return { before: was, now: lineBill(value, prevPct, toDatePct, was) };
      };
      return exactSection(budget, lines, inv, prev, billing);
    });
}

/** A section under the LEGACY rule: main's arithmetic, unchanged. */
function legacySection(budget: Budget, lines: BudgetLine[], inv: Invoice, prev: Map<string, number>): InvoiceSection {
  const rows = lines.map((line): InvoiceRow => {
    const value = LEGACY.linePrice(line);
    const prevPct = prev.get(line.id) ?? 0;
    const toDatePct = inv.progress[line.id] ?? prevPct;
    return { line, value, prevPct, prevAmount: round2((value * prevPct) / 100), toDatePct, thisAmount: round2((value * (toDatePct - prevPct)) / 100) };
  });
  const sum = (f: (r: InvoiceRow) => number) => round2(rows.reduce((s, r) => s + f(r), 0));
  return {
    budget,
    rows,
    value: sum((r) => r.value),
    prevAmount: sum((r) => r.prevAmount),
    thisAmount: sum((r) => r.thisAmount),
    toDateAmount: sum((r) => r.prevAmount + r.thisAmount),
  };
}

/** A section under the EXACT rule: whole cents, each line billed as `billing` says (frozen once sent). */
function exactSection(budget: Budget, lines: BudgetLine[], inv: Invoice, prev: Map<string, number>, billing: (line: BudgetLine, value: number, prevPct: number, toDatePct: number) => LineBilling): InvoiceSection {
  let value = 0, before = 0, now = 0;
  const rows = lines.map((line): InvoiceRow => {
    const price = EXACT.linePrice(line);
    const prevPct = prev.get(line.id) ?? 0;
    const toDatePct = inv.progress[line.id] ?? prevPct;
    const c = billing(line, price, prevPct, toDatePct);
    value += Math.round(price * 100);
    before += c.before;
    now += c.now;
    return { line, value: price, prevPct, prevAmount: c.before / 100, toDatePct, thisAmount: c.now / 100 };
  });
  return { budget, rows, value: value / 100, prevAmount: before / 100, thisAmount: now / 100, toDateAmount: (before + now) / 100 };
}

/**
 * Cents the sent and paid invoices on the job, other than this one, billed for each line of an
 * EXACT budget: what each froze, or for one sent under the legacy rule, what that rule billed.
 */
function billedBefore(db: Db, inv: Invoice, byBudget: ReturnType<typeof linesByBudget>): Map<string, number> {
  const before = new Map<string, number>();
  const add = (id: string, c: number) => before.set(id, (before.get(id) ?? 0) + c);
  for (const other of db.invoices) {
    if (other.jobId !== inv.jobId || other.id === inv.id || !counts(other)) continue;
    if (other.billedCents) for (const [id, c] of Object.entries(other.billedCents)) add(id, c.now);
    else for (const s of invoiceSections(db, other, byBudget)) for (const r of s.rows) add(r.line.id, Math.round(r.thisAmount * 100));
  }
  return before;
}

export function invoiceTotals(db: Db, inv: Invoice, byBudget = linesByBudget(db)) {
  const sections = invoiceSections(db, inv, byBudget);
  const sum = (f: (s: InvoiceSection) => number) => round2(sections.reduce((t, s) => t + f(s), 0));
  const value = sum((s) => s.value);
  const toDate = sum((s) => s.toDateAmount);
  return { sections, value, previous: sum((s) => s.prevAmount), amount: sum((s) => s.thisAmount), toDate, remaining: round2(value - toDate) };
}

/** Weighted percent complete for a set of rows (by price), e.g. a whole group or budget. */
export function weightedPct(rows: InvoiceRow[], pick: (r: InvoiceRow) => number) {
  const total = rows.reduce((s, r) => s + Math.abs(r.value), 0);
  if (!total) return 0;
  return Math.round((rows.reduce((s, r) => s + Math.abs(r.value) * pick(r), 0) / total) * 10) / 10;
}

/** Payments recorded against an invoice, oldest first. */
export const invoicePayments = (db: Db, invoiceId: string): Payment[] => payableDocPayments(invoicePayable, db, invoiceId);

/** What an invoice bills, what has been paid on it, and what is still owed. */
export const invoiceMoney = (db: Db, inv: Invoice, byBudget = linesByBudget(db)) =>
  payableMoney(invoicePayable, db, inv, invoiceTotals(db, inv, byBudget).amount);

export type InvoiceStage = PayableStage<Invoice>;
export const STAGE_COLOR: Record<InvoiceStage, string> = stageColors(INVOICE_STATUS_COLOR);

/** The status to show: a sent invoice is Overdue past its due date, or Partially paid once money is in. */
export const invoiceStage = (db: Db, inv: Invoice, byBudget?: ReturnType<typeof linesByBudget>, today = todayYmd()): InvoiceStage =>
  payableStage(invoicePayable, db, inv, today, () => invoiceTotals(db, inv, byBudget ?? linesByBudget(db)).amount);

/**
 * The job's billing picture. Contract is every approved budget. Billed counts sent and paid
 * invoices; received is the payments on them; outstanding is billed minus received.
 */
export function jobBilling(db: Db, jobId: string, today = todayYmd()) {
  const byBudget = linesByBudget(db);
  const contract = round2(addBudgets(byBudget, billableBudgets(db, jobId), 'price'));
  const invs = db.invoices.filter((i) => i.jobId === jobId);
  let billed = 0, received = 0, overdue = 0, drafts = 0;
  for (const i of invs) {
    const m = invoiceMoney(db, i, byBudget);
    if (i.status === 'Draft') drafts += m.amount;
    if (i.status !== 'Sent' && i.status !== 'Paid') continue;
    billed += m.amount;
    received += m.paid;
    if (i.status === 'Sent' && i.due && i.due < today) overdue += m.balance;
  }
  const payments = db.payments.filter((p) => p.jobId === jobId && p.invoiceId).sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));
  return {
    contract,
    billed: round2(billed),
    received: round2(received),
    outstanding: round2(billed - received),
    overdue: round2(overdue),
    drafts: round2(drafts),
    left: round2(contract - billed),
    payments,
  };
}

export const nextInvoiceNumber = (db: Db, _jobId?: string) => nextNumber(db, 'INV');

export function logInvoice(d: Db, inv: Invoice, what: string): Activity {
  const p = d.people.find((x) => x.id === inv.partyId);
  const who = p ? `${p.firstName} ${p.lastName}`.trim() : d.accounts.find((a) => a.id === inv.partyId)?.name ?? '';
  const job = d.jobs.find((j) => j.id === inv.jobId);
  const me = meOf(d)?.name ?? 'You';
  return {
    id: uid('a'),
    date: localIso(),
    partyId: inv.partyId,
    jobId: inv.jobId,
    title: who,
    doc: invoiceLabel(inv),
    amount: Math.round(invoiceTotals(d, inv).amount),
    text: `${what} by ${me}${job ? ` on ${job.name}` : ''}`,
    color: what === 'Created' ? STATUS_TONE.draft : INVOICE_STATUS_COLOR[inv.status],
    invoiceId: inv.id,
  };
}

/** How invoices take payments (src/core/payable.ts): money received while an invoice is Sent. */
export const invoicePayable: Payable<Invoice> = {
  collection: 'invoices',
  link: 'invoiceId',
  open: 'Sent',
  paid: 'Paid',
  colors: INVOICE_STATUS_COLOR,
  outgoing: false,
  noun: 'invoice',
  label: invoiceLabel,
  href: (i) => `/invoices/${i.id}`,
  amount: (db, i) => invoiceTotals(db, i).amount,
  log: logInvoice,
  recorded: 'Payment received',
};

/** Why a job can't be invoiced yet ('' when it can): an invoice bills approved budgets. */
export const whyNotCreateInvoice = (d: Db, jobId: string) =>
  billableBudgets(d, jobId).length ? '' : 'The job has no approved proposal or change order to bill against yet.';

/** A new draft invoice against every approved budget on the job, billing nothing yet. */
export function createInvoice(d: Db, jobId: string, partyId: string, id = uid('inv')): Db {
  if (whyNotCreateInvoice(d, jobId)) return d;
  const t = localIso();
  const inv: Invoice = {
    id, jobId, number: nextInvoiceNumber(d, jobId), title: '', status: 'Draft', partyId,
    date: t.slice(0, 10), due: addDays(t.slice(0, 10), 14), notes: '',
    budgetIds: billableBudgets(d, jobId).map((b) => b.id), progress: {}, detail: 'lines', created: t, updated: t,
  };
  const next = { ...d, invoices: [...d.invoices, inv] };
  return { ...next, activity: [...next.activity, logInvoice(next, inv, 'Created')] };
}

/** Why an invoice can't be edited ('' when it can): only drafts change. */
export function whyNotEditInvoice(d: Db, id: string): string {
  const inv = d.invoices.find((x) => x.id === id);
  if (!inv) return 'That invoice no longer exists.';
  return isInvoiceEditable(inv) ? '' : `${invoiceLabel(inv)} is ${inv.status} and locked; only drafts can change.`;
}

/** Edits a draft invoice; refuses anything sent, paid or void. Percentages are kept within 0–100. */
export function editInvoice(d: Db, id: string, fn: (inv: Invoice) => Partial<Invoice>): Db {
  if (whyNotEditInvoice(d, id)) return d;
  const inv = d.invoices.find((x) => x.id === id)!;
  const p = fn(inv);
  if (p.progress) p.progress = Object.fromEntries(Object.entries(p.progress).map(([k, v]) => [k, clampPct(v)]));
  return { ...d, invoices: d.invoices.map((x) => (x.id === id ? { ...x, ...p, updated: localIso() } : x)) };
}

/**
 * Why an invoice can't move to `status` ('' when it can): only along INVOICE_NEXT, never voided
 * while it has payments, and never sent billing nothing.
 */
export function whyNotInvoiceStatus(d: Db, id: string, status: InvoiceStatus): string {
  const inv = d.invoices.find((x) => x.id === id);
  if (!inv) return 'That invoice no longer exists.';
  const label = invoiceLabel(inv);
  if (!INVOICE_NEXT[inv.status].includes(status)) return `${label} is ${inv.status}; it can move to ${INVOICE_NEXT[inv.status].join(', ') || 'nothing else'}.`;
  if (status === 'Void' && d.payments.some((p) => p.invoiceId === id)) return `${label} has payments recorded; remove them before voiding it.`;
  if (status === 'Sent' && Math.abs(invoiceTotals(d, inv).amount) < 0.005) return `${label} bills nothing yet.`;
  return '';
}

export function setInvoiceStatus(d: Db, id: string, status: InvoiceStatus): Db {
  if (whyNotInvoiceStatus(d, id, status)) return d;
  const src = d.invoices.find((x) => x.id === id)!;
  const t = localIso();
  const inv: Invoice = { ...src, status, updated: t, statusDates: { ...src.statusDates, [status]: t } };
  // Sending freezes what had been billed before, so this invoice's amounts never change afterwards,
  // and for the lines of EXACT budgets what it bills, in cents (billedCents: present, even empty,
  // whenever it bills an EXACT budget, which marks it as sent under the exact rule).
  if (status === 'Sent') {
    inv.billedFrom = Object.fromEntries(previousProgress(d, src));
    const exact = invoiceSections(d, src).filter((s) => moneyRule(s.budget).exact);
    if (exact.length) {
      inv.billedCents = Object.fromEntries(exact.flatMap((s) => s.rows).flatMap((r) => {
        const c = { before: Math.round(r.prevAmount * 100), now: Math.round(r.thisAmount * 100) };
        return c.before || c.now ? [[r.line.id, c]] : [];
      }));
    }
  }
  const next = { ...d, invoices: d.invoices.map((x) => (x.id === id ? inv : x)) };
  return { ...next, activity: [...next.activity, logInvoice(next, inv, `Marked as ${status.toLowerCase()}`)] };
}

export function deleteInvoice(d: Db, id: string): Db {
  const inv = d.invoices.find((x) => x.id === id);
  if (!inv || !isInvoiceEditable(inv)) return d;
  return { ...d, invoices: d.invoices.filter((x) => x.id !== id) };
}

/** Why a payment can't be recorded on this invoice ('' when it can). */
export const whyNotPayInvoice = (d: Db, invoiceId: string, amount: number) => whyNotPay(invoicePayable, d, invoiceId, amount);

/** Records money received against a sent invoice; the invoice turns Paid when it's covered. */
export const recordPayment = (d: Db, p: Omit<Payment, 'id' | 'jobId' | 'created' | 'billId'> & { invoiceId: string; id?: string }): Db =>
  recordPayablePayment(invoicePayable, d, p);

/** Removes a payment (e.g. a bounced check); a paid invoice goes back to Sent. */
export const deletePayment = (d: Db, paymentId: string): Db => deletePayablePayment(invoicePayable, d, paymentId);

/** waiting/v1: sent invoices and what's still owed on each. */
export function unpaidInvoices(db: Db): WaitingItem[] {
  const byBudget = linesByBudget(db);
  return db.invoices
    .filter((i) => i.status === 'Sent')
    .map((i) => ({ id: i.id, partyId: i.partyId, label: invoiceLabel(i), ...(i.title.trim() ? { title: i.title.trim() } : {}), amount: invoiceMoney(db, i, byBudget).balance, href: `/invoices/${i.id}` }));
}
