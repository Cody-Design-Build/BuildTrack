import { nextNumber } from '../../core/money-in/numbering';
import { JobRecordHeader } from '../../components/JobNavigation';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Banknote, Lock, RotateCcw, Trash2, CircleCheck } from 'lucide-react';
import { StatusMenu } from '../../components/StatusMenu';
import { DocNotFound, DocPage } from '../../components/DocPage';
import { Breadcrumb, useJobRecordCrumb } from '../../navigation';
import { jobHref } from '../../urls';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { NumCell, TextCell } from '../../components/Cells';
import { useRememberedChoice } from '../../components/DocLayout';
import { invoiceDocument } from '../../core/documents/invoice';
import { PaymentForm, PaymentsTable } from '../../components/Payments';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money, fmtDate } from '../../model';
import { INVOICE_STATUSES, type Invoice, type InvoiceStatus } from '../../core/money-in/types';
import { budgetDisplayName, linesByBudget } from '../../core/money-in/budgets';
import {
  INVOICE_NEXT, INVOICE_STATUS_COLOR, STAGE_COLOR, billableBudgets, deleteInvoice, editInvoice, invoiceDisplayName, invoiceLabel, invoiceMoney, invoicePayable, invoicePayments,
  invoiceStage, invoiceTotals, isInvoiceEditable, setInvoiceStatus, weightedPct, whyNotInvoiceStatus, type InvoiceRow, type InvoiceSection,
} from '../../core/money-in/invoices';
import { tone } from '../../colors';
import { History } from '../../components/History';
import { RecordSections } from '../../components/RecordSections';
import { ShareLinkDialog } from '../../components/ShareLinkDialog';
import { FONTS, SCREEN } from '../../components/DocumentFrame';
import { useDocumentBundle } from '../../components/useDocumentBundle';
import { renderDocument } from '../../documents/render';

type View = 'lines' | 'document';
const VIEWS: { id: View; label: string }[] = [
  { id: 'lines', label: 'Lines' },
  { id: 'document', label: 'Document' },
];
const STATUS_HINT: Record<InvoiceStatus, string> = {
  Draft: 'Marking it sent locks it and freezes what was billed before it.',
  Sent: "A sent invoice can't go back to draft. Void it and start a new one to change it. It becomes Paid when payments cover it.",
  Paid: 'Paid in full. Remove a payment to reopen it.',
  Void: 'Void is final. Its amounts can be billed again on a new invoice.',
};
const CONFIRM: Partial<Record<InvoiceStatus, string>> = {
  Sent: 'Sending locks this invoice so it matches what the customer received. Mark it as sent?',
  Void: 'Voiding cancels this invoice. Its amounts no longer count as billed, and later invoices will bill them again. Void it?',
};
const fmt = (n: number) => money(n, true);
const pctText = (n: number) => `${Math.round(n * 10) / 10}%`;

