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
  skills: [
    {
      name: 'progress-billing',
      description: 'How customer invoices work in BuildTrack: billing by percent complete against approved budgets, locking, payments, outstanding and overdue. Use for any question about what a customer has been billed, paid or owes.',
      body: `# Progress billing

Invoices (\`invoices\`) bill the customer for work done, as a **percent complete** of the lines of the job's approved proposals and change orders.

## How an invoice's amount is worked out
- For each budget line the invoice records the percent complete **to date**.
- This invoice bills the difference between that and what earlier invoices already billed, under the line's budget's money rule. For a budget made since exact money (\`moneyRule: 2\`) that is the line's price × percent to date, exactly to the cent (half a cent rounds away from zero), less what the sent and paid invoices actually billed for it, so invoices that take a line to 100% bill exactly its price between them, even when one was voided on the way; a line left where it was bills nothing unless it's at 100%, when it bills what is left of its price. For older budgets it is the percent billed now × the line's price, rounded to the cent on each invoice, as it always was.
- The invoice shows the contract, previously billed, this invoice and the balance to finish.

## Statuses
- **Draft**: editable.
- **Sent**: locked; what was billed before is frozen (and, for exact budgets' lines, what it bills, in cents), so its numbers never change.
- **Paid**: set automatically when payments cover it.
- **Void**: its amounts become billable again on the next draft.
- An unpaid sent invoice past its due date is **Overdue**; one with some payments is **Partially paid**.

## Payments
Money received is in \`payments\` with an \`invoiceId\`. (Payments with a \`billId\` are money paid out to vendors, not received.)

## Answering questions
- \`job_billing\`: one job's contract, billed, received, outstanding, overdue and left to bill.
- \`open_invoices\`: every unpaid sent invoice across all jobs, with what's still due and whether it's overdue.
- Retainage is handled by hand outside BuildTrack; don't calculate it.`,
    },
  ],
});
