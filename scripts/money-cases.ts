// Jobs that pin the legacy money rule to what main printed (scripts/money-pin.mjs captures them
// through a base version's own rules, scripts/money-data.test.ts reads them with this checkout).
// The cases are the ones that used to disagree: fractional cents, half cents, several proposals,
// change orders, credits, voids, short and over payments, overdue invoices, drafts.
//
// Imports only what every version since main at c099254 has, through relative paths, so the pin can
// copy this file into a base version's tree, as scripts/money-check.mjs does with printed-figures.ts.
import { createHash } from 'node:crypto';
import type { Db } from '../src/data';
import { approveBudget, createBudget, editBudget, setBudgetStatus } from '../src/core/money-in/budgets';
import { billableBudgets, createInvoice, deleteInvoice, editInvoice, invoiceMoney, recordPayment, setInvoiceStatus } from '../src/core/money-in/invoices';
import type { BudgetKind, BudgetLine } from '../src/core/money-in/types';
import { everyDocument, everyToolResult } from './printed-figures';

/** The day every figure is read on (overdue depends on it). */
export const TODAY = '2026-11-28';

type Line = Partial<BudgetLine>;
type Step =
  | { pct: number | ((l: BudgetLine) => number); due?: string; pay?: 'all' | 'short' | 'over' | number; draft?: true }
  | { void: number }; // the nth invoice sent so far (0 is the first)
interface Spec {
  name: string;
  budgets: { kind: BudgetKind; lines: Line[]; status?: 'Draft' | 'Sent' | 'Approved' }[];
  steps: Step[];
}

const L = (unitCost: number, markup = 0, more: Line = {}): Line => ({ unitCost, markup, ...more });
const many = (n: number, line: (i: number) => Line) => Array.from({ length: n }, (_, i) => line(i));

