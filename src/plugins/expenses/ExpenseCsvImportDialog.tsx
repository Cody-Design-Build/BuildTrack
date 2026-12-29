// Bulk CSV import dialog for direct costs (expenses).
// Supports file upload and direct CSV paste, auto-mapped columns, per-row cost code overrides,
// duplicate skipping, sign flipping, and a single atomic store update for clean Undo.
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Upload, X } from 'lucide-react';
import { Modal, Field } from '../../components/Page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { STATUS_TONE, tint } from '../../colors';
import { useStore } from '../../store';
import { isJobActive, isJobOpen } from '../../jobs';
import { fmtDate, money, plural } from '../../model';
import { sortCostCodes } from '../../core/money-in/cost-codes';
import {
  buildImportedExpenses,
  planExpenseCsvImport,
  type ExpenseCsvMapping,
  type PlannedExpenseStatus,
} from './csv-import';

const STATUS_META: Record<PlannedExpenseStatus, { label: string; tone: string }> = {
  ready: { label: 'Ready', tone: STATUS_TONE.done },
  duplicate: { label: 'Duplicate', tone: STATUS_TONE.void },
  bill_payment_match: { label: 'Matches bill', tone: STATUS_TONE.alert },
  unmapped: { label: 'Unmapped', tone: STATUS_TONE.pending },
  error: { label: 'Error', tone: STATUS_TONE.alert },
};

const MAPPING_FIELDS: { key: keyof ExpenseCsvMapping; label: string; companyWideOnly?: boolean }[] = [
  { key: 'date', label: 'Date column' },
  { key: 'amount', label: 'Amount column' },
  { key: 'description', label: 'Description column' },
  { key: 'costCode', label: 'Cost code column' },
  { key: 'vendor', label: 'Vendor column' },
  { key: 'job', label: 'Job column', companyWideOnly: true },
];

