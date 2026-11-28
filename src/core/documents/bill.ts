// A vendor bill as a document: who we owe, for what (by cost code), the payments we've made and
// what's left. Useful as a remittance copy to send with a check, or for the files.
import { money } from '../../model';
import type { Db } from '../../data';
import type { Bill } from '../money-out/types';
import { billLabel, billMoney, billPayments } from '../money-out/bills';
import { companyOf, longDate, type DocumentModel } from './model';

export function billDocument(db: Db, bill: Bill): DocumentModel {
  const job = db.jobs.find((j) => j.id === bill.jobId);
  const vendor = db.accounts.find((a) => a.id === bill.vendorId);
  const m = billMoney(db, bill);
  const pays = billPayments(db, bill.id);
  const code = (id: string) => {
    const c = db.costCodes.find((x) => x.id === id);
    return c ? `${c.number} ${c.name}` : '';
  };
  const owed = pays.length ? m.balance : m.amount;

  return {
    kind: 'bill',
    name: billLabel(bill),
    type: 'Bill',
    stamp: bill.status === 'Open' ? undefined : bill.status,
    company: companyOf(db),
    meta: [
      { label: 'Number', text: bill.number },
      ...(bill.vendorRef ? [{ label: 'Vendor invoice', text: bill.vendorRef }] : []),
      { label: 'Date', date: bill.date },
      { label: 'Due', date: bill.due },
    ],
    parties: [
      { label: 'Pay to', name: vendor?.name || '—', address: vendor?.address, note: vendor?.trade },
      { label: 'Project', name: job?.name ?? '', address: job?.address },
    ],
    title: bill.title,
    notes: bill.notes,
    body: {
      kind: 'table',
      columns: [
        { label: 'Description', type: 'text' },
        { label: 'Cost code', type: 'note' },
        { label: 'Amount', type: 'money' },
      ],
      sections: [bill.lines.map((l) => ({ kind: 'line', cells: [l.description || null, code(l.costCodeId), l.amount] }))],
    },
    totals: [
      { label: 'Bill total', amount: m.amount },
      ...pays.map((p) => ({ label: 'Paid', amount: p.amount, payment: { date: p.date, method: p.method, reference: p.reference } })),
      { label: m.balance < 0 ? 'Overpaid' : 'Balance owed', amount: Math.abs(pays.length || bill.status === 'Paid' ? m.balance : m.amount), grand: true },
    ],
    closing:
      bill.status === 'Paid'
        ? `Paid in full${bill.statusDates?.Paid ? ` on ${longDate(bill.statusDates.Paid)}` : ''}.`
        : bill.status === 'Void'
          ? 'This bill was voided.'
          : `${money(owed, true)} due ${longDate(bill.due)}.`,
  };
}
