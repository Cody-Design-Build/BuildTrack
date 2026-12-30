// Money in: proposals and change orders (budgets, each with its own lines), progress invoices
// against them, and the cost codes every money record is coded to. Core's: the Budgets and Invoices
// screens, Bids and job costing all use them.
import type { StoredFile } from '../../data';

export const COST_TYPES = ['Labor', 'Materials', 'Subcontractor', 'Other'] as const;
export type CostType = (typeof COST_TYPES)[number];

export const BUDGET_KINDS = ['Proposal', 'Change Order'] as const;
export type BudgetKind = (typeof BUDGET_KINDS)[number];

/** Draft is editable. Sending locks it; approved, declined and void stay locked. */
export const BUDGET_STATUSES = ['Draft', 'Sent', 'Approved', 'Declined', 'Void'] as const;
export type BudgetStatus = (typeof BUDGET_STATUSES)[number];

/** How much detail the customer sees on the document. */
export type BudgetDetailLevel = 'lines' | 'groups' | 'total';
export interface BudgetDisplay {
  proposalSignatures?: boolean; // standalone proposal acceptance lines
  detail: BudgetDetailLevel; // every line priced, one price per group, or one total for the whole scope
  quantities: boolean; // show quantity and unit next to each line
}
export const DEFAULT_DISPLAY: BudgetDisplay = { detail: 'lines', quantities: true };

/**
 * A priced set of line items for a job: a proposal or a change order. Each one is its own
 * document with its own lines. A job can have any number of them, and the job's contract
 * is the sum of the approved ones.
 */
export interface Budget {
  id: string;
  jobId: string;
  kind: BudgetKind;
  number: string; // e.g. "12-3"
  title: string; // e.g. "Kitchen remodel — Option B"
  status: BudgetStatus;
  partyId: string; // who it's addressed to, usually the job's customer
  notes: string; // shown on the document, e.g. scope notes or terms
  created: string; // ISO datetime
  updated: string; // ISO datetime
  clonedFromId?: string;
  display?: BudgetDisplay; // missing means DEFAULT_DISPLAY
  statusDates?: Partial<Record<BudgetStatus, string>>; // when it was sent, approved, …
  approval?: { signedBy: string; date: string }; // who signed and when (yyyy-mm-dd)
  signedCopy?: StoredFile; // the signed document, once uploaded
  signatureRequest?: { id: string; origin?: string; state: string; signedBy?: string; date?: string; certificate?: StoredFile };
  /**
   * The money rule it is priced and billed under (rules.ts), set when it is made and never changed:
   * 2 is exact cents, for every budget made since exact money (new or cloned); missing is the legacy
   * rule every budget made before then keeps, so nothing a customer was sent prints differently.
   */
  moneyRule?: 2;
  /** A proposal's payments, in order (schedule.ts). Missing or empty means it has none; a change order never has one. */
  paymentSchedule?: PaymentStep[];
  contract?: import('./contract').ContractDetails;
}

/**
 * One payment a proposal asks the customer for: when it is due, and how much as a percent of the
 * proposal's whole total, a fixed amount in dollars, or the balance (whatever the other steps leave).
 */
export type PaymentStep = { id: string; label: string; when: string } & ({ percent: number } | { amount: number } | { balance: true });

/** One line of a budget. Lines may be negative, e.g. a credit for a fee already paid. */
export interface BudgetLine {
  id: string;
  budgetId: string;
  group: string; // section heading on the document, e.g. "Demolition"
  costCodeId: string;
  name: string;
  description: string;
  preserveLineBreaks?: boolean; // Older documents collapsed whitespace in line descriptions.
  costType: CostType;
  quantity: number;
  unit: string; // "ea", "hr", "sqft", "lump"
  unitCost: number;
  markup: number; // percent
  vendorId: string; // account doing or supplying the work, optional
  allowance?: boolean; // its price is a budget the customer may spend (tile, fixtures still to choose), not a fixed price; missing means false
}

// Cost codes: the buckets job costing totals by. Budget lines, bills, bids and expenses point at one.

export interface CostCode {
  id: string;
  number: string; // "08"
  name: string; // "Plumbing"
}

/** The usual cost codes for a design-build job. */
export const DEFAULT_COST_CODES: CostCode[] = [
  { id: 'cc-project-management', number: '01', name: 'Project Management' },
  { id: 'cc-design-permits', number: '02', name: 'Design & Permits' },
  { id: 'cc-demolition', number: '03', name: 'Demolition' },
  { id: 'cc-site-work', number: '04', name: 'Site Work' },
  { id: 'cc-foundation-structure', number: '05', name: 'Foundation & Structure' },
  { id: 'cc-framing', number: '06', name: 'Framing' },
  { id: 'cc-roofing', number: '07', name: 'Roofing' },
  { id: 'cc-windows-doors', number: '08', name: 'Windows & Doors' },
  { id: 'cc-plumbing', number: '09', name: 'Plumbing' },
  { id: 'cc-hvac', number: '10', name: 'HVAC' },
  { id: 'cc-electrical', number: '11', name: 'Electrical' },
  { id: 'cc-insulation', number: '12', name: 'Insulation' },
  { id: 'cc-drywall', number: '13', name: 'Drywall' },
  { id: 'cc-tile', number: '14', name: 'Tile' },
  { id: 'cc-cabinets-finishes', number: '15', name: 'Cabinets & Finishes' },
  { id: 'cc-flooring', number: '16', name: 'Flooring' },
  { id: 'cc-painting', number: '17', name: 'Painting' },
  { id: 'cc-fixtures', number: '18', name: 'Fixtures' },
  { id: 'cc-general', number: '99', name: 'General' },
];

// Invoices: progress bills to the customer.

/** An invoice's billing for one line, in cents: what earlier invoices had billed for it, and what this one bills. */
export interface LineBilling {
  before: number;
  now: number;
}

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
  /**
   * What it billed for the lines of exact-rule budgets (rules.ts), frozen when it was sent: budget
   * line id → cents, only lines with any. Written by sending an invoice that bills an exact-rule
   * budget, even when empty. A sent, paid or void invoice without it was sent under the legacy rule
   * (all invoices before exact money, and any sent by a browser still on an older version), and
   * every line on it prints as the legacy rule bills it.
   */
  billedCents?: Record<string, LineBilling>;
  detail: 'lines' | 'groups'; // how much the customer sees on the document
  created: string; // ISO datetime
  updated: string; // ISO datetime
  statusDates?: Partial<Record<InvoiceStatus, string>>;
}
