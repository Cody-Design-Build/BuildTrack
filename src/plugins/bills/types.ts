// The Bills plugin's records: what we owe vendors and subcontractors.
import type { StoredFile } from '../../data';

export const BILL_STATUSES = ['Draft', 'Open', 'Paid', 'Void'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

/** One charge on a vendor bill. The cost code is what job costing will total by. */
export interface BillLine {
  id: string;
  description: string;
  costCodeId: string;
  amount: number;
}

/**
 * A bill from a vendor or subcontractor that we owe on a job: entered from their invoice
 * (or, later, created by awarding a bid). Draft while it's being checked, Open once it's
 * approved to pay, Paid automatically when payments cover it.
 */
export interface Bill {
  id: string;
  jobId: string;
  vendorId: string; // the account we owe
  number: string; // our number, e.g. "12-3"
  vendorRef: string; // the vendor's own invoice number
  title: string;
  status: BillStatus;
  date: string; // yyyy-mm-dd, the date on the vendor's bill
  due: string; // yyyy-mm-dd
  lines: BillLine[];
  notes: string;
  attachments: StoredFile[]; // the vendor's invoice, lien release, …
  created: string; // ISO datetime
  updated: string; // ISO datetime
  statusDates?: Partial<Record<BillStatus, string>>;
  bidId?: string; // the awarded bid this bill is for, if any
}
