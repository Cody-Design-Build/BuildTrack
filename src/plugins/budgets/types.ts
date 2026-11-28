// The Budgets plugin's records: proposals and change orders, each with its own lines.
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
}

/** One line of a budget. Lines may be negative, e.g. a credit for a fee already paid. */
export interface BudgetLine {
  id: string;
  budgetId: string;
  group: string; // section heading on the document, e.g. "Demolition"
  costCodeId: string;
  name: string;
  description: string;
  costType: CostType;
  quantity: number;
  unit: string; // "ea", "hr", "sqft", "lump"
  unitCost: number;
  markup: number; // percent
  vendorId: string; // account doing or supplying the work, optional
}