export default function InvoiceDetail() {
  const { id = '' } = useParams();
  const { db, update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [paying, setPaying] = useState(false);
  const [sharing, setSharing] = useState<{ pages?: () => import('../../share/types').SharePageItem[] | Promise<import('../../share/types').SharePageItem[]> }>();
  const look = useDocumentBundle();
  const [view, setView] = useRememberedChoice<View>('buildtrack-invoice-view', ['lines', 'document'], 'lines');
  const [detailsId, setDetailsId] = useState<string>();
  const byBudget = useMemo(() => linesByBudget(db), [db]);

  const invoice = db.invoices.find((x) => x.id === id);
  const crumbItems = useJobRecordCrumb(invoice?.jobId ?? '', invoice ? invoiceDisplayName(invoice) : 'Invoice');
  if (!invoice) return <DocNotFound noun="Invoice" list="/invoices" listLabel="invoices" />;
  const job = L.job.get(invoice.jobId);
  const party = L.party.get(invoice.partyId);
  const editable = isInvoiceEditable(invoice);
  const t = invoiceTotals(db, invoice, byBudget);
  const m = invoiceMoney(db, invoice, byBudget);
  const payments = invoicePayments(db, invoice.id);
  const stage = invoiceStage(db, invoice, byBudget);
  const billed = invoice.status === 'Sent' || invoice.status === 'Paid';
  const allowed = INVOICE_NEXT[invoice.status].filter((s) => !whyNotInvoiceStatus(db, invoice.id, s));
  const recipients = [...new Set((L.linksByJob.get(invoice.jobId) ?? []).map((l) => l.partyId))].map((pid) => L.party.get(pid)).filter((p) => !!p);
  // every approved budget can be added; budgets already on the invoice stay listed even if voided since
  const choices = [...billableBudgets(db, invoice.jobId), ...invoice.budgetIds.map((bid) => db.budgets.find((b) => b.id === bid)).filter((b) => !!b && b.status !== 'Approved')].filter((b) => !!b);

  const edit = (fn: (inv: Invoice) => Partial<Invoice>) => update((d) => editInvoice(d, id, fn));
  const setPct = (lineIds: string[], pct: number | undefined) =>
    edit((inv) => {
      const progress = { ...inv.progress };
      for (const lid of lineIds) {
        if (pct === undefined) delete progress[lid];
        else progress[lid] = pct;
      }
      return { progress };
    });
  const toggleBudget = (bid: string, on: boolean) =>
    edit((inv) => {
      const ids = on ? choices.map((b) => b.id).filter((x) => x === bid || inv.budgetIds.includes(x)) : inv.budgetIds.filter((x) => x !== bid);
      // drop percentages for lines of a budget taken off the invoice
      const dropped = new Set(on ? [] : (byBudget.get(bid) ?? []).map((l) => l.id));
      return { budgetIds: ids, progress: Object.fromEntries(Object.entries(inv.progress).filter(([k]) => !dropped.has(k))) };
    });
  const move = (to: InvoiceStatus) => {
    const q = CONFIRM[to];
    if (q && !window.confirm(q)) return;
    update((d) => setInvoiceStatus(d, id, to));
  };
  const del = () => {
    if (!window.confirm(`Delete ${invoiceDisplayName(invoice)}? This draft will be removed.`)) return;
    update((d) => deleteInvoice(d, id));
    nav(jobHref(invoice.jobId, 'invoices'), { replace: true });
  };

  return (
    <DocPage
      context={job && <JobRecordHeader job={job} section="invoices" record={invoiceLabel(invoice)} />}
      crumb={job ? null : <Breadcrumb items={[...crumbItems.slice(0, -1), { label: 'Invoices', to: jobHref(invoice.jobId, 'invoices') }]} />}
      title={invoiceDisplayName(invoice)}
      docTitle={invoice.title.trim() ? `${invoice.title.trim()} (${invoice.number})` : invoiceLabel(invoice)}
      record={{ collection: 'invoices', id: invoice.id }}
      onShare={billed || invoice.status === 'Draft' ? pages => setSharing({ pages }) : undefined}
      actions={
        <>
          <StatusMenu value={invoice.status} statuses={INVOICE_STATUSES} allowed={allowed} colors={INVOICE_STATUS_COLOR} onSelect={move} hint={invoice.status === 'Sent' && payments.length ? 'It becomes Paid when payments cover it. Remove its payments before voiding it.' : STATUS_HINT[invoice.status]} />
          <button type="button" className="btn" onClick={() => setDetailsId(id)}>Details</button>
          {invoice.status === 'Sent' && <button type="button" className="btn primary" onClick={() => setPaying(true)}><Banknote size={14} /> Record payment</button>}
        </>
      }
      more={<>
          {editable && <button type="button" className="btn" onClick={del}><Trash2 size={14} /> Delete</button>}
      </>}
      summary={<>
          <span className="grow" />
            <span className="text-sm text-muted-foreground">
              Contract <b className="text-foreground tabular-nums">{money(t.value)}</b>
              <span className="mx-2">·</span>Previously billed <b className="text-foreground tabular-nums">{money(t.previous)}</b>
              <span className="mx-2">·</span>Balance to finish <b className="text-foreground tabular-nums">{money(t.remaining)}</b>
            </span>
            <span className="text-sm">This invoice <b className="text-base tabular-nums">{fmt(t.amount)}</b></span>
      </>}
      back={{ to: jobHref(invoice.jobId, 'invoices'), label: 'Job invoices' }}
      status={
        <>
          {invoice.title.trim() && <span className="text-xs text-muted-foreground tabular-nums">Invoice #{invoice.number}</span>}
          {stage !== invoice.status && <span className="text-xs font-medium" style={{ color: tone(STAGE_COLOR[stage]) }}>{stage}</span>}
          {m.lastPaid && (
            <span className="text-xs font-medium">
              {invoice.status === 'Paid' ? `Paid in full ${fmtDate(m.lastPaid)}` : `Last payment ${fmtDate(m.lastPaid)}`}
            </span>
          )}
          {!editable && (
            <span className="text-muted-foreground" title="Invoice locked" role="img" aria-label="Locked"><Lock size={13} /></span>
          )}
        </>
      }
      views={VIEWS}
      view={view}
      onView={setView}
      document={invoiceDocument(db, invoice)}
      documentOptions={
        <label className="mb-3 inline-flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Customer sees</span>
          <select className="b-input w-auto rounded-md border" value={invoice.detail} disabled={!editable} onChange={(e) => edit(() => ({ detail: e.target.value as Invoice['detail'] }))}>
            <option value="lines">Every line</option>
            <option value="groups">Group totals</option>
          </select>
        </label>
      }
      dialogs={
        <>
          {paying && <PaymentForm kind={invoicePayable} doc={invoice} onClose={() => setPaying(false)} />}
          {sharing && (billed || invoice.status === 'Draft') && (
            <ShareLinkDialog
              draft={invoice.status === 'Draft' ? {
                blocked: whyNotInvoiceStatus(db, id, 'Sent'),
                markSent: () => update(d => setInvoiceStatus(d, id, 'Sent')),
              } : undefined}
              targetKind="invoice"
              targetId={invoice.id}
              jobId={invoice.jobId}
              title={invoiceDisplayName(invoice)}
              recipientName={party?.name ?? ''}
              recipientEmail={party?.person?.email ?? party?.account?.email ?? ''}
              buildPayload={async () => ({
                companyName: db.companyName,
                companyLicense: db.companyLicense || undefined,
                jobName: job?.name ?? '',
                documentKind: 'Invoice',
                documentNumber: invoice.number,
                invoiceTotal: m.amount,
                pages: await sharing.pages?.() ?? [
                  {
                    title: invoiceDisplayName(invoice),
                    html: renderDocument(invoiceDocument(db, invoice), look.bundle ?? SCREEN, FONTS),
                  },
                ],
              })}
              onClose={() => setSharing(undefined)}
            />
          )}
        </>
      }
    >
      {view === 'lines' && (
        <div className="b-wrap">
          {billed && <PaymentsCard m={m} canPay={invoice.status === 'Sent'} onPay={() => setPaying(true)} payments={payments} />}

          {t.sections.map((s) => <SectionTable key={s.budget.id} section={s} editable={editable} setPct={setPct} />)}
          {t.sections.length === 0 && (
            <div className="card b-empty">
              <p>Nothing on this invoice yet. Choose which approved proposals and change orders it bills in Details.</p>
              <button type="button" className="btn primary" onClick={() => setDetailsId(id)}>Open details</button>
            </div>
          )}

        </div>
      )}

      {detailsId === id && (
        <Modal presentation="sheet" title="Invoice details" wide onClose={() => setDetailsId(undefined)}>
          <section className="card mb-4">
            <div className="card-body grid gap-3 sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-2 text-sm sm:col-span-2">
                <span>Number <strong>{invoice.number}</strong></span>
                {editable && invoice.status === 'Draft' && (
                  <button type="button" className="btn btn-sm" onClick={() => {
                    const number = nextNumber(db, 'INV');
                    if (!window.confirm('Change ' + invoice.number + ' to ' + number + '?')) return;
                    update(d => editInvoice(d, id, () => ({ number })));
                  }}>Use {nextNumber(db, 'INV')}</button>
                )}
              </div>
              <Field label="Title">
                {editable ? <TextCell value={invoice.title} label="Title" placeholder="e.g. Progress billing — December" onSave={(v) => edit(() => ({ title: v }))} /> : <div className="py-1.5">{invoice.title || <span className="muted">Untitled</span>}</div>}
              </Field>
              <Field label="Bill to">
                {editable ? (
                  <select className="b-input" value={invoice.partyId} onChange={(e) => edit(() => ({ partyId: e.target.value }))}>
                    <option value="">—</option>
                    {recipients.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                ) : <div className="py-1.5">{L.party.get(invoice.partyId)?.name ?? '—'}</div>}
              </Field>
              <Field label="Invoice date">
                {editable ? <input type="date" className="b-input" value={invoice.date} onChange={(e) => e.target.value && edit(() => ({ date: e.target.value }))} /> : <div className="py-1.5">{invoice.date}</div>}
              </Field>
              <Field label="Due">
                {editable ? <input type="date" className="b-input" value={invoice.due} onChange={(e) => e.target.value && edit(() => ({ due: e.target.value }))} /> : <div className="py-1.5">{invoice.due}</div>}
              </Field>
              <div className="sm:col-span-2">
                <Field label="Notes on the invoice">
                  {editable ? <NotesBox value={invoice.notes} onSave={(v) => edit(() => ({ notes: v }))} /> : <div className="whitespace-pre-wrap py-1.5">{invoice.notes || <span className="muted">No notes</span>}</div>}
                </Field>
              </div>
            </div>
          </section>

          {editable && (
            <section className="card mb-4">
              <div className="card-head"><h2>Billing against</h2></div>
              <div className="card-body">
                {choices.length === 0 && <p className="text-sm text-muted-foreground">This job has no approved proposals or change orders yet. Approve one to bill against it.</p>}
                {choices.map((b) => (
                  <label key={b.id} className="flex items-center gap-2 py-0.5 text-sm">
                    <input type="checkbox" checked={invoice.budgetIds.includes(b.id)} onChange={(e) => toggleBudget(b.id, e.target.checked)} />
                    <span className="font-medium">{budgetDisplayName(b)}</span>
                    {b.title.trim() && <span className="text-muted-foreground">#{b.number}</span>}
                    {b.status !== 'Approved' && <span className="text-xs text-destructive">({b.status.toLowerCase()})</span>}
                  </label>
                ))}
              </div>
            </section>
          )}

          {billed && <PaymentsCard m={m} canPay={invoice.status === 'Sent'} onPay={() => setPaying(true)} payments={payments} />}
          <History match={(a) => a.invoiceId === invoice.id} empty="No history recorded for this invoice yet." />
          <RecordSections collection="invoices" id={invoice.id} />
        </Modal>
      )}
    </DocPage>
  );
}

/** What this invoice billed, what has come in against it, and the balance still due. */
function PaymentsCard({ m, payments, canPay, onPay }: { m: { amount: number; paid: number; balance: number }; payments: ReturnType<typeof invoicePayments>; canPay: boolean; onPay: () => void }) {
  return (
    <section className="card mb-4">
      <div className="card-head">
        <h2>Payments</h2>
        <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="text-muted-foreground">Invoice <b className="text-foreground tabular-nums">{fmt(m.amount)}</b></span>
          <span className="text-muted-foreground">Paid <b className="text-foreground tabular-nums">{fmt(m.paid)}</b></span>
          <span className={m.balance > 0 ? '' : 'text-muted-foreground'}>{m.balance < 0 ? 'Credit' : 'Balance due'} <b className="tabular-nums">{fmt(Math.abs(m.balance))}</b></span>
          {canPay && <button type="button" className="btn btn-sm" onClick={onPay}><Banknote size={14} /> Record payment</button>}
        </span>
      </div>
      <PaymentsTable kind={invoicePayable} payments={payments} empty="Nothing received yet." />
    </section>
  );
}

/** One budget's lines on the invoice: what was billed before and the percent complete to date. */
function SectionTable({ section: s, editable, setPct }: { section: InvoiceSection; editable: boolean; setPct: (ids: string[], pct: number | undefined) => void }) {
  const groups = [...new Set(s.rows.map((r) => r.line.group))];
  const ids = (rows: InvoiceRow[]) => rows.map((r) => r.line.id);
  return (
    <section className="card mb-4">
      <div className="card-head">
        <h2>
          <Link to={`/budgets/${s.budget.id}`} className="hover:underline">{budgetDisplayName(s.budget)}</Link>
          {s.budget.title.trim() && <span className="font-normal text-muted-foreground"> · #{s.budget.number}</span>}
        </h2>
        <span className="ml-auto mr-2 text-sm">This invoice <b>{fmt(s.thisAmount)}</b></span>
        {editable && (
          <>
            <button type="button" className="btn btn-sm" title="Bill everything that's left" onClick={() => setPct(ids(s.rows), 100)}><CircleCheck size={14} /> Bill to 100%</button>
            <button type="button" className="icon-btn" title="Bill nothing new on this budget" aria-label={`Reset ${budgetDisplayName(s.budget)}`} onClick={() => setPct(ids(s.rows), undefined)}><RotateCcw size={14} /></button>
          </>
        )}
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Contract</th>
              <th className="num">Prev. %</th>
              <th className="num">Prev. billed</th>
              <th className="num">% complete to date</th>
              <th className="num">This invoice</th>
            </tr>
          </thead>
          {groups.map((g) => {
            const rows = s.rows.filter((r) => r.line.group === g);
            const groupPct = weightedPct(rows, (r) => r.toDatePct);
            return (
              <tbody key={g}>
                <tr className="b-group">
                  <td className="bold">{g}</td>
                  <td className="num">{money(rows.reduce((x, r) => x + r.value, 0))}</td>
                  <td className="num">{pctText(weightedPct(rows, (r) => r.prevPct))}</td>
                  <td className="num">{money(rows.reduce((x, r) => x + r.prevAmount, 0))}</td>
                  <td className="num">
                    {editable ? <PctInput value={groupPct} label={`Percent complete for ${g}`} onSave={(n) => setPct(ids(rows), n)} /> : pctText(groupPct)}
                  </td>
                  <td className="num">{fmt(rows.reduce((x, r) => x + r.thisAmount, 0))}</td>
                </tr>
                {rows.map((r) => (
                  <tr key={r.line.id}>
                    <td className="bt-wrap">{r.line.name}</td>
                    <td className="num">{money(r.value)}</td>
                    <td className="num">{pctText(r.prevPct)}</td>
                    <td className="num">{money(r.prevAmount)}</td>
                    <td className="num">{editable ? <PctInput value={r.toDatePct} label={`Percent complete for ${r.line.name}`} onSave={(n) => setPct([r.line.id], n)} /> : pctText(r.toDatePct)}</td>
                    <td className={'num bold' + (r.thisAmount < 0 ? ' text-destructive' : '')} title={r.thisAmount < 0 ? 'Below what was billed before: this credits the difference back' : undefined}>{fmt(r.thisAmount)}</td>
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

const PctInput = ({ value, label, onSave }: { value: number; label: string; onSave: (n: number) => void }) => (
  <span className="inline-flex items-center gap-1"><NumCell value={value} label={label} width={64} onSave={(n) => onSave(Math.min(100, Math.max(0, n)))} />%</span>
);

function NotesBox({ value, onSave }: { value: string; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <textarea
      className="b-input min-h-16 w-full"
      aria-label="Notes on the invoice"
      placeholder="Payment terms or notes shown on the invoice"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
    />
  );
}
