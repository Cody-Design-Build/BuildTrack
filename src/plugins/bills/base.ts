import { definePluginBase } from '../sdk';
import { BILL_STAGE_COLOR, billAmount, billCostEntries, billLabel, billPayable, billStage, draftBills } from '../../core/money-out/bills';
import { jobRef, partyRef } from '../../core/notes/notes';
import { billDocument } from '../../core/documents/bill';
import type { Bill } from '../../core/money-out/types';

export default definePluginBase({
  id: 'buildtrack.bills',
  name: 'Bills',
  description: 'What you owe vendors and subcontractors, coded to cost codes, with payments made.',
  collections: ['bills'],
  notable: [{ collection: 'bills', links: (b: Bill, db) => [...jobRef(b.jobId), ...partyRef(db, b.vendorId)], label: (b: Bill) => billLabel(b), href: (b) => `/bills/${b.id}` }],
  payable: billPayable,
  costEntries: billCostEntries,
  waiting: { draftBills },
  attachmentKinds: [{ collection: 'bills', label: 'Bills' }],
  filesInUse: (db) => db.payments.flatMap((p) => (p.billId && p.receipt ? [p.receipt.fileId] : [])),
  fileUses: (db) => [
    ...db.bills.flatMap((b) => b.attachments.map((file) => ({ file, record: { collection: 'bills', id: b.id }, kind: 'Bills', jobId: b.jobId, partyId: b.vendorId, label: billLabel(b), href: `/bills/${b.id}` }))),
    ...db.payments.flatMap((p) => {
      if (!p.billId || !p.receipt) return [];
      const bill = db.bills.find((b) => b.id === p.billId);
      if (!bill) return [];
      return [{ file: p.receipt, record: { collection: 'bills', id: bill.id }, kind: 'Payment receipts', jobId: bill.jobId, partyId: bill.vendorId, label: `${billLabel(bill)} payment`, href: `/bills/${bill.id}` }];
    }),
  ],
  documentKinds: [{
    id: 'bill',
    label: 'Bill',
    plural: 'Bills',
    collection: 'bills',
    build: billDocument,
    refs: (db, bills: Bill[]) =>
      bills.map((b) => {
        const status = billStage(db, b);
        return { name: billLabel(b), title: b.title, partyId: b.vendorId, status, color: BILL_STAGE_COLOR[status], date: b.date, amount: billAmount(b), href: `/bills/${b.id}` };
      }),
  }],
  skills: [
    {
      name: 'vendor-bills',
      description: 'How vendor and subcontractor bills work: draft, approve to pay, payments, owed and overdue, and how they feed job costing. Use for questions about what the company owes or has paid out.',
      body: `# Vendor bills

Bills (\`bills\`) are what the company owes vendors and subcontractors, entered from the vendor's own invoice. Each bill has one or more lines, and each line has an amount and a **cost code**.

## Statuses
- **Draft**: being checked; amounts can change.
- **Open**: approved to pay; amounts are locked. Can go back to draft or be voided until a payment is made.
- **Paid**: set automatically when payments cover the bill; reopens if a payment is removed.
- **Void**: doesn't count.
- An open bill past its due date is **Overdue**.

## Payments
Money paid out is in \`payments\` with a \`billId\` (payments with an \`invoiceId\` are money received from customers).

## Job costing
Open and paid bills count as **actual** cost, by cost code. Drafts don't count yet.

## Answering questions
- \`bills_owed\`: everything owed across jobs, what's overdue and due this week, bill by bill.
- \`list_records\` with \`bills\` for detail; the vendor is the account in \`vendorId\`.`,
    },
  ],
});
