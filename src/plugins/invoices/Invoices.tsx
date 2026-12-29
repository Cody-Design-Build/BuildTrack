import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { FilePlus2, Plus, ReceiptText } from 'lucide-react';
import { Stat } from '../../components/Stat';
import { SearchInput } from '../../components/Detail';
import { Modal, Page } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money, uid, fmtDate, plural } from '../../model';
import { jobHref } from '../../urls';
import type { Job } from '../../data';
import { isJobActive, isJobOpen } from '../../jobs';
import type { Invoice } from '../../core/money-in/types';
import { budgetDisplayName, linesByBudget } from '../../core/money-in/budgets';
import { STAGE_COLOR, billableBudgets, createInvoice, invoiceDisplayName, invoiceLabel, invoiceMoney, invoicePayable, invoiceStage, jobBilling, type InvoiceStage } from '../../core/money-in/invoices';
import { PaidOn, PaymentsTable } from '../../components/Payments';
import { Pill } from '../../components/Status';

const STAGES: InvoiceStage[] = ['Draft', 'Sent', 'Partially paid', 'Overdue', 'Paid', 'Void'];

/** Starts a draft invoice on a job (against all its approved budgets) and opens it. */
export function useNewInvoice() {
  const { update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  return (jobId: string) => {
    const id = uid('inv');
    update((d) => createInvoice(d, jobId, L.customers(jobId)[0]?.id ?? '', id));
    nav(`/invoices/${id}`);
  };
}

/** Modal for starting a new draft invoice from the company-level Money New ▾ menu. */
export function NewInvoiceDialog({ jobId: presetJob = '', onClose }: { jobId?: string; onClose: () => void }) {
  const { db } = useStore();
  const newInvoice = useNewInvoice();
  const billableJobs = db.jobs
    .filter((j) => (isJobOpen(j) || j.id === presetJob) && billableBudgets(db, j.id).length > 0)
    .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name));
  const [jobId, setJobId] = useState(billableJobs.some((j) => j.id === presetJob) ? presetJob : '');
  const create = () => {
    if (!jobId) return;
    onClose();
    newInvoice(jobId);
  };
  return (
    <Modal title="New invoice" onClose={onClose}>
      <p className="form-note">A new invoice includes every approved proposal and change order on the job; you'll set how complete each line is next.</p>
      <Field label="Job">
        <select value={jobId} onChange={(e) => setJobId(e.target.value)} autoFocus>
          <option value="">Choose a job…</option>
          {billableJobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
      </Field>
      {billableJobs.length === 0 && <p className="form-note small">No jobs have an approved proposal or change order yet.</p>}
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" onClick={create} disabled={!jobId}><FilePlus2 /> Create invoice</Button>
      </div>
    </Modal>
  );
}

const pctOf = (a: number, b: number) => (b ? (a / b) * 100 : 0);

/** The job's money at a glance: contract → billed → received, what's owed, and what's left to bill. */
export function BillingCards({ job }: { job: Job }) {
  const { db } = useStore();
  const b = jobBilling(db, job.id);
  return (
    <div className="b-summary">
      <Stat label="Contract" value={money(b.contract)} sub="Approved proposals and change orders" />
      <Stat label="Billed to date" value={money(b.billed)} bar={{ pct: pctOf(b.billed, b.contract), color: 'var(--info)' }} sub={`${Math.round(pctOf(b.billed, b.contract))}% of contract`} />
      <Stat label="Received" value={money(b.received)} bar={{ pct: pctOf(b.received, b.billed), color: 'var(--success)' }} sub={`${Math.round(pctOf(b.received, b.billed))}% of billed`} />
      <Stat label="Outstanding" value={money(b.outstanding)} sub={b.overdue > 0 ? `${money(b.overdue)} overdue` : 'Billed, not yet received'} />
      <Stat label="Left to bill" value={money(b.left)} sub={b.drafts ? `${money(b.drafts)} in drafts` : `${Math.round(pctOf(b.left, b.contract))}% of contract`} />
    </div>
  );
}

