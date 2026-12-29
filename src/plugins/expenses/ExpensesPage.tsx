// Dedicated /expenses multi-job coding workbench: KPI strip, Needs coding clearing queue,
// pinned quick-add row, inline Job/Cost code editing, bulk actions, Split dialog, and CSV I/O.
import { useMemo, useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, Pencil, Plus, Split, Trash2, Upload } from 'lucide-react';
import { Page } from '../../components/Layout';
import { Stat } from '../../components/Stat';
import { SearchInput } from '../../components/Detail';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { STATUS_TONE, tint } from '../../colors';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { isJobActive, isJobOpen } from '../../jobs';
import { compareVendorsByStanding, isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import { fmtDate, isVendor, money, plural, round2, todayYmd, uid } from '../../model';
import { cn } from '@/lib/utils';
import type { Expense } from '../../core/money-out/types';
import { sortCostCodes } from '../../core/money-in/cost-codes';
import { createExpense, deleteExpense, sortExpensesByDate, updateExpense, validateExpense } from './expenses';
import {
  expensesToCsv,
  isUncodedExpense,
  suggestVendorCostCode,
  uncodedSummary,
} from './workbench';
import { ExpenseDialog } from './Expenses';
import { ExpenseCsvImportDialog } from './ExpenseCsvImportDialog';
import { SplitExpenseDialog } from './SplitExpenseDialog';

type FilterMode = 'all' | 'uncoded' | 'coded';
const UNASSIGNED = '__unassigned__';

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ExpensesPage() {
  return <ExpensesWorkbench embedded={false} />;
}

export function MoneyExpenses() {
  return <ExpensesWorkbench embedded />;
}

function ExpensesWorkbench({ embedded }: { embedded: boolean }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [params, setParams] = useSearchParams();

  const rawFilter = params.get('filter');
  const filter: FilterMode = rawFilter === 'uncoded' || rawFilter === 'coded' ? rawFilter : 'all';
  const jobFilter = params.get('job') ?? '';
  const codeFilter = params.get('code') ?? '';
  const vendorFilter = params.get('vendor') ?? '';
  const q = params.get('q') ?? '';

  const setParam = (key: string, value: string) => {
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };

  // Dialogs
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [splitting, setSplitting] = useState<Expense | null>(null);

  // Selection for bulk actions
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkJobPick, setBulkJobPick] = useState('');
  const [bulkCodePick, setBulkCodePick] = useState('');

  // Pinned Quick-Add row state (date persists across submissions)
  const [quickDate, setQuickDate] = useState(() => todayYmd());
  const [quickJobId, setQuickJobId] = useState('');
  const [quickCostCodeId, setQuickCostCodeId] = useState('');
  const [quickVendorId, setQuickVendorId] = useState('');
  const [quickDesc, setQuickDesc] = useState('');
  const [quickAmount, setQuickAmount] = useState('');
  const [quickError, setQuickError] = useState('');

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobFilter)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobFilter],
  );
  const costCodes = useMemo(() => sortCostCodes(db.costCodes), [db.costCodes]);
  const vendors = useMemo(
    () => db.accounts.filter(isVendor).sort((a, b) => a.name.localeCompare(b.name)),
    [db.accounts],
  );
  const quickAddVendors = useMemo(
    () => db.accounts.filter((a) => isVendor(a) && !isDoNotUseVendor(a)).sort(compareVendorsByStanding),
    [db.accounts],
  );
  const codeMap = useMemo(() => new Map(db.costCodes.map((c) => [c.id, c] as const)), [db.costCodes]);

  const allSorted = useMemo(() => sortExpensesByDate(db.expenses), [db.expenses]);
  const uncoded = useMemo(() => uncodedSummary(db.expenses), [db.expenses]);
  const codedCount = db.expenses.length - uncoded.count;

  const currentMonth = todayYmd().slice(0, 7);
  const thisMonthTotal = useMemo(
    () => round2(db.expenses.filter((e) => e.date.startsWith(currentMonth)).reduce((s, e) => s + e.amount, 0)),
    [db.expenses, currentMonth],
  );

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return allSorted.filter((e) => {
      const isUnc = isUncodedExpense(e);
      if (filter === 'uncoded' && !isUnc) return false;
      if (filter === 'coded' && isUnc) return false;
      if (jobFilter === UNASSIGNED ? e.jobId !== '' : jobFilter && e.jobId !== jobFilter) return false;
      if (codeFilter === UNASSIGNED ? e.costCodeId !== '' : codeFilter && e.costCodeId !== codeFilter) return false;
      if (vendorFilter && e.vendorId !== vendorFilter) return false;
      if (!query) return true;
      const jobName = e.jobId ? L.job.get(e.jobId)?.name ?? '' : 'unassigned needs coding';
      const code = e.costCodeId ? codeMap.get(e.costCodeId) : undefined;
      const codeName = code ? `${code.number} ${code.name}` : 'unassigned needs coding';
      const vendorName = e.vendorId ? L.party.get(e.vendorId)?.name ?? '' : '';
      const hay = [e.date, jobName, codeName, vendorName, e.description, String(e.amount)].join(' ').toLowerCase();
      return hay.includes(query);
    });
  }, [allSorted, filter, jobFilter, codeFilter, vendorFilter, q, L, codeMap]);

  const filteredTotal = useMemo(
    () => round2(filtered.reduce((s, e) => s + e.amount, 0)),
    [filtered],
  );

  // Visible selection subset
  const visibleSelected = useMemo(
    () => filtered.filter((e) => selectedIds.has(e.id)),
    [filtered, selectedIds],
  );
  const allVisibleSelected = filtered.length > 0 && visibleSelected.length === filtered.length;

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const e of filtered) next.delete(e.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const e of filtered) next.add(e.id);
        return next;
      });
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Quick-add handlers
  const quickInput = {
    jobId: quickJobId,
    costCodeId: quickCostCodeId,
    date: quickDate,
    amount: quickAmount,
    vendorId: quickVendorId,
    description: quickDesc,
  };
  const quickWhy = validateExpense(db, quickInput, { allowUncoded: true });

  const handleQuickVendorChange = (nextVendorId: string) => {
    setQuickVendorId(nextVendorId);
    if (nextVendorId && !quickCostCodeId) {
      const suggested = suggestVendorCostCode(db, nextVendorId);
      if (suggested) setQuickCostCodeId(suggested);
    }
  };

  const handleQuickAdd = () => {
    if (quickWhy) {
      setQuickError(quickWhy);
      return;
    }
    setQuickError('');
    update((d) => createExpense(d, quickInput, uid('exp'), { allowUncoded: true }).db);
    setQuickDesc('');
    setQuickAmount('');
    setQuickCostCodeId('');
  };

  const handleQuickKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQuickAdd();
    }
  };

  // Inline row edits
  const inlinePatch = (id: string, patch: { jobId?: string; costCodeId?: string }) => {
    update((d) => updateExpense(d, id, patch, { allowUncoded: true }).db);
  };

  const handleDeleteOne = (e: Expense) => {
    const label = e.description ? `"${e.description}"` : fmtDate(e.date);
    if (!window.confirm(`Delete expense ${label} (${money(e.amount, true)})?`)) return;
    update((d) => deleteExpense(d, e.id).db);
    setSelectedIds((prev) => {
      if (!prev.has(e.id)) return prev;
      const next = new Set(prev);
      next.delete(e.id);
      return next;
    });
  };

  // Bulk actions (single atomic update())
  const selectedActiveIds = useMemo(
    () => new Set(db.expenses.filter((e) => selectedIds.has(e.id)).map((e) => e.id)),
    [db.expenses, selectedIds],
  );

  const handleBulkAssignJob = (nextJobId: string) => {
    if (!nextJobId || selectedActiveIds.size === 0) return;
    const targetJobId = nextJobId === UNASSIGNED ? '' : nextJobId;
    update((d) => ({
      ...d,
      expenses: d.expenses.map((e) => (selectedActiveIds.has(e.id) ? { ...e, jobId: targetJobId } : e)),
    }));
    setBulkJobPick('');
  };

  const handleBulkAssignCostCode = (nextCodeId: string) => {
    if (!nextCodeId || selectedActiveIds.size === 0) return;
    const targetCodeId = nextCodeId === UNASSIGNED ? '' : nextCodeId;
    update((d) => ({
      ...d,
      expenses: d.expenses.map((e) => (selectedActiveIds.has(e.id) ? { ...e, costCodeId: targetCodeId } : e)),
    }));
    setBulkCodePick('');
  };

  const handleBulkDelete = () => {
    if (selectedActiveIds.size === 0) return;
    if (!window.confirm(`Delete ${plural(selectedActiveIds.size, 'selected expense')}?`)) return;
    update((d) => ({
      ...d,
      expenses: d.expenses.filter((e) => !selectedActiveIds.has(e.id)),
    }));
    setSelectedIds(new Set());
  };

  const handleExportCsv = () => {
    downloadCsv(`expenses-${todayYmd()}.csv`, expensesToCsv(filtered, db));
  };

  const toggleUncodedFilter = () => {
    setParam('filter', filter === 'uncoded' ? '' : 'uncoded');
  };

  const pills: { id: FilterMode; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: db.expenses.length },
    { id: 'uncoded', label: 'Needs coding', count: uncoded.count },
    { id: 'coded', label: 'Coded', count: codedCount },
  ];

  const dialogs = (
    <>
      {importOpen && <ExpenseCsvImportDialog onClose={() => setImportOpen(false)} />}
      {editing && <ExpenseDialog expense={editing} allowUncoded onClose={() => setEditing(null)} />}
      {splitting && <SplitExpenseDialog expense={splitting} onClose={() => setSplitting(null)} />}
    </>
  );

  const body = (
      <div className="b-wrap flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Direct spending already paid (card swipes, supply runs, payroll CSVs). For vendor invoices you owe, enter a Bill so you don’t double-count.
        </p>

        <div className="b-summary !mb-0 !grid-cols-1 sm:!grid-cols-3">
          <Stat
            label="Needs coding"
            value={money(uncoded.total, uncoded.total % 1 !== 0)}
            tone={uncoded.count > 0 ? 'warn' : undefined}
            sub={
              uncoded.count > 0
                ? `${plural(uncoded.count, 'expense')} · ${filter === 'uncoded' ? 'click to show all' : 'click to review'}`
                : '0 expenses waiting'
            }
            onClick={toggleUncodedFilter}
          />
          <Stat
            label="Filtered total"
            value={money(filteredTotal, filteredTotal % 1 !== 0)}
            sub={plural(filtered.length, 'expense')}
          />
          <Stat
            label="This month"
            value={money(thisMonthTotal, thisMonthTotal % 1 !== 0)}
            sub={currentMonth}
          />
        </div>

        <div className="toolbar b-toolbar !pb-0 flex-wrap gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Coding status filter">
            {pills.map((p) => {
              const active = filter === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setParam('filter', p.id === 'all' ? '' : p.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : p.id === 'uncoded' && p.count > 0
                        ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300'
                        : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  <span>{p.label}</span>
                  <span className={cn('tabular-nums text-[11px]', active ? 'text-primary-foreground/80' : 'opacity-80')}>
                    ({p.count})
                  </span>
                </button>
              );
            })}
          </div>

          <select
            className="btn select-btn"
            value={jobFilter}
            onChange={(e) => setParam('job', e.target.value)}
            aria-label="Job filter"
          >
            <option value="">All jobs</option>
            <option value={UNASSIGNED}>Unassigned</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>{j.name}</option>
            ))}
          </select>

          <select
            className="btn select-btn"
            value={codeFilter}
            onChange={(e) => setParam('code', e.target.value)}
            aria-label="Cost code filter"
          >
            <option value="">All cost codes</option>
            <option value={UNASSIGNED}>Unassigned</option>
            {costCodes.map((c) => (
              <option key={c.id} value={c.id}>{c.number} {c.name}</option>
            ))}
          </select>

          <select
            className="btn select-btn"
            value={vendorFilter}
            onChange={(e) => setParam('vendor', e.target.value)}
            aria-label="Vendor filter"
          >
            <option value="">All vendors</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>

          <SearchInput compact value={q} onChange={(v) => setParam('q', v)} placeholder="Search expenses" />
          {embedded && (
            <>
              <span className="grow" />
              <Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(true)}>
                <Upload className="size-3.5" /> Import CSV
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleExportCsv} disabled={filtered.length === 0}>
                <Download className="size-3.5" /> Export CSV
              </Button>
            </>
          )}
        </div>

        {selectedActiveIds.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
            <span className="font-semibold text-foreground">{selectedActiveIds.size} selected</span>
            <select
              aria-label="Bulk assign job"
              className="rounded border border-input bg-background px-2 py-1 text-xs"
              value={bulkJobPick}
              onChange={(e) => {
                setBulkJobPick(e.target.value);
                handleBulkAssignJob(e.target.value);
              }}
            >
              <option value="">Assign Job…</option>
              <option value={UNASSIGNED}>Unassigned</option>
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>{j.name}</option>
              ))}
            </select>
            <select
              aria-label="Bulk assign cost code"
              className="rounded border border-input bg-background px-2 py-1 text-xs"
              value={bulkCodePick}
              onChange={(e) => {
                setBulkCodePick(e.target.value);
                handleBulkAssignCostCode(e.target.value);
              }}
            >
              <option value="">Assign Cost code…</option>
              <option value={UNASSIGNED}>Unassigned</option>
              {costCodes.map((c) => (
                <option key={c.id} value={c.id}>{c.number} {c.name}</option>
              ))}
            </select>
            <Button type="button" size="sm" variant="destructive" className="h-7 text-xs" onClick={handleBulkDelete}>
              <Trash2 className="size-3.5" /> Delete
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto h-7 text-xs"
              onClick={() => setSelectedIds(new Set())}
            >
              Clear selection
            </Button>
          </div>
        )}

        {quickError && <p className="form-warn">{quickError}</p>}

        <div className="table-wrap">
          <table className="grid-table bt-table">
            <thead>
              <tr>
                <th className="w-9 text-center">
                  <input
                    type="checkbox"
                    aria-label="Select all expenses"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                    disabled={filtered.length === 0}
                  />
                </th>
                <th>Date</th>
                <th>Job</th>
                <th>Cost code</th>
                <th>Vendor</th>
                <th>Description</th>
                <th className="num">Amount</th>
                <th className="w-32 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {/* Pinned Quick-Add Row */}
              <tr className="bg-muted/35" onKeyDown={handleQuickKeyDown}>
                <td className="text-center">
                  <Plus className="mx-auto size-4 text-muted-foreground" aria-hidden="true" />
                </td>
                <td>
                  <input
                    type="date"
                    aria-label="Quick add date"
                    value={quickDate}
                    onChange={(e) => setQuickDate(e.target.value)}
                    className="w-32 rounded border border-input bg-background px-2 py-1 text-xs"
                  />
                </td>
                <td>
                  <select
                    aria-label="Quick add job"
                    value={quickJobId}
                    onChange={(e) => setQuickJobId(e.target.value)}
                    className="w-full min-w-32 max-w-44 rounded border border-input bg-background px-2 py-1 text-xs"
                  >
                    <option value="">Unassigned</option>
                    {jobs.map((j) => (
                      <option key={j.id} value={j.id}>{j.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label="Quick add cost code"
                    value={quickCostCodeId}
                    onChange={(e) => setQuickCostCodeId(e.target.value)}
                    className="w-full min-w-36 max-w-48 rounded border border-input bg-background px-2 py-1 text-xs"
                  >
                    <option value="">Unassigned</option>
                    {costCodes.map((c) => (
                      <option key={c.id} value={c.id}>{c.number} {c.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label="Quick add vendor"
                    value={quickVendorId}
                    onChange={(e) => handleQuickVendorChange(e.target.value)}
                    className="w-full min-w-32 max-w-44 rounded border border-input bg-background px-2 py-1 text-xs"
                  >
                    <option value="">No vendor</option>
                    {quickAddVendors.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}{isPreferredVendor(v) ? ' ★' : ''}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label="Quick add description"
                    value={quickDesc}
                    onChange={(e) => setQuickDesc(e.target.value)}
                    placeholder="Quick add expense…"
                    className="w-full min-w-36 rounded border border-input bg-background px-2 py-1 text-xs"
                  />
                </td>
                <td className="num">
                  <input
                    inputMode="decimal"
                    aria-label="Quick add amount"
                    value={quickAmount}
                    onChange={(e) => setQuickAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-24 rounded border border-input bg-background px-2 py-1 text-right text-xs tabular-nums"
                  />
                </td>
                <td className="text-right whitespace-nowrap">
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-3 text-xs"
                    disabled={Boolean(quickWhy)}
                    onClick={handleQuickAdd}
                  >
                    Add
                  </Button>
                </td>
              </tr>

              {filtered.map((e) => {
                const uncodedRow = isUncodedExpense(e);
                const vendorName = e.vendorId ? L.party.get(e.vendorId)?.name : '';
                const label = e.description || fmtDate(e.date);
                return (
                  <tr key={e.id} className={cn(uncodedRow && 'bg-amber-500/5')}>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label={`Select expense ${label}`}
                        checked={selectedIds.has(e.id)}
                        onChange={() => toggleOne(e.id)}
                      />
                    </td>
                    <td className="whitespace-nowrap">
                      <div>{fmtDate(e.date)}</div>
                      {uncodedRow && (
                        <Badge variant="outline" className="tint mt-0.5 text-[10px]" style={tint(STATUS_TONE.pending)}>
                          Needs coding
                        </Badge>
                      )}
                    </td>
                    <td>
                      <select
                        aria-label={`Job for ${label}`}
                        value={e.jobId}
                        onChange={(ev) => inlinePatch(e.id, { jobId: ev.target.value })}
                        className={cn(
                          'w-full min-w-32 max-w-44 rounded border bg-background px-2 py-1 text-xs',
                          !e.jobId ? 'border-amber-500/60 text-amber-700 dark:text-amber-300' : 'border-input',
                        )}
                      >
                        <option value="">Unassigned</option>
                        {e.jobId && !jobs.some((j) => j.id === e.jobId) && L.job.get(e.jobId) && (
                          <option value={e.jobId}>{L.job.get(e.jobId)!.name} (Closed)</option>
                        )}
                        {jobs.map((j) => (
                          <option key={j.id} value={j.id}>{j.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        aria-label={`Cost code for ${label}`}
                        value={e.costCodeId}
                        onChange={(ev) => inlinePatch(e.id, { costCodeId: ev.target.value })}
                        className={cn(
                          'w-full min-w-36 max-w-48 rounded border bg-background px-2 py-1 text-xs',
                          !e.costCodeId ? 'border-amber-500/60 text-amber-700 dark:text-amber-300' : 'border-input',
                        )}
                      >
                        <option value="">Unassigned</option>
                        {costCodes.map((c) => (
                          <option key={c.id} value={c.id}>{c.number} {c.name}</option>
                        ))}
                      </select>
                    </td>
                    <td className="bt-wrap">{vendorName || <span className="muted">—</span>}</td>
                    <td className="bt-wrap">{e.description || <span className="muted">—</span>}</td>
                    <td className="num font-medium tabular-nums whitespace-nowrap">{money(e.amount, true)}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                          aria-label={`Split ${label}`}
                          onClick={() => setSplitting(e)}
                        >
                          <Split className="size-3.5" /> Split
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground"
                          aria-label={`Edit ${label}`}
                          onClick={() => setEditing(e)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${label}`}
                          onClick={() => handleDeleteOne(e)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="wt-empty">
              {filter === 'uncoded'
                ? 'All expenses are coded.'
                : 'No expenses match the current filters.'}
            </div>
          )}
        </div>
      </div>
  );

  if (embedded) {
    return (
      <>
        {body}
        {dialogs}
      </>
    );
  }

  return (
    <Page
      title="Expenses"
      plain
      actions={
        <>
          <Button type="button" variant="outline" onClick={() => setImportOpen(true)}>
            <Upload className="size-4" /> Import CSV
          </Button>
          <Button type="button" variant="outline" onClick={handleExportCsv} disabled={filtered.length === 0}>
            <Download className="size-4" /> Export CSV
          </Button>
        </>
      }
      after={dialogs}
    >
      {body}
    </Page>
  );
}
