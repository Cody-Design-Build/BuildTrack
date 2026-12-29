// Sample money out.
//
// Vendor bills: paid, partly paid, overdue, open and one draft still being checked. The
// first two on 2243 Lincoln are for the sample bids awarded there. Bills for jobs or vendors that
// aren't there are skipped.
import { addDays, round2 } from '../../model';
import type { Db } from '../../data';
import { samplePayments, type SamplePay } from '../samples';
import type { Bill, BillLine, Expense } from './types';

type SampleBill = {
  n: number;
  jobId: string;
  vendorId: string;
  ref: string;
  title: string;
  date: string;
  terms: number; // days until due
  lines: [costCodeId: string, description: string, amount: number][];
  status: 'Draft' | 'Open';
  pays?: SamplePay[];
  notes?: string;
  bidId?: string; // the awarded bid it's for
};

const SAMPLES: SampleBill[] = [
  { n: 1, jobId: 'j12', vendorId: 'v4', ref: 'SE-2291', title: 'Rough electrical — progress 1', date: '2026-11-10', terms: 30, status: 'Open',
    lines: [['cc-electrical', 'Rough-in: kitchen, primary suite and hall circuits', 9900], ['cc-electrical', 'Temporary power and panel prep', 1050]],
    pays: [['2026-11-20', 'Check', '5012', 5200]], bidId: 'bp-j12-1-b1' },
  { n: 2, jobId: 'j12', vendorId: 'v5', ref: 'VP-10477', title: 'Rough plumbing', date: '2026-11-18', terms: 30, status: 'Open',
    lines: [['cc-plumbing', 'Rough plumbing: kitchen and two baths', 11250], ['cc-plumbing', 'Gas line relocation', 1550]], bidId: 'bp-j12-2-b1' },
  { n: 3, jobId: 'j12', vendorId: 'v3', ref: 'BD-3318', title: 'Drywall — hang and tape', date: '2026-11-25', terms: 30, status: 'Draft',
    lines: [['cc-drywall', 'Hang, tape and finish, level 4', 14550]], notes: 'Check square footage against the plans before approving.' },
  { n: 1, jobId: 'j8', vendorId: 'v1', ref: 'ST-5520', title: 'Bathroom tile installation', date: '2026-11-05', terms: 15, status: 'Open',
    lines: [['cc-tile', 'Shower walls and niche', 5700], ['cc-tile', 'Floor tile with heated mat', 2350]],
    pays: [['2026-11-19', 'Check', '5007', 'rest']] },
  { n: 2, jobId: 'j8', vendorId: 'v5', ref: 'VP-10391', title: 'Fixture set and trim-out', date: '2026-10-28', terms: 15, status: 'Open',
    lines: [['cc-plumbing', 'Set toilet, vanity and shower valve trim', 4100]] },
  { n: 1, jobId: 'j9', vendorId: 'v3', ref: 'BD-3204', title: 'ADU drywall', date: '2026-10-20', terms: 30, status: 'Open',
    lines: [['cc-drywall', 'Hang, tape and finish', 14150], ['cc-drywall', 'Moisture-resistant board, bath', 2200]],
    pays: [['2026-10-30', 'ACH', 'ACH-7781', 7800], ['2026-11-15', 'ACH', 'ACH-7902', 'rest']] },
  { n: 2, jobId: 'j9', vendorId: 'v4', ref: 'SE-2240', title: 'Electrical rough and panel', date: '2026-11-02', terms: 30, status: 'Open',
    lines: [['cc-electrical', 'Rough wiring', 8050], ['cc-electrical', '100A subpanel', 2200]] },
  { n: 1, jobId: 'j11', vendorId: 'v1', ref: 'ST-5388', title: 'Kitchen and bath tile', date: '2026-09-28', terms: 15, status: 'Open',
    lines: [['cc-tile', 'Kitchen backsplash', 6900], ['cc-tile', 'Primary bath floor and shower', 16900]],
    pays: [['2026-10-15', 'Check', '4988', 'rest']] },
  { n: 2, jobId: 'j11', vendorId: 'v2', ref: 'FC-0912', title: 'Interior paint — 50% progress', date: '2026-11-01', terms: 30, status: 'Open',
    lines: [['cc-painting', 'Interior walls and ceilings, first half', 18850]],
    pays: [['2026-11-16', 'Check', '5004', 9425]] },
];

