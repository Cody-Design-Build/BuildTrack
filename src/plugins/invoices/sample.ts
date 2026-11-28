// Sample billing history: deposits, monthly progress bills, partial and overdue payments.
// Jobs whose sample budgets aren't there (or aren't approved) are skipped.
import { addDays, linePrice, round2 } from '../../model';
import type { Db } from '../../data';
import type { BudgetLine } from '../../core/money-in/types';
import { samplePayments, type SamplePay } from '../samples';
import type { Invoice } from './types';

type SampleStep = {
  n: number;
  date: string;
  title?: string;
  notes?: string;
  budgets: string[];
  pct: (l: BudgetLine) => number; // percent complete to date
  status: 'Draft' | 'Sent';
  pays?: SamplePay[];
};

export function sampleInvoices(db: Pick<Db, 'budgets' | 'budgetLines'>): Pick<Db, 'invoices' | 'payments'> {
  const approved = (id: string) => db.budgets.some((b) => b.id === id && b.status === 'Approved');
  const invoices: Invoice[] = [];
  const payments: Db['payments'] = [];

  const job = (jobId: string, partyId: string, steps: SampleStep[]) => {
    if (!steps.every((st) => st.budgets.every(approved))) return;
    let billed: Record<string, number> = {}; // percent billed so far, by line
    for (const st of steps) {
      const lines = db.budgetLines.filter((l) => st.budgets.includes(l.budgetId));
      const progress = Object.fromEntries(lines.map((l) => [l.id, st.pct(l)]));
      const amount = round2(lines.reduce((s, l) => s + (linePrice(l) * ((progress[l.id] ?? 0) - (billed[l.id] ?? 0))) / 100, 0));
      const id = `inv-${jobId}-${st.n}`;
      const paid = samplePayments(`pay-${jobId}-${st.n}`, jobId, { invoiceId: id }, amount, st.pays);
      payments.push(...paid.payments);
      const sent = st.status === 'Sent';
      const isPaid = sent && paid.paid >= amount - 0.005;
      const lastPay = paid.lastPaid;
      invoices.push({
        id, jobId, number: `${jobId.replace(/\D/g, '')}-${st.n}`, title: st.title ?? '', notes: st.notes ?? '',
        status: isPaid ? 'Paid' : st.status, partyId, date: st.date, due: addDays(st.date, 14),
        budgetIds: st.budgets, progress, billedFrom: sent ? { ...billed } : undefined, detail: st.n === 1 ? 'groups' : 'lines',
        created: `${st.date}T09:00:00`, updated: `${lastPay ?? st.date}T12:00:00`,
        statusDates: sent ? { Sent: `${st.date}T10:00:00`, ...(isPaid && lastPay ? { Paid: `${lastPay}T12:00:00` } : {}) } : undefined,
      });
      if (sent) billed = { ...billed, ...progress };
    }
  };
  const flat = (n: number) => () => n;
  const deposit = '10% deposit on the construction contract.';

  // 2243 Lincoln: deposit paid; November bill partly paid; December draft in progress
  const lincolnNov = (l: BudgetLine) => (l.budgetId !== 'bud-j12' ? 50 : ({ Demolition: 100, Framing: 60, 'Project Management': 25, Credits: 100 } as Record<string, number>)[l.group] ?? 10);
  const lincolnDec = (l: BudgetLine) => (l.budgetId !== 'bud-j12' ? 100 : ({ Demolition: 100, Framing: 90, Electrical: 30, Plumbing: 30, 'Project Management': 35, Credits: 100 } as Record<string, number>)[l.group] ?? 10);
  job('j12', 'c1', [
    { n: 1, date: '2026-10-12', title: 'Deposit', notes: deposit, budgets: ['bud-j12'], pct: flat(10), status: 'Sent', pays: [['2026-10-20', 'Check', '1042', 'rest']] },
    { n: 2, date: '2026-11-15', title: 'Progress billing — November', budgets: ['bud-j12', 'co-j12-1'], pct: lincolnNov, status: 'Sent', pays: [['2026-11-24', 'ACH', 'HX-55120', 19500]] },
    { n: 3, date: '2026-11-26', title: 'Progress billing — December', budgets: ['bud-j12', 'co-j12-1'], pct: lincolnDec, status: 'Draft' },
  ]);
  // 538 Market: first bill paid, second sent and not yet due
  job('j8', 'c6', [
    { n: 1, date: '2026-11-02', title: 'Progress billing — demo & rough-in', budgets: ['d9'], pct: (l) => (l.group === 'Demolition' ? 100 : 50), status: 'Sent', pays: [['2026-11-09', 'Check', '3310', 'rest']] },
    { n: 2, date: '2026-11-20', title: 'Progress billing — tile', budgets: ['d9'], pct: (l) => (l.group === 'Demolition' ? 100 : 75), status: 'Sent' },
  ]);
  // 2200 Mesa ADU: two paid, the third overdue with a partial payment
  job('j9', 'c3', [
    { n: 1, date: '2026-09-14', title: 'Deposit', notes: deposit, budgets: ['bud-j9'], pct: flat(10), status: 'Sent', pays: [['2026-09-18', 'Check', '2207', 'rest']] },
    { n: 2, date: '2026-10-15', title: 'Progress billing — October', budgets: ['bud-j9'], pct: flat(30), status: 'Sent', pays: [['2026-10-28', 'ACH', 'NG-88231', 'rest']] },
    { n: 3, date: '2026-11-01', title: 'Progress billing — November', budgets: ['bud-j9'], pct: flat(45), status: 'Sent', pays: [['2026-11-20', 'Check', '2231', 6500]] },
  ]);
  // 1448 Elm: a long-running job billed monthly, latest bill just sent
  job('j11', 'c5', [
    { n: 1, date: '2026-06-01', title: 'Deposit', notes: deposit, budgets: ['bud-j11'], pct: flat(10), status: 'Sent', pays: [['2026-06-05', 'Wire', 'FW-40021', 'rest']] },
    { n: 2, date: '2026-07-31', title: 'Progress billing — July', budgets: ['bud-j11'], pct: flat(30), status: 'Sent', pays: [['2026-08-12', 'ACH', 'EL-10834', 'rest']] },
    { n: 3, date: '2026-09-30', title: 'Progress billing — September', budgets: ['bud-j11'], pct: flat(50), status: 'Sent', pays: [['2026-10-10', 'ACH', 'EL-11290', 65000], ['2026-10-24', 'ACH', 'EL-11402', 'rest']] },
    { n: 4, date: '2026-10-31', title: 'Progress billing — October', budgets: ['bud-j11'], pct: flat(65), status: 'Sent', pays: [['2026-11-12', 'ACH', 'EL-11877', 'rest']] },
    { n: 5, date: '2026-11-25', title: 'Progress billing — November', budgets: ['bud-j11'], pct: flat(70), status: 'Sent' },
  ]);
  // 87th St. ADU: deposit sent and overdue
  job('j7', 'c4', [{ n: 1, date: '2026-11-03', title: 'Deposit', notes: deposit, budgets: ['bud-j7'], pct: flat(10), status: 'Sent' }]);
  // Oak Avenue Bathrooms: deposit paid by card
  job('j6', 'c2', [{ n: 1, date: '2026-11-20', title: 'Deposit', notes: deposit, budgets: ['bud-j6'], pct: flat(10), status: 'Sent', pays: [['2026-11-24', 'Credit card', 'Visa ••4417', 'rest']] }]);

  return { invoices, payments };
}
