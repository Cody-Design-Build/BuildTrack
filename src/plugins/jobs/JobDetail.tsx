import { PageEvidence } from '../../components/PageEvidence';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Archive, Pencil, Plus, RotateCcw } from 'lucide-react';
import { Modal, Page, PageHeader } from '../../components/Layout';
import { Field, JobForm, JobLinkForm } from '../../components/Forms';
import { PartyLink, RoleBadge } from '../../components/Party';
import { Stat } from '../../components/Stat';
import { JobBreadcrumb, JobSections, jobTrail, useJobTabs } from '../../components/JobNavigation';
import { jobHref, normalizeJobTab } from '../../urls';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, money, pct } from '../../model';
import { type JobLink, type Job } from '../../data';
import { buildJob, isJobClosed, putJob } from '../../jobs';
import { jobBilling } from '../../core/money-in/invoices';
import { jobCosts } from '../../core/costing';
import { StatusDot } from '../../components/Status';
import { costEntries, jobProgress, useSlot } from '../registry';

const pctOf = (a: number, b: number) => (b ? (a / b) * 100 : 0);

/** Financial overview, with individual ledgers in their own views. */
function FinancialSummary({ job }: { job: Job }) {
  const { db } = useStore();
  const sections = useSlot('jobBilling');
  const b = jobBilling(db, job.id);
  return (
    <div className="b-wrap flex flex-col gap-6">
      <section aria-label="Billing summary" className="b-summary summary-strip">
        <Stat label="Contract" value={money(b.contract)} sub="Approved proposals and change orders" />
        <Stat label="Invoiced" value={money(b.billed)} bar={{ pct: pctOf(b.billed, b.contract), color: 'var(--info)' }} sub={`${Math.round(pctOf(b.billed, b.contract))}% of contract`} />
        <Stat label="Received" value={money(b.received)} bar={{ pct: pctOf(b.received, b.billed), color: 'var(--success)' }} sub={`${Math.round(pctOf(b.received, b.billed))}% of invoiced`} />
        <Stat label="Outstanding" value={money(b.outstanding)} tone={b.overdue > 0 ? 'bad' : undefined} sub={b.overdue > 0 ? `${money(b.overdue)} overdue` : 'Invoiced, not yet received'} />
        <Stat label="Left to bill" value={money(b.left)} sub={b.drafts ? `${money(b.drafts)} in drafts` : `${Math.round(pctOf(b.left, b.contract))}% of contract`} />
      </section>
      <CostSummary job={job} />
      {sections.map(({ id, component: C }) => <C key={id} job={job} />)}
    </div>
  );
}

function CostSummary({ job }: { job: Job }) {
  const { db } = useStore();
  const c = jobCosts(costEntries(db, job.id), db.costCodes);
  return (
      <div className="b-summary summary-strip">
        <Stat label="Budgeted cost" value={money(c.budget)} sub={c.price ? `${pct(((c.price - c.budget) / c.price) * 100)} planned margin` : 'From approved budgets'} />
        <Stat label="Committed" value={money(c.committed)} sub="Awarded subcontractor bids" />
        <Stat label="Actual cost" value={money(c.actual)} sub={`${money(c.paid)} paid out so far`} />
        <Stat label="Projected cost" value={money(c.projected)} sub={c.budget ? (c.variance >= 0 ? `${money(c.variance)} under budget` : `${money(-c.variance)} over budget`) : undefined} tone={c.variance < 0 ? 'bad' : undefined} />
        <Stat label="Projected profit" value={money(c.profit)} sub={`${pct(c.margin)} margin`} tone={c.profit < 0 ? 'bad' : undefined} />
      </div>
  );
}

function JobCostsTab({ job }: { job: Job }) {
  const sections = useSlot('jobCosts');
  return (
    <div className="b-wrap flex flex-col gap-6">
      <CostSummary job={job} />
      {sections.map(({ id, component: C }) => <C key={id} job={job} />)}
    </div>
  );
}

