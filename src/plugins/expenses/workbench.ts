// Pure domain logic for the /expenses multi-job coding workbench.
// Zero React or store imports; safe for both browser and Node/agent server.
import type { Db } from '../../data';
import type { Expense } from '../../core/money-out/types';
import { tradeCostCode } from '../../core/money-out/bills';
import { money, partyName, round2, uid } from '../../model';
import { normalizeExpenseAmount } from './expenses';

export interface SplitExpensePart {
  jobId: string;
  costCodeId: string;
  amount: number | string;
  description?: string;
  vendorId?: string;
}

/** True when an expense is missing a job or a cost code and belongs in Needs coding. */
export function isUncodedExpense(e: Pick<Expense, 'jobId' | 'costCodeId'>): boolean {
  return !e.jobId || !e.costCodeId;
}

/** Count and total dollar amount of uncoded expenses. */
export function uncodedSummary(expenses: readonly Expense[]): { count: number; total: number } {
  let count = 0;
  let total = 0;
  for (const e of expenses) {
    if (!isUncodedExpense(e)) continue;
    count++;
    total += e.amount;
  }
  return { count, total: round2(total) };
}

/**
 * Suggests the most frequent cost code previously used for `vendorId` across coded expenses
 * and vendor bill lines, falling back to the vendor's trade via `tradeCostCode` when no history exists.
 */
export function suggestVendorCostCode(
  db: Pick<Db, 'expenses' | 'bills' | 'accounts' | 'costCodes'>,
  vendorId: string,
): string {
  const vid = vendorId.trim();
  if (!vid) return '';

  const validCodes = new Set(db.costCodes.map((c) => c.id));
  const stats = new Map<string, { count: number; latest: string }>();

  const record = (codeId: string, date: string) => {
    if (!codeId || !validCodes.has(codeId)) return;
    const prev = stats.get(codeId);
    if (!prev) {
      stats.set(codeId, { count: 1, latest: date });
    } else {
      prev.count += 1;
      if (date > prev.latest) prev.latest = date;
    }
  };

  for (const e of db.expenses) {
    if (e.vendorId === vid && e.costCodeId) {
      record(e.costCodeId, e.date);
    }
  }

  for (const b of db.bills) {
    if (b.vendorId !== vid) continue;
    for (const line of b.lines) {
      if (line.costCodeId) {
        record(line.costCodeId, b.date);
      }
    }
  }

  if (stats.size > 0) {
    let bestId = '';
    let bestCount = -1;
    let bestLatest = '';
    for (const [codeId, s] of stats) {
      if (
        s.count > bestCount ||
        (s.count === bestCount && s.latest > bestLatest) ||
        (s.count === bestCount && s.latest === bestLatest && codeId < bestId)
      ) {
        bestId = codeId;
        bestCount = s.count;
        bestLatest = s.latest;
      }
    }
    return bestId;
  }

  return tradeCostCode(db as Db, vid);
}

/**
 * Splits one expense into 2+ expenses whose cent-rounded amounts sum to the exact original amount.
 * Preserves `date` and `vendorId` (unless overridden per part) and assigns unique IDs.
 */
export function splitExpense(
  expense: Expense,
  parts: readonly SplitExpensePart[],
  idPrefix = 'exp',
  existingIds?: ReadonlySet<string>,
): Expense[] {
  if (parts.length < 2) {
    throw new Error('Split requires at least 2 rows.');
  }

  const normalizedAmounts = parts.map((p) => normalizeExpenseAmount(p.amount));
  if (normalizedAmounts.some((a) => !Number.isFinite(a) || a <= 0)) {
    throw new Error('Every split amount must be greater than $0.');
  }

  const target = round2(expense.amount);
  const sum = round2(normalizedAmounts.reduce((acc, a) => acc + a, 0));
  if (sum !== target) {
    throw new Error(
      `Split amounts (${money(sum, true)}) must equal the original expense amount (${money(target, true)}).`,
    );
  }

  const used = new Set<string>(existingIds ?? []);
  used.add(expense.id);

  return parts.map((part, idx) => {
    let id = uid(idPrefix);
    while (used.has(id)) {
      id = uid(idPrefix);
    }
    used.add(id);
    return {
      id,
      jobId: (part.jobId ?? '').trim(),
      costCodeId: (part.costCodeId ?? '').trim(),
      date: expense.date,
      amount: normalizedAmounts[idx],
      vendorId: (part.vendorId !== undefined ? part.vendorId : expense.vendorId).trim(),
      description: (part.description !== undefined ? part.description : expense.description).trim(),
    };
  });
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** RFC-4180 CSV export of expenses: Date,Job,Cost Code,Vendor,Description,Amount,Status. */
export function expensesToCsv(
  expenses: readonly Expense[],
  db: Pick<Db, 'jobs' | 'costCodes' | 'accounts' | 'people'>,
): string {
  const jobById = new Map(db.jobs.map((j) => [j.id, j.name] as const));
  const codeById = new Map(db.costCodes.map((c) => [c.id, `${c.number} ${c.name}`] as const));

  const lines = ['Date,Job,Cost Code,Vendor,Description,Amount,Status'];
  for (const e of expenses) {
    const job = e.jobId ? jobById.get(e.jobId) ?? '' : '';
    const code = e.costCodeId ? codeById.get(e.costCodeId) ?? '' : '';
    const vendor = e.vendorId ? partyName(db, e.vendorId) : '';
    const status = isUncodedExpense(e) ? 'Needs coding' : 'Coded';
    lines.push(
      [
        csvCell(e.date),
        csvCell(job),
        csvCell(code),
        csvCell(vendor),
        csvCell(e.description),
        csvCell(round2(e.amount).toFixed(2)),
        csvCell(status),
      ].join(','),
    );
  }
  return lines.join('\r\n');
}