export const SPECS: Spec[] = [
  { name: 'a $2,915.25 line billed to 10% and paid in full', budgets: [{ kind: 'Proposal', lines: [L(2915.25)] }], steps: [{ pct: 10, pay: 'all' }] },
  { name: 'the same line to 10% unpaid, then to 100% and paid in full', budgets: [{ kind: 'Proposal', lines: [L(2915.25)] }], steps: [{ pct: 10 }, { pct: 100, pay: 'all' }] },
  { name: 'the second invoice past due and paid a cent short', budgets: [{ kind: 'Proposal', lines: [L(2915.25)] }], steps: [{ pct: 10 }, { pct: 100, due: '2026-11-01', pay: 'short' }] },
  { name: 'past due with $100 paid', budgets: [{ kind: 'Proposal', lines: [L(2915.25)] }], steps: [{ pct: 10, due: '2026-11-01', pay: 100 }] },
  { name: 'ten $1.01 lines at 25% billed to 100% and paid', budgets: [{ kind: 'Proposal', lines: many(10, () => L(1.01, 25)) }], steps: [{ pct: 100, pay: 'all' }] },
  { name: '$17.15 at 10% billed to 100% and paid', budgets: [{ kind: 'Proposal', lines: [L(17.15, 10)] }], steps: [{ pct: 100, pay: 'all' }] },
  { name: 'a $0.03 line to 50% then 100%, the first voided', budgets: [{ kind: 'Proposal', lines: [L(0.03)] }], steps: [{ pct: 50 }, { pct: 100 }, { void: 0 }] },
  { name: 'a $100.01 line to 50% then 100%, the first voided', budgets: [{ kind: 'Proposal', lines: [L(100.01)] }], steps: [{ pct: 50 }, { pct: 100 }, { void: 0 }] },
  { name: 'forty $10.01 lines at 33.3% in four groups, billed in thirds', budgets: [{ kind: 'Proposal', lines: many(40, (i) => L(10.01, 33.3, { group: `G${i % 4}` })) }], steps: [{ pct: 33.3, pay: 'all' }, { pct: 66.7, pay: 'over' }, { pct: 100 }] },
  { name: 'two proposals of $10.004', budgets: [{ kind: 'Proposal', lines: [L(10.004)] }, { kind: 'Proposal', lines: [L(10.004)] }], steps: [{ pct: 100, pay: 'all' }] },
  { name: 'a change order of $0.012 after two', budgets: [{ kind: 'Proposal', lines: [L(0.012)] }, { kind: 'Change Order', lines: [L(0.012)] }, { kind: 'Change Order', lines: [L(0.012)] }], steps: [{ pct: 100 }] },
  { name: 'lines of $0.30, -$0.10 and -$0.20', budgets: [{ kind: 'Proposal', lines: [L(0.3), L(-0.1), L(-0.2)] }], steps: [{ pct: 50 }] },
  {
    name: 'a proposal, a credit change order, a draft and a sent change order, billed in steps with a void and a draft invoice',
    budgets: [
      { kind: 'Proposal', lines: [L(1234.567, 12.5, { quantity: 3.333, group: 'Framing' }), L(0.35, 90, { group: 'Framing' }), L(19.99, 7.25, { quantity: 12.75, group: 'Tile', allowance: true })] },
      { kind: 'Change Order', lines: [L(-415.115, 18.75), L(-0.005, 0)] },
      { kind: 'Change Order', lines: [L(88.88, 22.2, { quantity: 0.25 })], status: 'Draft' },
      { kind: 'Proposal', lines: [L(5000.005, 10)], status: 'Sent' },
    ],
    steps: [{ pct: (l) => (l.unitCost > 0 ? 37.5 : 50), pay: 'short' }, { pct: 62.5, due: '2026-10-01' }, { void: 1 }, { pct: 90, pay: 'over' }, { pct: 100, draft: true }],
  },
  {
    name: 'fractional quantities and markups, billed to 100% in uneven steps',
    budgets: [{ kind: 'Proposal', lines: [L(2.37, 33.3, { quantity: 0.333 }), L(12.345, 17.5, { quantity: 1.125 }), L(0.1, 15), L(10.235, 0, { quantity: 7 }), L(1.005, 0), L(-2.675, 0)] }, { kind: 'Change Order', lines: [L(3.333, 12.345)] }],
    steps: [{ pct: 12.5, pay: 'all' }, { pct: 47.1, pay: 'all' }, { pct: 99.9, pay: 'short' }, { pct: 100, pay: 'all' }],
  },
];