export function ExpenseCsvImportDialog({
  jobId: presetJobId = '',
  lockJob = false,
  onClose,
}: {
  jobId?: string;
  lockJob?: boolean;
  onClose: () => void;
}) {
  const { db, update } = useStore();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState('');
  const [jobId, setJobId] = useState(presetJobId);
  const [defaultCostCodeId, setDefaultCostCodeId] = useState('');
  const [flipSign, setFlipSign] = useState(false);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [allowUncoded, setAllowUncoded] = useState(!lockJob && !presetJobId);
  const [mappingOverrides, setMappingOverrides] = useState<Partial<ExpenseCsvMapping>>({});
  const [rowCostCodeOverrides, setRowCostCodeOverrides] = useState<Record<number, string>>({});
  const [rowJobOverrides, setRowJobOverrides] = useState<Record<number, string>>({});

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === presetJobId || j.id === jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, presetJobId, jobId],
  );
  const costCodes = useMemo(() => sortCostCodes(db.costCodes), [db.costCodes]);
  const accountMap = useMemo(() => new Map(db.accounts.map((a) => [a.id, a.name] as const)), [db.accounts]);
  const lockedJobName = useMemo(
    () => (lockJob ? db.jobs.find((j) => j.id === presetJobId)?.name ?? '' : ''),
    [db.jobs, lockJob, presetJobId],
  );

  const plan = useMemo(
    () =>
      planExpenseCsvImport(db, csvText, {
        jobId: lockJob ? presetJobId : jobId,
        lockJob,
        defaultCostCodeId,
        flipSign,
        skipDuplicates,
        allowUncoded: lockJob ? false : allowUncoded,
        mapping: mappingOverrides,
        rowCostCodeOverrides,
        rowJobOverrides,
      }),
    [
      db,
      csvText,
      lockJob,
      presetJobId,
      jobId,
      defaultCostCodeId,
      flipSign,
      skipDuplicates,
      allowUncoded,
      mappingOverrides,
      rowCostCodeOverrides,
      rowJobOverrides,
    ],
  );

  const applyNewCsvText = (text: string, sourceName = '') => {
    setCsvText(text);
    setFileName(sourceName);
    setFileError('');
    setMappingOverrides({});
    setRowCostCodeOverrides({});
    setRowJobOverrides({});
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      applyNewCsvText(text, file.name);
    } catch {
      setFileError(`Could not read "${file.name}".`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleMappingChange = (field: keyof ExpenseCsvMapping, rawValue: string) => {
    setMappingOverrides((prev) => ({
      ...prev,
      [field]: rawValue === '' ? null : Number(rawValue),
    }));
  };

  const handleImport = () => {
    if (plan.validCount === 0) return;
    update((d) => buildImportedExpenses(d, plan).db);
    onClose();
  };

  const visibleMappingFields = MAPPING_FIELDS.filter((f) => !f.companyWideOnly || !lockJob);

  return (
    <Modal
      title={lockedJobName ? `Import direct costs · ${lockedJobName}` : 'Import direct costs (CSV)'}
      wide
      onClose={onClose}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Upload CSV file"
        />
        <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
          <Upload className="size-3.5" /> Choose CSV file
        </Button>
        {fileName && <span className="text-xs text-muted-foreground">{fileName}</span>}
        {csvText && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground"
            onClick={() => applyNewCsvText('')}
          >
            <X className="size-3.5" /> Clear
          </Button>
        )}
      </div>
      {fileError && <p className="form-warn">{fileError}</p>}

      <Field label="Paste CSV">
        <textarea
          rows={4}
          value={csvText}
          onChange={(e) => applyNewCsvText(e.target.value)}
          placeholder={'Date,Description,Cost Code,Vendor,Amount\n2026-12-09,"Copper fittings, valves",09 - Plumbing,Valley Plumbing Supply,145.50'}
          className="font-mono text-xs"
        />
      </Field>

      {!lockJob && (
        <Field label="Target job">
          <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
            <option value="">Use Job column (or pick a fallback job)…</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>{j.name}</option>
            ))}
          </select>
        </Field>
      )}

      {plan.headers.length > 0 && (
        <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Column mapping
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {visibleMappingFields.map((f) => {
              const current = plan.mapping[f.key];
              return (
                <Field key={f.key} label={f.label}>
                  <select
                    value={current === null ? '' : String(current)}
                    onChange={(e) => handleMappingChange(f.key, e.target.value)}
                  >
                    <option value="">Not mapped</option>
                    {plan.headers.map((h, i) => (
                      <option key={i} value={String(i)}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end">
        <Field label="Default cost code">
          <select value={defaultCostCodeId} onChange={(e) => setDefaultCostCodeId(e.target.value)}>
            <option value="">None (highlight unmapped rows)</option>
            {costCodes.map((c) => (
              <option key={c.id} value={c.id}>{c.number} {c.name}</option>
            ))}
          </select>
        </Field>
        <div className="flex flex-col gap-1.5 pb-1">
          <label className="check">
            <input
              type="checkbox"
              checked={skipDuplicates}
              onChange={(e) => setSkipDuplicates(e.target.checked)}
            />
            <span>Skip duplicates</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={flipSign}
              onChange={(e) => setFlipSign(e.target.checked)}
            />
            <span>Flip signs (negative = cost)</span>
          </label>
          {!lockJob && (
            <label className="check">
              <input
                type="checkbox"
                checked={allowUncoded}
                onChange={(e) => setAllowUncoded(e.target.checked)}
              />
              <span>Allow uncoded rows (send to Needs coding)</span>
            </label>
          )}
        </div>
      </div>

      {plan.rows.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
            <Badge variant="outline" className="tint" style={tint(STATUS_TONE.done)}>
              Ready: {plan.validCount}
            </Badge>
            <Badge variant="outline" className="tint" style={tint(STATUS_TONE.pending)}>
              Unmapped: {plan.unmappedCount}
            </Badge>
            <Badge variant="outline" className="tint" style={tint(STATUS_TONE.void)}>
              Duplicates: {plan.duplicateCount}
            </Badge>
            {plan.billPaymentMatchCount > 0 && (
              <Badge variant="outline" className="tint" style={tint(STATUS_TONE.alert)}>
                Matches bill: {plan.billPaymentMatchCount}
              </Badge>
            )}
            <Badge variant="outline" className="tint" style={tint(STATUS_TONE.alert)}>
              Errors: {plan.errorCount}
            </Badge>
            <span className="ml-auto font-medium tabular-nums text-foreground">
              Total ready: {money(plan.totalAmount, true)}
            </span>
          </div>

          <div className="table-wrap max-h-72 overflow-y-auto">
            <table className="grid-table bt-table text-xs">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Date</th>
                  {!lockJob && <th>Job</th>}
                  <th>Cost code</th>
                  <th>Description</th>
                  <th>Vendor</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((row) => {
                  const meta = STATUS_META[row.status];
                  const vendorName = row.vendorId ? accountMap.get(row.vendorId) : '';
                  return (
                    <tr key={row.rowIndex}>
                      <td className="align-top whitespace-nowrap">
                        <Badge variant="outline" className="tint" style={tint(meta.tone)}>
                          {meta.label}
                        </Badge>
                        {(row.status === 'error' || row.status === 'bill_payment_match') && row.error && (
                          <div className="mt-1 max-w-48 whitespace-normal text-[11px] text-destructive">
                            {row.error}
                          </div>
                        )}
                      </td>
                      <td className="align-top whitespace-nowrap">
                        {row.date ? fmtDate(row.date) : row.rawDate || <span className="muted">—</span>}
                      </td>
                      {!lockJob && (
                        <td className="align-top">
                          <select
                            aria-label={`Job for row ${row.rowIndex}`}
                            value={row.jobId}
                            disabled={row.status === 'duplicate' || row.status === 'bill_payment_match'}
                            onChange={(e) =>
                              setRowJobOverrides((prev) => ({ ...prev, [row.rowIndex]: e.target.value }))
                            }
                            className="max-w-40 rounded border border-input bg-background px-1.5 py-1 text-xs disabled:opacity-50"
                          >
                            <option value="">{allowUncoded ? 'Unassigned (Needs coding)' : 'Choose job…'}</option>
                            {jobs.map((j) => (
                              <option key={j.id} value={j.id}>{j.name}</option>
                            ))}
                          </select>
                        </td>
                      )}
                      <td className="align-top">
                        <select
                          aria-label={`Cost code for row ${row.rowIndex}`}
                          value={row.costCodeId}
                          disabled={row.status === 'duplicate' || row.status === 'bill_payment_match'}
                          onChange={(e) =>
                            setRowCostCodeOverrides((prev) => ({ ...prev, [row.rowIndex]: e.target.value }))
                          }
                          className="max-w-44 rounded border border-input bg-background px-1.5 py-1 text-xs disabled:opacity-50"
                        >
                          <option value="">{allowUncoded && !lockJob ? 'Unassigned (Needs coding)' : 'Unmapped…'}</option>
                          {costCodes.map((c) => (
                            <option key={c.id} value={c.id}>{c.number} {c.name}</option>
                          ))}
                        </select>
                        {row.unmappedCode && row.rawCostCode && (
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            CSV: {row.rawCostCode}
                          </div>
                        )}
                      </td>
                      <td className="align-top bt-wrap">
                        {row.description || <span className="muted">—</span>}
                      </td>
                      <td className="align-top bt-wrap">
                        {vendorName ? (
                          vendorName
                        ) : row.rawVendor ? (
                          <span className="text-muted-foreground" title="No matching account in BuildTrack">
                            {row.rawVendor}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="align-top num font-medium tabular-nums whitespace-nowrap">
                        {row.amount !== null ? money(row.amount, true) : row.rawAmount || <span className="muted">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {csvText.trim() !== '' && plan.rows.length === 0 && (
        <p className="form-note small">
          Paste a header row followed by at least one data row to preview costs.
        </p>
      )}

      <div className="row-end">
        <span className="text-xs text-muted-foreground">
          {plan.unmappedCount > 0
            ? `${plural(plan.unmappedCount, 'unmapped row')} will be skipped until a cost code is chosen.`
            : plan.validCount > 0
              ? `Imports in one step (Undo reverses the batch).`
              : ''}
        </span>
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={handleImport} disabled={plan.validCount === 0}>
          Import {plural(plan.validCount, 'cost')}
        </Button>
      </div>
    </Modal>
  );
}

/** Company-wide CSV import dialog registered on the Money page's "+ New" menu. */
export function MoneyImportExpensesDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  return <ExpenseCsvImportDialog jobId={jobId} onClose={onClose} />;
}
