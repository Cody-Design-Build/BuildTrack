// Recording and listing payments: money received against customer invoices, and money paid
// out against vendor bills. Both use the same records, form and table; the plugin passes its
// `Payable` (src/core/payable.ts) saying how its documents take payments.
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Paperclip, Trash2, Upload, X } from 'lucide-react';
import { Modal } from './Layout';
import { Field } from './Forms';
import { Button } from '@/components/ui/button';
import { useStore } from '../store';
import { useLookups } from '../lookups';
import { jobHref } from '../urls';
import { fmtDate, money, todayYmd, uid } from '../model';
import { PAYMENT_METHODS, type Payment, type PaymentMethod, type StoredFile } from '../data';
import {
  deletePayablePayment,
  payableMoney,
  recordPayablePayment,
  setPaymentReceipt,
  type Payable,
  type PayableDoc,
} from '../core/payable';
import { fileSize, getFile, MAX_FILE_BYTES, MISSING_FILE, putFile } from '../files';

async function uploadStoredFile(file: File): Promise<StoredFile> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`${file.name} is ${fileSize(file.size)}, which exceeds the ${fileSize(MAX_FILE_BYTES)} limit.`);
  }
  const fileId = uid('file');
  await putFile(fileId, file);
  return {
    fileId,
    name: file.name,
    type: file.type || 'application/octet-stream',
    size: file.size,
    uploaded: new Date().toISOString(),
  };
}

async function openStoredFile(file: StoredFile): Promise<string | null> {
  const blob = await getFile(file.fileId);
  if (!blob) return `${file.name} ${MISSING_FILE}`;
  const url = URL.createObjectURL(blob);
  const link = Object.assign(window.document.createElement('a'), {
    href: url,
    target: '_blank',
    rel: 'noopener',
    hidden: true,
  });
  if (!file.type.startsWith('image/') && file.type !== 'application/pdf') {
    link.download = file.name;
  }
  window.document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}

/**
 * When money moved, for a list row: "Nov 24, 2026", or "2 payments · last Nov 24, 2026".
 * Shared so anything paid in installments (invoices and bills) reads the same.
 */
export function PaidOn({ count, last }: { count: number; last: string }) {
  if (!count) return null;
  return <div className="text-xs text-muted-foreground">{count > 1 ? `${count} payments · last ` : ''}{fmtDate(last)}</div>;
}

/**
 * Dialog for a payment against one document: money received on a sent invoice, or money paid
 * on an open bill. Defaults to the full balance.
 */
export function PaymentForm<T extends PayableDoc>({ kind, doc, onClose }: { kind: Payable<T>; doc: T; onClose: () => void }) {
  const { db, update } = useStore();
  const out = kind.outgoing; // paying a vendor rather than being paid
  const { amount: total, paid, balance } = payableMoney(kind, db, doc);
  const [date, setDate] = useState(todayYmd());
  const [amount, setAmount] = useState(balance > 0 ? balance.toFixed(2) : '');
  const [method, setMethod] = useState<PaymentMethod>('Check');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [receipt, setReceipt] = useState<StoredFile | undefined>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const n = Number(amount);
  const valid = n > 0 && !!date && !uploading;
  const over = valid && n > balance + 0.005;

  const handleReceiptPick = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadError('');
    try {
      const stored = await uploadStoredFile(file);
      setReceipt(stored);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not attach receipt.');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const save = () => {
    if (!valid) return;
    const p = {
      date,
      amount: n,
      method,
      reference: reference.trim(),
      notes: notes.trim(),
      ...(receipt ? { receipt } : {}),
    };
    update((d) => recordPayablePayment(kind, d, { ...p, [kind.link]: doc.id }));
    onClose();
  };

  return (
    <Modal title={`${out ? 'Pay' : 'Record payment'} · ${kind.label(doc)}`} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/60 p-3 text-sm">
        <div><div className="text-xs text-muted-foreground">{out ? 'Bill' : 'Invoice'}</div><b className="tabular-nums">{money(total, true)}</b></div>
        <div><div className="text-xs text-muted-foreground">Paid so far</div><b className="tabular-nums">{money(paid, true)}</b></div>
        <div><div className="text-xs text-muted-foreground">{out ? 'We owe' : 'Balance due'}</div><b className="tabular-nums">{money(balance, true)}</b></div>
      </div>
      <div className="field-row">
        <Field label={out ? 'Amount paid' : 'Amount received'}>
          <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </Field>
        <Field label={out ? 'Date paid' : 'Date received'}>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      {over && (
        <p className="-mt-2 text-xs text-destructive">
          That's {money(n - balance, true)} more than {out ? 'we owe' : 'the balance due'}. The {out ? 'bill' : 'invoice'} will show a credit.
        </p>
      )}
      <div className="field-row">
        <Field label="Method">
          <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
        <Field label={method === 'Check' ? 'Check number' : 'Reference'}>
          <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={method === 'Check' ? 'e.g. 1048' : 'Transaction or confirmation number'} />
        </Field>
      </div>
      <Field label="Notes">
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Receipt / lien waiver (optional)</span>
        <input
          ref={fileInput}
          type="file"
          accept=".pdf,image/*"
          className="hidden"
          onChange={(e) => void handleReceiptPick(e.target.files?.[0])}
        />
        {receipt ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs">
            <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{receipt.name}</span>
            <span className="shrink-0 text-muted-foreground">{fileSize(receipt.size)}</span>
            <button
              type="button"
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Remove receipt"
              onClick={() => setReceipt(undefined)}
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={uploading}
              onClick={() => fileInput.current?.click()}
            >
              {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              {uploading ? 'Attaching…' : 'Attach receipt / lien waiver'}
            </Button>
          </div>
        )}
        {uploadError && <p role="alert" className="text-xs text-destructive">{uploadError}</p>}
      </div>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" onClick={save} disabled={!valid}>{out ? 'Pay' : 'Record'} {valid ? money(n, true) : 'payment'}</Button>
      </div>
    </Modal>
  );
}

