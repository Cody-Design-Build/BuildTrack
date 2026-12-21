// Manual direct cost entry UI: Job Costs section + add/edit dialog + Money page New action.
import { useMemo, useState } from 'react';
import { Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { Modal } from '../../components/Page';
import { Actions, Field } from '../../components/Forms';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, isVendor, money, plural, todayYmd } from '../../model';
import { isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import type { Job } from '../../data';
import { isJobActive, isJobOpen } from '../../jobs';
import type { Expense } from '../../core/money-out/types';
import { sortCostCodes } from '../../core/money-in/cost-codes';
import { createExpense, deleteExpense, sortExpensesByDate, updateExpense, validateExpense } from './expenses';
import { ExpenseCsvImportDialog } from './ExpenseCsvImportDialog';

export function ExpenseDialog({
  expense,
  jobId: presetJobId = '',
  allowUncoded = false,
  onClose,
}: {
  expense?: Expense;
  jobId?: string;
  allowUncoded?: boolean;
  onClose: () => void;
}) {
  const { db, update } = useStore();
  const L = useLookups();
  const fixedJob = !allowUncoded && !!(presetJobId || expense);

  const [jobId, setJobId] = useState(expense?.jobId ?? presetJobId);
  const [date, setDate] = useState(expense?.date ?? todayYmd());
  const [costCodeId, setCostCodeId] = useState(expense?.costCodeId ?? '');
  const [amount, setAmount] = useState(expense ? String(expense.amount) : '');
  const [description, setDescription] = useState(expense?.description ?? '');
  const [vendorId, setVendorId] = useState(expense?.vendorId ?? '');

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobId],
  );
  const costCodes = useMemo(() => sortCostCodes(db.costCodes), [db.costCodes]);
  const onJob = useMemo(() => new Set((L.linksByJob.get(jobId) ?? []).map((l) => l.partyId)), [L, jobId]);
  const vendors = useMemo(
    () =>
      db.accounts
        .filter((a) => isVendor(a) && (!isDoNotUseVendor(a) || a.id === vendorId))
        .sort(
          (a, b) =>
            Number(onJob.has(b.id)) - Number(onJob.has(a.id)) ||
            Number(isPreferredVendor(b)) - Number(isPreferredVendor(a)) ||
            a.name.localeCompare(b.name),
        ),
    [db.accounts, onJob, vendorId],
  );
  const missingCurrentVendor = vendorId && !vendors.some((v) => v.id === vendorId) ? L.party.get(vendorId) : undefined;

  const input = {
    jobId,
    costCodeId,
    date,
    amount,
    vendorId,
    description,
    budgetLineId: expense?.budgetLineId,
  };
  const why = validateExpense(db, input, { allowUncoded });

  const save = () => {
    if (why) return;
    if (expense) {
      update((d) =>
        updateExpense(
          d,
          expense.id,
          { ...(allowUncoded ? { jobId } : {}), costCodeId, date, amount, vendorId, description },
          { allowUncoded },
        ).db,
      );
    } else {
      update((d) => createExpense(d, input, undefined, { allowUncoded }).db);
    }
    onClose();
  };

  const remove = expense
    ? () => {
        const label = expense.description ? `"${expense.description}"` : fmtDate(expense.date);
        if (!window.confirm(`Delete direct cost ${label} (${money(expense.amount, true)})?`)) return;
        update((d) => deleteExpense(d, expense.id).db);
        onClose();
      }
    : undefined;

  return (
    <Modal title={expense ? 'Edit direct cost' : 'Add direct cost'} onClose={onClose}>
      {!fixedJob && (
        <Field label="Job">
          <select value={jobId} onChange={(e) => setJobId(e.target.value)} autoFocus>
            <option value="">{allowUncoded ? 'Unassigned (Needs coding)' : 'Choose a job…'}</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>{j.name}</option>
            ))}
          </select>
        </Field>
      )}
      <div className="field-row">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Amount ($)">
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            autoFocus={fixedJob}
          />
        </Field>
      </div>
      <Field label="Cost code">
        <select value={costCodeId} onChange={(e) => setCostCodeId(e.target.value)}>
          <option value="">{allowUncoded ? 'Unassigned (Needs coding)' : 'Choose a cost code…'}</option>
          {costCodes.map((c) => (
            <option key={c.id} value={c.id}>{c.number} {c.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Description">
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. Hardware run, dump fee, casual labor"
        />
      </Field>
      <Field label="Vendor (optional)">
        <select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
          <option value="">No vendor</option>
          {missingCurrentVendor && <option value={vendorId}>{missingCurrentVendor.name}</option>}
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}{isPreferredVendor(v) ? ' ★' : isDoNotUseVendor(v) ? ' (Do Not Use)' : ''}{v.trade ? ` · ${v.trade}` : ''}{onJob.has(v.id) ? ' (on this job)' : ''}
            </option>
          ))}
        </select>
      </Field>
      {amount.trim() && why && <p className="form-warn">{why}</p>}
      <Actions onClose={onClose} onSave={save} canSave={!why} onDelete={remove} />
    </Modal>
  );
}

