// Pure domain logic for manual direct costs (expenses). Never imports React or the store.
import type { Db } from '../../data';
import type { Expense } from '../../core/money-out/types';
import { round2, uid } from '../../model';

export interface ExpenseInput {
  jobId: string;
  costCodeId: string;
  date: string;
  amount: number | string;
  vendorId?: string;
  description?: string;
  budgetLineId?: string;
}

export type ExpensePatch = Partial<
  Pick<Expense, 'jobId' | 'costCodeId' | 'date' | 'vendorId' | 'description' | 'budgetLineId'>
> & {
  amount?: number | string;
};

export interface ExpenseValidationOptions {
  /** Allow missing jobId or costCodeId so expenses can land in the Needs coding queue. */
  allowUncoded?: boolean;
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True when `value` is a real calendar date in yyyy-mm-dd format. */
export function isValidYmd(value: string): boolean {
  const m = YMD_RE.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Parses a numeric or formatted currency string into a cent-rounded number, or NaN if invalid. */
export function normalizeExpenseAmount(value: number | string): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? round2(value) : NaN;
  }
  const cleaned = value.trim().replace(/[$,\s]/g, '');
  if (!cleaned) return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? round2(n) : NaN;
}

/** Returns '' when the expense input is valid, otherwise a human-readable error message. */
export function validateExpense(
  db: Db,
  input: ExpenseInput,
  opts: ExpenseValidationOptions = {},
): string {
  const jobId = (input.jobId ?? '').trim();
  const costCodeId = (input.costCodeId ?? '').trim();
  if (opts.allowUncoded) {
    if (jobId && !db.jobs.some((j) => j.id === jobId)) {
      return `No job with id "${jobId}".`;
    }
    if (costCodeId && !db.costCodes.some((c) => c.id === costCodeId)) {
      return `No cost code with id "${costCodeId}".`;
    }
  } else {
    if (!jobId || !db.jobs.some((j) => j.id === jobId)) {
      return jobId ? `No job with id "${jobId}".` : 'Choose a job.';
    }
    if (!costCodeId || !db.costCodes.some((c) => c.id === costCodeId)) {
      return costCodeId ? `No cost code with id "${costCodeId}".` : 'Choose a cost code.';
    }
  }
  const amount = normalizeExpenseAmount(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'Enter a valid amount greater than $0.';
  }
  if (!isValidYmd(input.date ?? '')) {
    return 'Enter a valid date (yyyy-mm-dd).';
  }
  const vendorId = (input.vendorId ?? '').trim();
  if (vendorId && !db.accounts.some((a) => a.id === vendorId) && !db.people.some((p) => p.id === vendorId)) {
    return `No vendor with id "${vendorId}".`;
  }
  const budgetLineId = input.budgetLineId?.trim();
  if (budgetLineId && !db.budgetLines.some((l) => l.id === budgetLineId)) {
    return `No budget line with id "${budgetLineId}".`;
  }
  return '';
}

/** Returns a new Db with the validated direct cost appended, plus the created Expense record. */
export function createExpense(
  db: Db,
  input: ExpenseInput,
  id = uid('exp'),
  opts: ExpenseValidationOptions = {},
): { db: Db; expense: Expense } {
  const err = validateExpense(db, input, opts);
  if (err) throw new Error(err);
  const expense: Expense = {
    id,
    jobId: (input.jobId ?? '').trim(),
    costCodeId: (input.costCodeId ?? '').trim(),
    date: input.date.trim(),
    amount: normalizeExpenseAmount(input.amount),
    vendorId: (input.vendorId ?? '').trim(),
    description: (input.description ?? '').trim(),
    ...(input.budgetLineId?.trim() ? { budgetLineId: input.budgetLineId.trim() } : {}),
  };
  return {
    db: { ...db, expenses: [...db.expenses, expense] },
    expense,
  };
}

/** Returns a new Db with an existing direct cost updated immutably, plus the updated Expense record. */
export function updateExpense(
  db: Db,
  expenseId: string,
  patch: ExpensePatch,
  opts: ExpenseValidationOptions = {},
): { db: Db; expense: Expense } {
  const existing = db.expenses.find((e) => e.id === expenseId);
  if (!existing) throw new Error(`No direct cost with id "${expenseId}".`);
  const merged: ExpenseInput = {
    jobId: patch.jobId !== undefined ? patch.jobId : existing.jobId,
    costCodeId: patch.costCodeId !== undefined ? patch.costCodeId : existing.costCodeId,
    date: patch.date !== undefined ? patch.date : existing.date,
    amount: patch.amount !== undefined ? patch.amount : existing.amount,
    vendorId: patch.vendorId !== undefined ? patch.vendorId : existing.vendorId,
    description: patch.description !== undefined ? patch.description : existing.description,
    budgetLineId: patch.budgetLineId !== undefined ? patch.budgetLineId : existing.budgetLineId,
  };
  const err = validateExpense(db, merged, opts);
  if (err) throw new Error(err);
  const nextExpense: Expense = {
    id: existing.id,
    jobId: merged.jobId.trim(),
    costCodeId: merged.costCodeId.trim(),
    date: merged.date.trim(),
    amount: normalizeExpenseAmount(merged.amount),
    vendorId: (merged.vendorId ?? '').trim(),
    description: (merged.description ?? '').trim(),
    ...(merged.budgetLineId?.trim() ? { budgetLineId: merged.budgetLineId.trim() } : {}),
  };
  return {
    db: { ...db, expenses: db.expenses.map((e) => (e.id === expenseId ? nextExpense : e)) },
    expense: nextExpense,
  };
}

/** Returns a new Db without the specified direct cost, plus the removed Expense record. */
export function deleteExpense(db: Db, expenseId: string): { db: Db; removed: Expense } {
  const existing = db.expenses.find((e) => e.id === expenseId);
  if (!existing) throw new Error(`No direct cost with id "${expenseId}".`);
  return {
    db: { ...db, expenses: db.expenses.filter((e) => e.id !== expenseId) },
    removed: existing,
  };
}

/** Sorts direct costs newest date first, with deterministic tie-breaking. */
export function sortExpensesByDate(expenses: readonly Expense[]): Expense[] {
  return [...expenses].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
