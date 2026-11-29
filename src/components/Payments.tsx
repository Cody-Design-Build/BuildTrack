// Recording and listing payments: money received against customer invoices, and money paid
// out against vendor bills. Both use the same records, form and table; the plugin passes its
// `Payable` (src/core/payable.ts) saying how its documents take payments.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { Modal } from './Layout';
import { Field } from './Forms';
import { Button } from '@/components/ui/button';
import { useStore } from '../store';
import { useLookups } from '../lookups';
import { jobHref } from '../urls';
import { fmtDate, money, todayYmd } from '../model';
import { PAYMENT_METHODS, type Payment, type PaymentMethod } from '../data';
import { deletePayablePayment, payableMoney, recordPayablePayment, type Payable, type PayableDoc } from '../core/payable';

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
  const n = Number(amount);
  const valid = n > 0 && !!date;
  const over = valid && n > balance + 0.005;

  const save = () => {
    if (!valid) return;
    const p = { date, amount: n, method, reference: reference.trim(), notes: notes.trim() };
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
  const remove = (p: Payment) => {
    const what = kind.noun;
    const back = kind.open.toLowerCase();
    if (!window.confirm(`Remove the ${money(p.amount, true)} payment from ${fmtDate(p.date)}? If it had paid the ${what} off, the ${what} goes back to ${back}.`)) return;
    update((d) => deletePayablePayment(kind, d, p.id));
  };
  if (payments.length === 0) return <div className="wt-empty">{empty}</div>;
  return (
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
            <th className="num">Amount</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {payments.map((p) => {
            const doc = p[kind.link] ? docs.find((x) => x.id === p[kind.link]) : undefined;
            const job = doc ? L.job.get(doc.jobId) : undefined;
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
                        <Link to={jobHref(job.id, kind.outgoing ? 'costs' : 'billing')} className="hover:underline">{job.name}</Link>
                        {L.customerName(job.id) && <div className="text-xs text-muted-foreground">{L.customerName(job.id)}</div>}
                      </>
                    ) : '—'}
                  </td>
                )}
                <td>{p.method}</td>
                <td className="text-muted-foreground">{p.reference || '—'}</td>
                <td className="bt-wrap text-muted-foreground">{p.notes}</td>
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
  );
}
