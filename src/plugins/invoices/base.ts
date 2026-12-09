import { definePluginBase } from '../sdk';
import { todayYmd } from '../../model';
import { linesByBudget } from '../../core/money-in/budgets';
import { invoiceLabel, invoicePayable, invoiceStage, invoiceTotals, setInvoiceStatus, STAGE_COLOR, unpaidInvoices, whyNotInvoiceStatus } from '../../core/money-in/invoices';
import { jobRef, partyRef } from '../../core/notes/notes';
import { invoiceDocument } from '../../core/documents/invoice';
import { billingSummary } from '../../core/money-in/sources';
import type { Invoice } from '../../core/money-in/types';

export default definePluginBase({
  id: 'buildtrack.invoices',
  name: 'Invoices',
  description: 'Progress billing to customers against approved budgets, with payments received.',
  requires: ['buildtrack.budgets'],
  collections: ['invoices'],
  notable: [{ collection: 'invoices', links: (i: Invoice, db) => [...jobRef(i.jobId), ...partyRef(db, i.partyId)], label: (i: Invoice) => invoiceLabel(i), href: (i) => `/invoices/${i.id}` }],
  payable: invoicePayable,
  waiting: { unpaidInvoices },
  filesInUse: (db) => db.payments.flatMap((p) => (p.invoiceId && p.receipt ? [p.receipt.fileId] : [])),
  fileUses: (db) =>
    db.payments.flatMap((p) => {
      if (!p.invoiceId || !p.receipt) return [];
      const inv = db.invoices.find((i) => i.id === p.invoiceId);
      if (!inv) return [];
      return [{ file: p.receipt, record: { collection: 'invoices', id: inv.id }, kind: 'Payment receipts', jobId: inv.jobId, partyId: inv.partyId, label: `${invoiceLabel(inv)} payment`, href: `/invoices/${inv.id}` }];
    }),
  documentKinds: [{
    id: 'invoice',
    label: 'Invoice',
    plural: 'Invoices',
    collection: 'invoices',
    build: invoiceDocument,
    refs: (db, invoices: Invoice[]) => {
      const byBudget = linesByBudget(db);
      const today = todayYmd();
      return invoices.map((i) => {
        const status = invoiceStage(db, i, byBudget, today);
        return { name: invoiceLabel(i), title: i.title, partyId: i.partyId, status, color: STAGE_COLOR[status], date: i.date, amount: invoiceTotals(db, i, byBudget).amount, href: `/invoices/${i.id}` };
      });
    },
    // a draft goes Draft → Sent by the invoice's own rule, which freezes what was billed before; one sent already, or further along, stays as it is
    sent: {
      whyNot: (db, id) => (db.invoices.find((i) => i.id === id)?.status === 'Draft' ? whyNotInvoiceStatus(db, id, 'Sent') : ''),
      apply: (db, id) => (db.invoices.find((i) => i.id === id)?.status === 'Draft' ? setInvoiceStatus(db, id, 'Sent') : db),
    },
  }],
  dataSources: [billingSummary],
});