export function sampleBills(db: Pick<Db, 'jobs' | 'accounts'>): Pick<Db, 'bills' | 'payments'> {
  const bills: Bill[] = [];
  const payments: Db['payments'] = [];
  for (const b of SAMPLES) {
    if (!db.jobs.some((j) => j.id === b.jobId) || !db.accounts.some((a) => a.id === b.vendorId)) continue;
    const id = `bill-${b.jobId}-${b.n}`;
    const lines: BillLine[] = b.lines.map(([costCodeId, description, amount], i) => ({ id: `${id}-l${i + 1}`, description, costCodeId, amount }));
    const amount = round2(lines.reduce((s, l) => s + l.amount, 0));
    const paid = samplePayments(`pay-${id}`, b.jobId, { billId: id }, amount, b.pays);
    payments.push(...paid.payments);
    const isPaid = b.status === 'Open' && paid.paid >= amount - 0.005;
    const lastPay = paid.lastPaid;
    bills.push({
      id, jobId: b.jobId, vendorId: b.vendorId, number: `${b.jobId.replace(/\D/g, '')}-${b.n}`, vendorRef: b.ref, title: b.title,
      status: isPaid ? 'Paid' : b.status, date: b.date, due: addDays(b.date, b.terms), lines, notes: b.notes ?? '', attachments: [],
      created: `${b.date}T15:00:00`, updated: `${lastPay ?? b.date}T15:00:00`,
      statusDates: b.status === 'Open' ? { Open: `${b.date}T16:00:00`, ...(isPaid && lastPay ? { Paid: `${lastPay}T12:00:00` } : {}) } : undefined,
      ...(b.bidId ? { bidId: b.bidId } : {}),
    });
  }
  return { bills, payments };
}

// Sample expenses: money already spent against sample budget lines (budget line id, amount).
// Lines that aren't there are skipped.
const SPENT: [lineId: string, amount: number][] = [
  ['j6-1', 3400],
  ['j6-7', 780],
  ['j7-1', 4950],
  ['j7-10', 2350],
  ['b30', 3750],
  ['b9', 1350],
  ['b10', 6000],
  ['b12', 2750],
  ['j9-1', 27300],
  ['j9-2', 12750],
  ['j9-3', 14800],
  ['j9-4', 6200],
  ['j9-5', 2850],
  ['j9-6', 3000],
  ['j9-8', 5200],
  ['j11-1', 18600],
  ['j11-2', 6750],
  ['j11-3', 80600],
  ['j11-4', 52000],
  ['j11-5', 49400],
  ['j11-6', 41600],
  ['j11-7', 46800],
  ['j11-8', 39000],
  ['j11-9', 44200],
  ['j11-10', 23400],
  ['j11-11', 15600],
  ['j11-13', 27300],
  ['b1', 4050],
  ['b2', 2550],
  ['b3', 6350],
  ['b4', 11850],
  ['b19', 127400],
  ['b20', 15600],
  ['b23', 35100],
  ['b28', 18200]
];

export function sampleExpenses(db: Pick<Db, 'budgets' | 'budgetLines'>): Pick<Db, 'expenses'> {
  const expenses: Expense[] = [];
  for (const [lineId, amount] of SPENT) {
    const line = db.budgetLines.find((l) => l.id === lineId);
    const jobId = db.budgets.find((b) => b.id === line?.budgetId)?.jobId;
    if (!line || !jobId) continue;
    expenses.push({ id: `e-${lineId}`, jobId, costCodeId: line.costCodeId, date: '2026-11-20', amount, vendorId: line.vendorId, description: `${line.name} (spent to date)`, budgetLineId: lineId });
  }
  return { expenses };
}