/** Direct costs section rendered below Budget vs Actual inside a job's Costs tab. */
export function JobExpenses({ job }: { job: Job }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [dialog, setDialog] = useState<'new' | Expense | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const codeMap = useMemo(() => new Map(db.costCodes.map((c) => [c.id, c] as const)), [db.costCodes]);
  const expenses = useMemo(
    () => sortExpensesByDate(db.expenses.filter((e) => e.jobId === job.id)),
    [db.expenses, job.id],
  );
  const total = useMemo(() => expenses.reduce((s, e) => s + e.amount, 0), [expenses]);

  const handleDelete = (e: Expense) => {
    const label = e.description ? `"${e.description}"` : fmtDate(e.date);
    if (!window.confirm(`Delete direct cost ${label} (${money(e.amount, true)})?`)) return;
    update((d) => deleteExpense(d, e.id).db);
  };

  return (
    <section>
      <div className="toolbar b-toolbar flex-wrap">
        <h2 className="text-base font-semibold">Direct costs</h2>
        <span className="muted small-text">
          {expenses.length > 0
            ? `${plural(expenses.length, 'cost')} · ${money(total, true)}`
            : 'Receipts, labor, and materials recorded outside vendor bills'}
        </span>
        <span className="grow" />
        <button type="button" className="btn" onClick={() => setImportOpen(true)}>
          <Upload size={14} /> Import CSV
        </button>
        <button type="button" className="btn primary" onClick={() => setDialog('new')}>
          <Plus size={14} /> Add cost
        </button>
      </div>

      {expenses.length === 0 ? (
        <div className="card b-empty">
          <p>No direct costs recorded on this job yet. Click Add cost to record a receipt, labor charge, or material purchase.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="grid-table bt-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Cost code</th>
                <th>Description</th>
                <th>Vendor</th>
                <th className="num">Amount</th>
                <th className="w-20" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {expenses.map((e) => {
                const code = codeMap.get(e.costCodeId);
                const vendor = e.vendorId ? L.party.get(e.vendorId)?.name : '';
                const label = e.description || fmtDate(e.date);
                return (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap">{fmtDate(e.date)}</td>
                    <td className="whitespace-nowrap">
                      {code ? (
                        <>
                          <span className="text-muted-foreground">{code.number}</span> {code.name}
                        </>
                      ) : (
                        <span className="muted">No cost code</span>
                      )}
                    </td>
                    <td className="bt-wrap">{e.description || <span className="muted">—</span>}</td>
                    <td className="bt-wrap">{vendor || <span className="muted">—</span>}</td>
                    <td className="num font-medium tabular-nums">{money(e.amount, true)}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground"
                          aria-label={`Edit direct cost ${label}`}
                          onClick={() => setDialog(e)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete direct cost ${label}`}
                          onClick={() => handleDelete(e)}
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
        </div>
      )}

      {dialog && (
        <ExpenseDialog
          jobId={job.id}
          expense={dialog === 'new' ? undefined : dialog}
          onClose={() => setDialog(null)}
        />
      )}
      {importOpen && (
        <ExpenseCsvImportDialog
          jobId={job.id}
          lockJob
          onClose={() => setImportOpen(false)}
        />
      )}
    </section>
  );
}

/** Dialog registered on the Money page's "+ New" menu. */
export function NewExpenseDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  return <ExpenseDialog jobId={jobId} onClose={onClose} />;
}