/** Payments on one kind of document. With showDoc, each row links to the document it was for. */
export function PaymentsTable<T extends PayableDoc>({ kind, payments, showDoc, showJob, empty = 'No payments recorded yet.' }: { kind: Payable<T>; payments: Payment[]; showDoc?: boolean; showJob?: boolean; empty?: string }) {
  const { db, update } = useStore();
  const L = useLookups();
  const docs = db[kind.collection] as unknown as T[];
  const [problem, setProblem] = useState('');
  const [attachingId, setAttachingId] = useState<string | null>(null);
  const [targetPaymentId, setTargetPaymentId] = useState<string | null>(null);
  const rowFileInput = useRef<HTMLInputElement>(null);

  const remove = (p: Payment) => {
    const what = kind.noun;
    const back = kind.open.toLowerCase();
    if (!window.confirm(`Remove the ${money(p.amount, true)} payment from ${fmtDate(p.date)}? If it had paid the ${what} off, the ${what} goes back to ${back}.`)) return;
    update((d) => deletePayablePayment(kind, d, p.id));
  };

  const openReceipt = async (file: StoredFile) => {
    setProblem('');
    const err = await openStoredFile(file);
    if (err) setProblem(err);
  };

  const startAttach = (paymentId: string) => {
    setProblem('');
    setTargetPaymentId(paymentId);
    rowFileInput.current?.click();
  };

  const handleRowFile = async (file: File | undefined) => {
    const paymentId = targetPaymentId;
    setTargetPaymentId(null);
    if (rowFileInput.current) rowFileInput.current.value = '';
    if (!file || !paymentId) return;
    setAttachingId(paymentId);
    setProblem('');
    try {
      const stored = await uploadStoredFile(file);
      update((d) => setPaymentReceipt(d, paymentId, stored));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not attach receipt.');
    } finally {
      setAttachingId(null);
    }
  };

  const clearReceipt = (p: Payment) => {
    if (!p.receipt) return;
    if (!window.confirm(`Remove receipt ${p.receipt.name} from this payment?`)) return;
    update((d) => setPaymentReceipt(d, p.id, undefined));
  };

  if (payments.length === 0) return <div className="wt-empty">{empty}</div>;
  return (
    <div className="flex flex-col gap-2">
      <input
        ref={rowFileInput}
        type="file"
        accept=".pdf,image/*"
        className="hidden"
        onChange={(e) => void handleRowFile(e.target.files?.[0])}
      />
      {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <th>Date</th>
              {showDoc && <th>For</th>}
              {showJob && <th>Job</th>}
              <th>Method</th>
              <th>Reference</th>
              <th>Notes</th>
              <th>Receipt</th>
              <th className="num">Amount</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => {
              const doc = p[kind.link] ? docs.find((x) => x.id === p[kind.link]) : undefined;
              const job = doc ? L.job.get(doc.jobId) : undefined;
              const busy = attachingId === p.id;
              return (
                <tr key={p.id}>
                  <td className="whitespace-nowrap">{fmtDate(p.date)}</td>
                  {showDoc && (
                    <td className="whitespace-nowrap">
                      {doc ? <Link to={kind.href(doc)} className="text-primary hover:underline">{kind.label(doc)}</Link> : '—'}
                    </td>
                  )}
                  {showJob && (
                    <td className="bt-wrap">
                      {job ? (
                        <>
                          <Link to={jobHref(job.id, kind.outgoing ? 'bills' : 'invoices')} className="hover:underline">{job.name}</Link>
                          {L.customerName(job.id) && <div className="text-xs text-muted-foreground">{L.customerName(job.id)}</div>}
                        </>
                      ) : '—'}
                    </td>
                  )}
                  <td>{p.method}</td>
                  <td className="text-muted-foreground">{p.reference || '—'}</td>
                  <td className="bt-wrap text-muted-foreground">{p.notes}</td>
                  <td className="whitespace-nowrap">
                    {p.receipt ? (
                      <span className="inline-flex max-w-44 items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => void openReceipt(p.receipt!)}
                          className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
                          title={`Open ${p.receipt.name}`}
                        >
                          <Paperclip className="size-3 shrink-0" />
                          <span className="truncate">{p.receipt.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => clearReceipt(p)}
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                          title="Remove receipt"
                          aria-label={`Remove receipt ${p.receipt.name}`}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startAttach(p.id)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        title="Attach optional receipt or lien waiver"
                      >
                        {busy ? <Loader2 className="size-3 animate-spin" /> : <Paperclip className="size-3" />}
                        <span>{busy ? 'Uploading…' : 'Add'}</span>
                      </button>
                    )}
                  </td>
                  <td className="num bold">{money(p.amount, true)}</td>
                  <td className="center">
                    <button type="button" className="icon-btn" title="Remove payment" aria-label={`Remove ${money(p.amount, true)} payment`} onClick={() => remove(p)}><Trash2 size={14} /></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