/** Builds each case as its own job through this version's rules and returns the records it saved. */
export function buildCases(empty: Db): { name: string; records: Pick<Db, 'jobs' | 'budgets' | 'budgetLines' | 'invoices' | 'payments'> }[] {
  return SPECS.map((spec, n) => {
    const jobId = `j${900 + n}`;
    let d: Db = { ...empty, jobs: [{ id: jobId, name: `Case ${n + 1}`, address: 'x', status: 'Active', total: 0, projectedCost: 0, start: '2026-11-01', end: '2026-11-01', progress: 0, number: String(900 + n) } as Db['jobs'][number]] };
    spec.budgets.forEach((b, k) => {
      const id = `${jobId}-b${k}`;
      d = createBudget(d, jobId, b.kind, '', id);
      d = editBudget(d, id, () => ({
        budget: { created: `2026-11-01T00:00:${String(k).padStart(2, '0')}` },
        lines: b.lines.map((l, i) => ({ id: `${id}-l${i}`, budgetId: id, group: 'Work', costCodeId: d.costCodes[0].id, name: `Line ${i}`, description: '', costType: 'Labor', quantity: 1, unit: 'ea', unitCost: 0, markup: 0, vendorId: '', ...l }) as BudgetLine),
      }));
      if (b.status !== 'Draft') d = setBudgetStatus(d, id, 'Sent');
      if (!b.status || b.status === 'Approved') d = approveBudget(d, id, { signedBy: 'P', date: '2026-11-02' });
    });
    const sent: string[] = [];
    spec.steps.forEach((step, k) => {
      if ('void' in step) {
        d = setInvoiceStatus(d, sent[step.void], 'Void');
        return;
      }
      const id = `i${900 + n}-${k + 1}`;
      d = createInvoice(d, jobId, '', id);
      d = editInvoice(d, id, (inv) => ({
        date: '2026-11-10', due: step.due ?? '2026-12-30',
        progress: Object.fromEntries(d.budgetLines.filter((l) => inv.budgetIds.includes(l.budgetId)).map((l) => [l.id, typeof step.pct === 'number' ? step.pct : step.pct(l)])),
      }));
      if (step.draft) return;
      const w = setInvoiceStatus(d, id, 'Sent');
      if (w.invoices.find((i) => i.id === id)?.status !== 'Sent') {
        d = deleteInvoice(d, id);
        return;
      }
      d = w;
      sent.push(id);
      const owed = invoiceMoney(d, d.invoices.find((i) => i.id === id)!).balance;
      const amount = step.pay === 'all' ? owed : step.pay === 'short' ? owed - 0.01 : step.pay === 'over' ? owed + 12.34 : step.pay;
      if (amount && amount > 0) d = recordPayment(d, { invoiceId: id, date: '2026-11-20', amount, method: 'Check', reference: '', notes: '' });
    });
    return { name: spec.name, records: { jobs: d.jobs, budgets: d.budgets, budgetLines: d.budgetLines, invoices: d.invoices, payments: d.payments } };
  });
}

/**
 * More work on every job that has something to bill: the first unpaid sent invoice voided, then a
 * new invoice taking every line to 100%, sent, and paid what it shows as owed.
 */
export function continueJobs(db: Db): Db {
  let d = db;
  for (const job of db.jobs) {
    if (!billableBudgets(d, job.id).length) continue;
    const unpaid = d.invoices.find((i) => i.jobId === job.id && i.status === 'Sent' && !d.payments.some((p) => p.invoiceId === i.id));
    if (unpaid) d = setInvoiceStatus(d, unpaid.id, 'Void');
    const id = `next-${job.id}`;
    d = createInvoice(d, job.id, '', id);
    d = editInvoice(d, id, (inv) => ({ date: '2026-11-25', due: '2026-12-09', progress: Object.fromEntries(d.budgetLines.filter((l) => inv.budgetIds.includes(l.budgetId)).map((l) => [l.id, 100])) }));
    const w = setInvoiceStatus(d, id, 'Sent');
    if (w.invoices.find((i) => i.id === id)?.status !== 'Sent') {
      d = deleteInvoice(d, id);
      continue;
    }
    d = w;
    const owed = invoiceMoney(d, d.invoices.find((i) => i.id === id)!).balance;
    if (owed > 0) d = recordPayment(d, { invoiceId: id, date: '2026-11-27', amount: owed, method: 'Check', reference: '', notes: '' });
  }
  return d;
}

/** A fingerprint of every figure shown for `db` (scripts/printed-figures.ts), by where it's shown, with the clock pinned to TODAY. */
export async function fingerprints(db: Db): Promise<Record<string, string>> {
  const RealDate = globalThis.Date;
  const fixed = new RealDate(`${TODAY}T12:00:00Z`).getTime();
  class PinnedDate extends RealDate {
    constructor(...args: unknown[]) {
      super(...(args.length ? (args as [string | number]) : [fixed]));
    }
    static override now() {
      return fixed;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
  try {
    const all = [...(await everyDocument(db, TODAY)), ...(await everyToolResult(db))];
    return Object.fromEntries(all.map((f) => [f.key, createHash('sha256').update(JSON.stringify(f.figures)).digest('hex').slice(0, 16)]));
  } finally {
    globalThis.Date = RealDate;
  }
}