function InvoiceTable({ invoices, showJob }: { invoices: Invoice[]; showJob?: boolean }) {
  const { db } = useStore();
  const L = useLookups();
  const byBudget = useMemo(() => linesByBudget(db), [db]);
  return (
    <div className="table-wrap">
      <table className="grid-table bt-table">
        <thead>
          <tr>
            <th>Invoice</th>
            {showJob && <th>Job · bill to</th>}
            <th>Status</th>
            {!showJob && <th>Date</th>}
            <th>Due</th>
            <th className="num">Amount</th>
            <th className="num">Paid</th>
            <th className="num">Balance</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((i) => {
            const stage = invoiceStage(db, i, byBudget);
            const m = invoiceMoney(db, i, byBudget);
            const billing = i.budgetIds.map((bid) => db.budgets.find((b) => b.id === bid)).filter((b) => !!b).map((b) => budgetDisplayName(b)).join(', ');
            return (
              <tr key={i.id} className={i.status === 'Void' ? 'text-muted-foreground' : ''}>
                <td>
                  <Link to={`/invoices/${i.id}`} className="font-medium text-primary hover:underline" title={`Billing ${billing}`}><ReceiptText size={13} className="mr-1 inline" />{invoiceDisplayName(i)}</Link>
                  {i.title.trim() && <div className="text-xs text-muted-foreground">#{i.number}</div>}
                </td>
                {showJob && (
                  <td className="bt-wrap">
                    <div><Link to={jobHref(i.jobId, 'billing')} className="hover:underline">{L.job.get(i.jobId)?.name}</Link></div>
                    <div className="text-xs text-muted-foreground">{L.party.get(i.partyId)?.name}</div>
                  </td>
                )}
                <td><Pill label={stage} color={STAGE_COLOR[stage]} /></td>
                {!showJob && <td className="whitespace-nowrap">{fmtDate(i.date)}</td>}
                <td className={'whitespace-nowrap' + (stage === 'Overdue' ? ' font-medium text-destructive' : '')}>{fmtDate(i.due)}</td>
                <td className="num">{money(m.amount, true)}</td>
                <td className="num">{m.paid ? <>{money(m.paid, true)}<PaidOn count={m.payments} last={m.lastPaid} /></> : <span className="muted">—</span>}</td>
                <td className="num bold">{i.status === 'Sent' || i.status === 'Paid' ? money(m.balance, true) : <span className="muted">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {invoices.length === 0 && <div className="wt-empty">No invoices.</div>}
    </div>
  );
}

/** Invoices & payments received section inside a job's Billing tab. */
export function JobInvoices({ job }: { job: Job }) {
  const { db } = useStore();
  const newInvoice = useNewInvoice();
  const canBill = billableBudgets(db, job.id).length > 0;
  const invoices = db.invoices.filter((i) => i.jobId === job.id).sort((a, b) => a.created.localeCompare(b.created));
  const { payments, received } = jobBilling(db, job.id);
  return (
    <section>
      <div className="toolbar b-toolbar">
        <h2 className="text-base font-semibold">Invoices</h2>
        {!canBill && <span className="muted small-text">Approve a proposal or change order first. Invoices bill a percentage of approved lines.</span>}
        <span className="grow" />
        <button type="button" className="btn primary" disabled={!canBill} onClick={() => newInvoice(job.id)}><FilePlus2 size={14} /> New Invoice</button>
      </div>
      {invoices.length > 0 ? <InvoiceTable invoices={invoices} /> : canBill && <div className="card b-empty"><p>No invoices yet. A new invoice includes every approved proposal and change order on this job; enter how complete each line is and the amount due is worked out for you.</p></div>}
      {invoices.some((i) => i.status === 'Sent' || i.status === 'Paid') && (
        <>
          <div className="toolbar b-toolbar mt-6">
            <h2 className="text-base font-semibold">Payments received</h2>
            <span className="muted small-text">{payments.length} · {money(received, true)}</span>
            <span className="grow" />
            <span className="muted small-text">Record a payment from the invoice it pays.</span>
          </div>
          <PaymentsTable kind={invoicePayable} payments={payments} showDoc />
        </>
      )}
    </section>
  );
}

/** Invoices tab inside the company-level Money page. Filters stay in the URL. */
export function MoneyInvoices() {
  const { db } = useStore();
  const L = useLookups();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = (STAGES.includes(params.get('status') as InvoiceStage) ? params.get('status') : '') as InvoiceStage | '';
  const jobId = params.get('job') ?? '';
  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };
  const byBudget = useMemo(() => linesByBudget(db), [db]);
  const rows = db.invoices
    .filter((i) => {
      if (jobId && i.jobId !== jobId) return false;
      if (status && invoiceStage(db, i, byBudget) !== status) return false;
      if (!q) return true;
      return [invoiceLabel(i), i.title, L.job.get(i.jobId)?.name, L.party.get(i.partyId)?.name].join(' ').toLowerCase().includes(q.toLowerCase());
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));
  const owed = db.invoices.filter((i) => i.status === 'Sent').map((i) => ({ i, balance: invoiceMoney(db, i, byBudget).balance }));
  const outstanding = owed.reduce((s, x) => s + x.balance, 0);
  const overdue = owed.filter((x) => invoiceStage(db, x.i, byBudget) === 'Overdue').reduce((s, x) => s + x.balance, 0);
  const jobsWithInvoices = db.jobs.filter((j) => db.invoices.some((i) => i.jobId === j.id));
  return (
    <>
      <div className="toolbar b-toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => setParam('q', v)} placeholder="Search invoices" />
        <select className="btn select-btn" value={status} onChange={(e) => setParam('status', e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {STAGES.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select className="btn select-btn" value={jobId} onChange={(e) => setParam('job', e.target.value)} aria-label="Job">
          <option value="">All jobs</option>
          {jobsWithInvoices.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
        <span className="grow" />
        <span className="muted small-text">{plural(rows.length, 'invoice')} · {money(outstanding)} outstanding{overdue > 0 && <span className="text-destructive"> · {money(overdue)} overdue</span>}</span>
      </div>
      <InvoiceTable invoices={rows} showJob />
    </>
  );
}

/** Payments received tab inside the company-level Money page. */
export function MoneyPayments() {
  const { db } = useStore();
  const L = useLookups();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const jobId = params.get('job') ?? '';
  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };
  const invById = useMemo(() => new Map(db.invoices.map((i) => [i.id, i] as const)), [db.invoices]);
  const all = db.payments
    .filter((p) => !!p.invoiceId)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const rows = all.filter((p) => {
    const inv = p.invoiceId ? invById.get(p.invoiceId) : undefined;
    if (jobId && inv?.jobId !== jobId) return false;
    if (!q) return true;
    const hay = [
      inv ? invoiceLabel(inv) : '',
      inv ? L.job.get(inv.jobId)?.name : '',
      inv ? L.party.get(inv.partyId)?.name : '',
      p.method,
      p.reference,
      p.notes,
    ].join(' ').toLowerCase();
    return hay.includes(q.toLowerCase());
  });
  const total = rows.reduce((s, p) => s + p.amount, 0);
  const jobsWithPayments = db.jobs.filter((j) => all.some((p) => p.invoiceId && invById.get(p.invoiceId)?.jobId === j.id));
  return (
    <>
      <div className="toolbar b-toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => setParam('q', v)} placeholder="Search payments" />
        <select className="btn select-btn" value={jobId} onChange={(e) => setParam('job', e.target.value)} aria-label="Job">
          <option value="">All jobs</option>
          {jobsWithPayments.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
        <span className="grow" />
        <span className="muted small-text">{plural(rows.length, 'payment')} · {money(total, true)} received</span>
      </div>
      <PaymentsTable kind={invoicePayable} payments={rows} showDoc showJob empty="No payments received yet." />
    </>
  );
}

export default function Invoices() {
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(false);
  return (
    <Page
      title="Invoices"
      plain
      actions={
        <Button onClick={() => setAdding(true)}>
          <Plus /> New Invoice
        </Button>
      }
      after={adding && <NewInvoiceDialog jobId={params.get('job') ?? undefined} onClose={() => setAdding(false)} />}
    >
      <MoneyInvoices />
    </Page>
  );
}
