import type { Db } from '../../data';
import type { BudgetKind } from './types';

export const series = ['P', 'CO', 'INV'] as const;
export type Series = typeof series[number];
export const defaultStarts = { P: 1001, CO: 1001, INV: 1001 };
export const budgetSeries = (kind: BudgetKind) => kind === 'Proposal' ? 'P' : 'CO';

// Only the matching series advances its counter. Legacy job-based numbers stay intact.
export function nextNumber(db: Pick<Db, 'numberStarts' | 'budgets' | 'invoices'>, prefix: Series) {
  let next = db.numberStarts?.[prefix] ?? defaultStarts[prefix];
  const docs = prefix === 'INV' ? db.invoices : db.budgets;
  for (const { number } of docs) {
    if (!number.startsWith(prefix + '-')) continue;
    const suffix = number.slice(prefix.length + 1);
    if (/^\d+$/.test(suffix) && Number.isSafeInteger(Number(suffix))) {
      next = Math.max(next, Number(suffix) + 1);
    }
  }
  return prefix + '-' + next;
}
