// Sample expenses: money already spent against sample budget lines (budget line id, amount).
// Lines that aren't there are skipped.
import type { Db } from '../../data';
import type { Expense } from './types';

const SPENT: [lineId: string, amount: number][] = [
  ['j6-1', 3400],
  ['j6-7', 780],
  ['j7-1', 4950],
  ['j7-10', 2350],
  ['b30', 3750],
  ['b9', 1350],
  ['b10', 6000],
  ['b12', 2750],
  ['j9-1', 27300],
  ['j9-2', 12750],
  ['j9-3', 14800],
  ['j9-4', 6200],
  ['j9-5', 2850],
  ['j9-6', 3000],
  ['j9-8', 5200],
  ['j11-1', 18600],
  ['j11-2', 6750],
  ['j11-3', 80600],
  ['j11-4', 52000],
  ['j11-5', 49400],
  ['j11-6', 41600],
  ['j11-7', 46800],
  ['j11-8', 39000],
  ['j11-9', 44200],
  ['j11-10', 23400],
  ['j11-11', 15600],
  ['j11-13', 27300],
  ['b1', 4050],
  ['b2', 2550],
  ['b3', 6350],
  ['b4', 11850],
  ['b19', 127400],
  ['b20', 15600],
  ['b23', 35100],
  ['b28', 18200]
];

export function sampleExpenses(db: Pick<Db, 'budgets' | 'budgetLines'>): Pick<Db, 'expenses'> {
  const expenses: Expense[] = [];
  for (const [lineId, amount] of SPENT) {
    const line = db.budgetLines.find((l) => l.id === lineId);
    const jobId = db.budgets.find((b) => b.id === line?.budgetId)?.jobId;
    if (!line || !jobId) continue;
    expenses.push({ id: `e-${lineId}`, jobId, costCodeId: line.costCodeId, date: '2026-11-20', amount, vendorId: line.vendorId, description: `${line.name} (spent to date)`, budgetLineId: lineId });
  }
  return { expenses };
}
