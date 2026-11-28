// The Expenses plugin's records.

/** Money spent on a job. Job costing is by cost code; linking a budget line is optional. */
export interface Expense {
  id: string;
  jobId: string;
  costCodeId: string;
  date: string; // yyyy-mm-dd
  amount: number;
  vendorId: string;
  description: string;
  budgetLineId?: string;
}
