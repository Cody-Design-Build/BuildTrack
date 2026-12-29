// Expenses recorded against a job (e.g. receipts, labor, materials). Feeds job costing as actual
// cost that is already paid, and provides readable history descriptions.
import type { Expense } from '../../core/money-out/types';
import { money } from '../../model';
import { definePluginBase, type CostEntry } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.expenses',
  name: 'Expenses',
  description: 'Receipts and other spending on a job, counted as actual cost in job costing.',
  collections: ['expenses'],
  costEntries: (db, jobId): CostEntry[] =>
    db.expenses
      .filter((e) => Boolean(e.jobId) && (!jobId || e.jobId === jobId))
      .map((e) => ({
        jobId: e.jobId, costCodeId: e.costCodeId, kind: 'actual', amount: e.amount, paid: e.amount, vendorId: e.vendorId || undefined, date: e.date,
        label: `Expense · ${e.description || e.date}`,
        source: { plugin: 'buildtrack.expenses', id: e.id },
      })),
  describe: (entry, db) => {
    if (entry.collection !== 'expenses') return undefined;
    const e = (entry.after ?? entry.before) as Expense | null;
    if (!e) return undefined;
    const job = db.jobs.find((j) => j.id === e.jobId)?.name;
    const detail = [money(e.amount, true), e.description].filter(Boolean).join(' · ');
    const where = job ? ` on ${job}` : '';
    if (entry.op === 'insert') return `Recorded direct cost ${detail}${where}`;
    if (entry.op === 'delete') return `Removed direct cost ${detail}${where}`;
    return `Updated direct cost ${detail}${where}`;
  },
});
