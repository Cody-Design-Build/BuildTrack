// Split one expense across multiple jobs or cost codes in a single atomic store update.
import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Modal } from '../../components/Page';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { isJobActive, isJobOpen } from '../../jobs';
import { fmtDate, money, round2 } from '../../model';
import type { Expense } from '../../core/money-out/types';
import { sortCostCodes } from '../../core/money-in/cost-codes';
import { normalizeExpenseAmount } from './expenses';
import { splitExpense } from './workbench';

interface SplitRowDraft {
  key: number;
  jobId: string;
  costCodeId: string;
  description: string;
  amount: string;
}

function initialSplits(expense: Expense): SplitRowDraft[] {
  const totalCents = Math.round(round2(expense.amount) * 100);
  const first = Math.floor(totalCents / 2) / 100;
  const second = round2(expense.amount - first);
  return [
    {
      key: 1,
      jobId: expense.jobId,
      costCodeId: expense.costCodeId,
      description: expense.description,
      amount: first > 0 ? first.toFixed(2) : '',
    },
    {
      key: 2,
      jobId: expense.jobId,
      costCodeId: expense.costCodeId,
      description: expense.description,
      amount: second > 0 ? second.toFixed(2) : '',
    },
  ];
}

export function SplitExpenseDialog({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [rows, setRows] = useState<SplitRowDraft[]>(() => initialSplits(expense));
  const [nextKey, setNextKey] = useState(3);
  const [error, setError] = useState('');

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === expense.jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, expense.jobId],
  );
  const costCodes = useMemo(() => sortCostCodes(db.costCodes), [db.costCodes]);
  const vendorName = expense.vendorId ? L.party.get(expense.vendorId)?.name : '';

  const parsedAmounts = rows.map((r) => normalizeExpenseAmount(r.amount));
  const validSum = round2(
    parsedAmounts.reduce((sum, n) => sum + (Number.isFinite(n) && n > 0 ? n : 0), 0),
  );
  const target = round2(expense.amount);
  const remaining = round2(target - validSum);
  const allPositive = parsedAmounts.every((n) => Number.isFinite(n) && n > 0);
  const canSave = rows.length >= 2 && allPositive && remaining === 0;

  const patchRow = (key: number, patch: Partial<SplitRowDraft>) => {
    setError('');
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const addRow = () => {
    setError('');
    setRows((prev) => [
      ...prev,
      {
        key: nextKey,
        jobId: expense.jobId,
        costCodeId: expense.costCodeId,
        description: expense.description,
        amount: remaining > 0 ? remaining.toFixed(2) : '',
      },
    ]);
    setNextKey((k) => k + 1);
  };

  const removeRow = (key: number) => {
    if (rows.length <= 2) return;
    setError('');
    setRows((prev) => prev.filter((r) => r.key !== key));
  };

  const handleSave = () => {
    if (!canSave) return;
    try {
      update((d) => {
        const existing = d.expenses.find((e) => e.id === expense.id);
        if (!existing) return d;
        const usedIds = new Set(d.expenses.map((e) => e.id));
        const created = splitExpense(
          existing,
          rows.map((r) => ({
            jobId: r.jobId,
            costCodeId: r.costCodeId,
            description: r.description,
            amount: r.amount,
          })),
          'exp',
          usedIds,
        );
        const idx = d.expenses.findIndex((e) => e.id === expense.id);
        const nextExpenses = [
          ...d.expenses.slice(0, idx),
          ...created,
          ...d.expenses.slice(idx + 1),
        ];
        return { ...d, expenses: nextExpenses };
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not split expense.');
    }
  };

  return (
    <Modal title="Split expense" wide onClose={onClose}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{fmtDate(expense.date)}</span>
          {vendorName && <span className="text-muted-foreground">· {vendorName}</span>}
          {expense.description && <span className="text-muted-foreground">· {expense.description}</span>}
        </div>
        <span className="font-semibold tabular-nums text-foreground">
          Original: {money(target, true)}
        </span>
      </div>

      <div className="table-wrap">
        <table className="grid-table bt-table text-xs">
          <thead>
            <tr>
              <th>Job</th>
              <th>Cost code</th>
              <th>Description</th>
              <th className="num">Amount ($)</th>
              <th className="w-10" aria-label="Remove split" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={r.key}>
                <td>
                  <select
                    aria-label={`Split ${idx + 1} job`}
                    value={r.jobId}
                    onChange={(e) => patchRow(r.key, { jobId: e.target.value })}
                    className="w-full min-w-36 rounded border border-input bg-background px-2 py-1.5 text-xs"
                  >
                    <option value="">Unassigned</option>
                    {jobs.map((j) => (
                      <option key={j.id} value={j.id}>{j.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label={`Split ${idx + 1} cost code`}
                    value={r.costCodeId}
                    onChange={(e) => patchRow(r.key, { costCodeId: e.target.value })}
                    className="w-full min-w-40 rounded border border-input bg-background px-2 py-1.5 text-xs"
                  >
                    <option value="">Unassigned</option>
                    {costCodes.map((c) => (
                      <option key={c.id} value={c.id}>{c.number} {c.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label={`Split ${idx + 1} description`}
                    value={r.description}
                    onChange={(e) => patchRow(r.key, { description: e.target.value })}
                    placeholder="Description"
                    className="w-full min-w-36 rounded border border-input bg-background px-2 py-1.5 text-xs"
                  />
                </td>
                <td className="num">
                  <input
                    inputMode="decimal"
                    aria-label={`Split ${idx + 1} amount`}
                    value={r.amount}
                    onChange={(e) => patchRow(r.key, { amount: e.target.value })}
                    placeholder="0.00"
                    className="w-24 rounded border border-input bg-background px-2 py-1.5 text-right text-xs tabular-nums"
                  />
                </td>
                <td className="text-right">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    disabled={rows.length <= 2}
                    aria-label={`Remove split ${idx + 1}`}
                    onClick={() => removeRow(r.key)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" onClick={addRow}>
          <Plus className="size-3.5" /> Add split
        </Button>
        <div
          className={
            'text-xs font-medium tabular-nums ' +
            (remaining === 0 && allPositive
              ? 'text-[var(--success-strong)]'
              : remaining < 0
                ? 'text-destructive'
                : 'text-amber-600 dark:text-amber-400')
          }
        >
          {remaining === 0
            ? '$0.00 remaining'
            : remaining > 0
              ? `${money(remaining, true)} remaining`
              : `${money(Math.abs(remaining), true)} over`}
        </div>
      </div>

      {error && <p className="form-warn">{error}</p>}

      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={handleSave} disabled={!canSave}>
          Save split
        </Button>
      </div>
    </Modal>
  );
}
