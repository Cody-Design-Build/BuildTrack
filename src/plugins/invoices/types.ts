// The Invoices plugin's records: progress bills to the customer.

export const INVOICE_STATUSES = ['Draft', 'Sent', 'Paid', 'Void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/**
 * A progress bill to the customer. It bills percentages of the lines of one or more approved
 * budgets (e.g. the original proposal and two change orders). For each line it stores the
 * percent complete TO DATE; what this invoice bills is that minus what earlier invoices billed.
 */
export interface Invoice {
  id: string;
  jobId: string;
  number: string; // e.g. "12-2"
  title: string;
  status: InvoiceStatus;
  partyId: string;
  date: string; // yyyy-mm-dd, the invoice date
  due: string; // yyyy-mm-dd
  notes: string;
  budgetIds: string[]; // approved budgets this invoice bills against, in order
  progress: Record<string, number>; // budget line id → percent complete to date (0–100)
  billedFrom?: Record<string, number>; // percent billed before this invoice, frozen when it was sent
  detail: 'lines' | 'groups'; // how much the customer sees on the document
  created: string; // ISO datetime
  updated: string; // ISO datetime
  statusDates?: Partial<Record<InvoiceStatus, string>>;
}