function Overview({ job, go }: { job: Job; go: (t: string) => void }) {
  const { db } = useStore();
  const L = useLookups();
  const [editing, setEditing] = useState(false);
  const [editingLink, setEditingLink] = useState<JobLink | 'new' | null>(null);
  // customers first, then everyone else; accounts before people within a role
  const order = (r: string) => (r === 'Customer' ? 0 : 1);
  const links = [...(L.linksByJob.get(job.id) ?? [])].sort(
    (a, b) => order(a.role) - order(b.role) || a.role.localeCompare(b.role) || Number(L.person.has(a.partyId)) - Number(L.person.has(b.partyId)),
  );
  const tabs = useJobTabs();
  const showMoneyStrip = job.total !== undefined && job.projectedCost !== undefined && tabs.some(t => t.id === 'financials');
  const summary = useSlot('jobSummary');
  const cards = useSlot('jobOverview');
  const progress = jobProgress(db, job);
  const b = jobBilling(db, job.id);
  const c = jobCosts(costEntries(db, job.id), db.costCodes);
  const contract = b.contract || c.price;
  const profit = contract - c.projected;
  const margin = contract ? (profit / contract) * 100 : NaN;
  const billingTo = jobHref(job.id, tabs.some(t => t.id === 'invoices') ? 'invoices' : 'financials');
  const costsTo = jobHref(job.id, tabs.some(t => t.id === 'costs') ? 'costs' : 'financials');

  return (
    <div className="flex flex-col gap-4">
      <div className={showMoneyStrip ? 'job-overview' : undefined}>
        <section className="card flex flex-col">
          <div className="card-head"><h2>Job details</h2></div>
          {editing ? (
            <JobForm presentation="inline" job={job} onClose={() => setEditing(false)} />
          ) : (
            <div className="flex flex-1 flex-col justify-between gap-4 p-4">
              <dl className="job-fields">
                <div><dt>Job name</dt><dd>{job.name}</dd></div>
                <div><dt>Customer</dt><dd>{L.customerName(job.id) || '—'}</dd></div>
                <div><dt>Job site address</dt><dd>{job.address || '—'}</dd></div>
                <div><dt>Status</dt><dd className="flex items-center gap-2"><StatusDot status={job.status} />{job.status}</dd></div>
                <div><dt>Contract total</dt><dd>{job.total === undefined ? 'Restricted' : money(job.total)}</dd></div>
                <div><dt>Start</dt><dd>{job.start ? fmtDate(job.start) : '—'}</dd></div>
                <div><dt>Finish</dt><dd>{job.end ? fmtDate(job.end) : '—'}</dd></div>
              </dl>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">Progress · {progress}%</span>
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil /> Edit</Button>
              </div>
            </div>
          )}
        </section>
        {showMoneyStrip && (
          <section className="card self-start">
            <div className="card-head"><h2>Financial summary</h2></div>
            <div className="divide-y px-4 py-1 text-sm">
              {[
                { label: 'Contract', value: contract, to: jobHref(job.id, 'financials') },
                { label: 'Invoiced', value: b.billed, to: billingTo },
                { label: 'Received', value: b.received, to: billingTo },
                { label: 'Projected cost', value: c.projected, to: costsTo, warn: c.variance < 0 },
                { label: 'Profit', value: profit, to: costsTo, warn: profit < 0 },
              ].map(({ label, value, to, warn }) => {
                const row = <><span className="text-muted-foreground">{label}</span><strong className={warn ? 'text-destructive' : undefined}>{money(value)}</strong></>;
                const style = 'flex justify-between gap-2 py-2.5 tabular-nums';
                return to ? <Link key={label} className={style + ' hover:underline'} to={to}>{row}</Link>
                  : <div key={label} className={style}>{row}</div>;
              })}
              {b.overdue > 0 && <div className="py-2 text-xs text-destructive">{money(b.overdue)} overdue</div>}
              {contract > 0 && <div className="py-2 text-xs text-muted-foreground">{pct(margin)} margin</div>}
            </div>
          </section>
        )}
      </div>

      <div className="detail-grid">
        <section className="card">
          <div className="card-head">
            <h2>People on this job ({links.length})</h2>
            <Button size="sm" variant="ghost" onClick={() => setEditingLink('new')}><Plus /> Add</Button>
          </div>
          <div className="p-2">
            {links.length === 0 && <div className="wt-empty">Nobody linked yet. Add the customer and anyone else involved.</div>}
            {links.map((l) => {
              const p = L.party.get(l.partyId);
              const detail = p?.person ? p.person.email || p.person.phone : p?.account?.phone || p?.account?.email;
              return (
                <div key={l.id} className="group flex min-h-11 items-center gap-3 rounded-lg px-3 py-1.5 hover:bg-muted/60">
                  <PartyLink id={l.partyId} size={26} />
                  <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">{detail}</span>
                  <RoleBadge role={l.role} className="ml-auto" />
                  <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" aria-label="Edit role" onClick={() => setEditingLink(l)}><Pencil /></Button>
                </div>
              );
            })}
          </div>
          {editingLink && <JobLinkForm jobId={job.id} link={editingLink === 'new' ? undefined : editingLink} onClose={() => setEditingLink(null)} />}
        </section>

        {summary.length > 0 && (
          <section className="card">
            <div className="card-head"><h2>Money</h2></div>
            <div className="card-body info-list">
              {summary.map(({ component: C }, i) => <C key={i} job={job} />)}
            </div>
          </section>
        )}

        {cards.map(({ id, component: C }) => <C key={id} job={job} go={go} />)}
      </div>
    </div>
  );
}

function CloseJobDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  const { update } = useStore();
  const [reason, setReason] = useState(job.closedReason ?? '');

  const confirmClose = () => {
    const next = buildJob({ closed: true, closedReason: reason }, job);
    update((d) => putJob(d, next), { label: `Closed job ${job.name}`, toast: true });
    onClose();
  };

  return (
    <Modal title="Close job" onClose={onClose}>
      <p className="form-note">
        Closing hides <strong>{job.name}</strong> from the active Jobs list, pickers, reports, and action alerts without changing its{' '}
        <strong>{job.status}</strong> stage or deleting any budgets, notes, tasks, or documents. You can reopen it anytime.
      </p>
      <Field label="Reason (optional)">
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Lost bid, client paused, duplicate"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              confirmClose();
            }
          }}
        />
      </Field>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" onClick={confirmClose}>
          <Archive className="size-4" /> Close job
        </Button>
      </div>
    </Modal>
  );
}

export default function JobDetail({ job, tabParam }: { job: Job; tabParam?: string }) {
  const { update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [closing, setClosing] = useState(false);
  const actions = useSlot('jobActions');
  const tabs = useJobTabs();
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const legacyDocument = tabParam === 'documents' && (view === 'packages' || view === 'packets' || view === 'attached');
  const normalized = legacyDocument ? (view === 'attached' ? 'attached' : 'packets') : normalizeJobTab(tabParam);
  const tab = tabs.find((t) => t.id === normalized) ?? tabs[0];
  const Tab = tab.id === 'financials' ? FinancialSummary : tab.id === 'costs' ? JobCostsTab : tab.component;
  const go = (t: string) => nav(jobHref(job.id, t), { replace: true });
  const closed = isJobClosed(job);

  const reopen = () => {
    const next = buildJob({ closed: false }, job);
    update((d) => putJob(d, next), { label: `Reopened job ${job.name}`, toast: true });
  };

  // Retain filters and anchors from bookmarked job URLs.
  if (tabParam && normalized && normalized !== tabParam) {
    if (legacyDocument) params.delete('view');
    return <Navigate to={{ pathname: jobHref(job.id, normalized), search: params.toString(), hash }} replace />;
  }

  return (
    <div className="page scroll job-page job-detail-page">
      {tab.id !== 'crew' && <PageEvidence jobName={job.name} label={'Surface · '+job.name+' · '+tab.label} scope={{tab:tab.label,coverage:'Job overview and contacts only'}}
        rows={[{name:job.name,status:job.status,address:job.address,start:job.start,end:job.end,progress:job.progress,
          contacts:(L.linksByJob.get(job.id)??[]).map(l=>({role:l.role,name:L.party.get(l.partyId)?.name}))}]}/>}
      <PageHeader
        crumb={<JobBreadcrumb job={job} trail={jobTrail(job, tabs, tab.id)} />}
        title={job.name}
        record={{ collection: 'jobs', id: job.id }}
        actions={
          <>
            {tab.id !== 'schedule' && actions.map(({ id, component: C }) => <C key={id} job={job} />)}
            {!closed && (
              <button type="button" className="btn" onClick={() => setClosing(true)}>
                <Archive size={14} /> Close Job
              </button>
            )}
          </>
        }
      />
      {closed && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/60 px-4 py-2.5 sm:px-6"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <Archive className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 text-sm">
              <div className="font-medium text-foreground">
                This job is closed{job.closedAt ? ` (${fmtDate(job.closedAt)})` : ''}
                {job.closedReason ? ` · ${job.closedReason}` : ''}
              </div>
              <p className="text-xs text-muted-foreground">
                Hidden from active lists, pickers, reports, and alerts. All budgets, notes, tasks, and documents remain readable.
              </p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={reopen} className="shrink-0">
            <RotateCcw className="size-3.5" /> Reopen Job
          </Button>
        </div>
      )}
      <JobSections job={job} tabs={tabs} active={tab.id} replace />
      <div className="detail">
        {Tab ? <Tab job={job} /> : <Overview job={job} go={go} />}
      </div>
      {closing && <CloseJobDialog job={job} onClose={() => setClosing(false)} />}
    </div>
  );
}

/** Route wrapper for /jobs/:id and /jobs/:id/:tab. */
export function JobPage() {
  const { id = '', tab } = useParams();
  const { db } = useStore();
  const job = db.jobs.find((j) => j.id === id);
  if (!job) {
    return (
      <Page title="Job not found" plain>
        <p className="muted">This job doesn't exist. It may have been deleted. <Link to="/jobs" className="text-primary hover:underline">See all jobs</Link></p>
      </Page>
    );
  }
  return <JobDetail key={job.id} job={job} tabParam={tab} />;
}
