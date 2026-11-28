// Sample cost codes: the usual ones, plus the ones the sample budgets add (when they're there).
import type { Db } from '../../data';
import { DEFAULT_COST_CODES, type CostCode } from './types';

const EXTRA: CostCode[] = [
  { id: 'cc-kitchen', number: '19', name: 'Kitchen' },
  { id: 'cc-doors', number: '20', name: 'Doors' },
  { id: 'cc-walls', number: '21', name: 'Walls' },
];

export function sampleCostCodes(db: Pick<Db, 'budgetLines'>): Pick<Db, 'costCodes'> {
  const used = new Set(db.budgetLines.map((l) => l.costCodeId));
  return { costCodes: [...DEFAULT_COST_CODES, ...EXTRA.filter((c) => used.has(c.id))] };
}
