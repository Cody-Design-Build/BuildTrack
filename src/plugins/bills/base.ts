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
});
