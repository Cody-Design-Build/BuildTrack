// The customer's progress invoice as a document: one section per budget billed (the original
// proposal, each change order), showing what was billed before, percent complete and what is
// due now.
import { money } from '../../model';
import type { Db } from '../../data';
import type { Invoice } from '../money-in/types';
import { budgetLabel } from '../money-in/budgets';
import { invoiceLabel, invoiceMoney, invoicePayments, invoiceTotals, weightedPct, type InvoiceRow } from '../money-in/invoices';
import { companyOf, longDate, partyOf, type DocRow, type DocumentModel } from './model';

/** A row's figures: contract, previously billed, percent complete, this invoice. */
const figures = (rows: InvoiceRow[]) => [
  rows.reduce((s, r) => s + r.value, 0),
  rows.reduce((s, r) => s + r.prevAmount, 0),
  weightedPct(rows, (r) => r.toDatePct),
  rows.reduce((s, r) => s + r.thisAmount, 0),
];

export function invoiceDocument(db: Db, invoice: Invoice): DocumentModel {
  const job = db.jobs.find((j) => j.id === invoice.jobId);
  const party = partyOf(db, invoice.partyId);
  const t = invoiceTotals(db, invoice);
  const m = invoiceMoney(db, invoice);

  const section = (s: (typeof t.sections)[number]): DocRow[] => {
    const groups = [...new Set(s.rows.map((r) => r.line.group))];
    const inGroup = (g: string) => s.rows.filter((r) => r.line.group === g);
    return [
      { kind: 'heading', text: budgetLabel(s.budget), title: s.budget.title || undefined },
      ...(invoice.detail === 'groups'
        ? groups.map((g): DocRow => ({ kind: 'line', cells: [g, ...figures(inGroup(g))] }))
        : groups.flatMap((g): DocRow[] => [
            ...(groups.length > 1 ? [{ kind: 'subheading' as const, text: g }] : []),
            ...inGroup(g).map((r): DocRow => ({ kind: 'line', cells: [r.line.name, ...figures([r])] })),
          ])),
      ...(t.sections.length > 1
        ? [{ kind: 'subtotal' as const, of: budgetLabel(s.budget), cells: [s.value, s.prevAmount, weightedPct(s.rows, (r) => r.toDatePct), s.thisAmount] }]
        : []),
    ];
  };

  return {
    kind: 'invoice',
    name: invoiceLabel(invoice),
    type: 'Invoice',
    stamp: invoice.status === 'Sent' ? undefined : invoice.status,
    company: companyOf(db),
    meta: [
      { label: 'Number', text: invoice.number },
      { label: 'Date', date: invoice.date },
      { label: 'Due', date: invoice.due },
    ],
    parties: [
      { label: 'Bill to', name: party?.name || '—', address: party?.address },
      { label: 'Project', name: job?.name ?? '', address: job?.address },
    ],
    title: invoice.title,
    notes: invoice.notes,
    body: t.sections.length
      ? {
          kind: 'table',
          columns: [
            { label: 'Description', type: 'text' },
            { label: 'Contract', type: 'money' },
            { label: 'Previously billed', type: 'money' },
            { label: 'Complete', type: 'percent' },
            { label: 'This invoice', type: 'money' },
          ],
          sections: t.sections.map(section),
        }
      : { kind: 'empty', text: 'Nothing to bill yet. Add an approved proposal or change order to this invoice.' },
    totals: [
      { label: 'Contract total', amount: t.value },
      { label: 'Previously billed', amount: t.previous },
      { label: 'Billed to date', amount: t.toDate },
      { label: 'Balance to finish', amount: t.remaining },
      { label: 'This invoice', amount: t.amount },
      ...invoicePayments(db, invoice.id).map((p) => ({ label: 'Payment received', amount: p.amount, payment: { date: p.date, method: p.method, reference: p.reference } })),
      { label: m.balance < 0 ? 'Credit' : 'Balance due', amount: Math.abs(m.paid > 0 || invoice.status === 'Paid' ? m.balance : t.amount), grand: true },
    ],
    closing:
      invoice.status === 'Paid'
        ? `Paid${invoice.statusDates?.Paid ? ` on ${longDate(invoice.statusDates.Paid)}` : ''}. Thank you.`
        : `Please pay ${money(m.paid > 0 ? m.balance : t.amount, true)} by ${longDate(invoice.due)}. Make checks payable to ${db.companyName.replace(/\.$/, '')}.`,
  };
}
