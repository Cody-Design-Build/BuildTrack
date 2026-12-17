import { useState, type ComponentType } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Plus, MapPin, Calendar } from 'lucide-react';
import { Page, PageHeader } from '../../components/Layout';
import { JobForm, JobLinkForm } from '../../components/Forms';
import { PartyLink, RoleBadge } from '../../components/Party';
import { Stat } from '../../components/Stat';
import { Breadcrumb, SmartBack } from '../../navigation';
import { jobHref, normalizeJobTab } from '../../urls';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money, pct } from '../../model';
import { JOB_STATUSES, type JobLink, type Job, type JobStatus } from '../../data';
import { jobBilling } from '../../core/money-in/invoices';
import { jobCosts } from '../../core/costing';
import { tint } from '../../colors';
import { costEntries, jobProgress, usePlugins, useSlot } from '../registry';

const pctOf = (a: number, b: number) => (b ? (a / b) * 100 : 0);

/** Billing tab: money-in numbers on top, followed by proposals/COs and invoices/payments from active plugins. */
function JobBillingTab({ job }: { job: Job }) {
  const { db } = useStore();
  const sections = useSlot('jobBilling');
  const b = jobBilling(db, job.id);
  return (
    <div className="b-wrap flex flex-col gap-6">
      <div className="b-summary">
        <Stat label="Contract" value={money(b.contract)} sub="Approved proposals and change orders" />
        <Stat label="Invoiced" value={money(b.billed)} bar={{ pct: pctOf(b.billed, b.contract), color: 'var(--info)' }} sub={`${Math.round(pctOf(b.billed, b.contract))}% of contract`} />
        <Stat label="Received" value={money(b.received)} bar={{ pct: pctOf(b.received, b.billed), color: 'var(--success)' }} sub={`${Math.round(pctOf(b.received, b.billed))}% of invoiced`} />
        <Stat label="Outstanding" value={money(b.outstanding)} tone={b.overdue > 0 ? 'bad' : undefined} sub={b.overdue > 0 ? `${money(b.overdue)} overdue` : 'Invoiced, not yet received'} />
        <Stat label="Left to bill" value={money(b.left)} sub={b.drafts ? `${money(b.drafts)} in drafts` : `${Math.round(pctOf(b.left, b.contract))}% of contract`} />
      </div>
      {sections.map(({ id, component: C }) => <C key={id} job={job} />)}
    </div>
  );
}

/** Costs tab: money-out numbers on top, followed by budget-vs-actual costing and direct cost sections. */
function JobCostsTab({ job }: { job: Job }) {
  const { db } = useStore();
  const sections = useSlot('jobCosts');
  const c = jobCosts(costEntries(db, job.id), db.costCodes);
  return (
    <div className="b-wrap flex flex-col gap-6">
      <div className="b-summary">
        <Stat label="Budgeted cost" value={money(c.budget)} sub={c.price ? `${pct(((c.price - c.budget) / c.price) * 100)} planned margin` : 'From approved budgets'} />
        <Stat label="Committed" value={money(c.committed)} sub="Awarded subcontractor bids" />
        <Stat label="Actual cost" value={money(c.actual)} sub={`${money(c.paid)} paid out so far`} />
        <Stat label="Projected cost" value={money(c.projected)} sub={c.budget ? (c.variance >= 0 ? `${money(c.variance)} under budget` : `${money(-c.variance)} over budget`) : undefined} tone={c.variance < 0 ? 'bad' : undefined} />
        <Stat label="Projected profit" value={money(c.profit)} sub={`${pct(c.margin)} margin`} tone={c.profit < 0 ? 'bad' : undefined} />
      </div>
      {sections.map(({ id, component: C }) => <C key={id} job={job} />)}
    </div>
  );
}

/** Built-in Overview, Billing (when any money-in plugin is on), Costs (when any money-out plugin is on), plus plugin tabs. */
function useJobTabs() {
  const plugins = usePlugins();
  const billingSections = useSlot('jobBilling');
  const costSections = useSlot('jobCosts');
  const tabs: { id: string; label: string; order: number; component: ComponentType<{ job: Job }> | null }[] = [
    { id: 'overview', label: 'Overview', order: 0, component: null },
    ...(billingSections.length ? [{ id: 'billing', label: 'Billing', order: 20, component: JobBillingTab }] : []),
    ...(costSections.length ? [{ id: 'costs', label: 'Costs', order: 30, component: JobCostsTab }] : []),
    ...plugins.flatMap((p) => p.jobTabs ?? []),
  ];
  return tabs.sort((x, y) => x.order - y.order);
}

function Overview({ job, go }: { job: Job; go: (t: string) => void }) {
  const { db, update } = useStore();
  const L = useLookups();
  const [editingLink, setEditingLink] = useState<JobLink | 'new' | null>(null);
  // customers first, then everyone else; accounts before people within a role
  const order = (r: string) => (r === 'Customer' ? 0 : 1);
  const links = [...(L.linksByJob.get(job.id) ?? [])].sort(
    (a, b) => order(a.role) - order(b.role) || a.role.localeCompare(b.role) || Number(L.person.has(a.partyId)) - Number(L.person.has(b.partyId)),
  );
  const billingSections = useSlot('jobBilling');
  const costSections = useSlot('jobCosts');
  const showMoneyStrip = billingSections.length > 0 || costSections.length > 0;
  const summary = useSlot('jobSummary');
  const cards = useSlot('jobOverview');
  const progress = jobProgress(db, job);
  const b = jobBilling(db, job.id);
  const c = jobCosts(costEntries(db, job.id), db.costCodes);
  const contract = b.contract || c.price;
  const profit = contract - c.projected;
  const margin = contract ? (profit / contract) * 100 : NaN;
  const billingTo = billingSections.length > 0 ? jobHref(job.id, 'billing') : undefined;
  const costsTo = costSections.length > 0 ? jobHref(job.id, 'costs') : undefined;

  return (
    <div className="flex flex-col gap-4">
      {showMoneyStrip && (
        <div className="b-summary">
          <Stat label="Contract" value={money(contract)} sub="Approved proposals & COs" to={billingTo} />
          <Stat label="Invoiced" value={money(b.billed)} bar={{ pct: pctOf(b.billed, contract), color: 'var(--info)' }} sub={contract ? `${Math.round(pctOf(b.billed, contract))}% of contract` : 'Not billed yet'} to={billingTo} />
          <Stat
            label="Received"
            value={money(b.received)}
            bar={{ pct: pctOf(b.received, b.billed), color: 'var(--success)' }}
            tone={b.overdue > 0 ? 'bad' : undefined}
            sub={b.overdue > 0 ? `${money(b.overdue)} overdue` : b.outstanding > 0 ? `${money(b.outstanding)} outstanding` : 'Nothing outstanding'}
            to={billingTo}
          />
          <Stat
            label="Projected cost"
            value={money(c.projected)}
            tone={c.variance < 0 ? 'bad' : undefined}
            sub={c.budget ? (c.variance >= 0 ? `${money(c.variance)} under budget` : `${money(-c.variance)} over budget`) : `${money(c.actual)} actual to date`}
            to={costsTo}
          />
          <Stat
            label="Profit"
            value={money(profit)}
            tone={profit < 0 ? 'bad' : undefined}
            sub={contract ? `${pct(margin)} margin` : 'No signed contract yet'}
            to={costsTo}
          />
        </div>
      )}

      <div className="detail-grid">
        <section className="card">
          <div className="card-head"><h2>Job</h2></div>
          <div className="card-body info-list">
            <div>
              <span className="muted j-lbl">Status</span>
              <select
                className="b-input j-status"
                value={job.status}
                onChange={(e) => update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === job.id ? { ...j, status: e.target.value as JobStatus } : j)) }))}
              >
                {JOB_STATUSES.map((s) => <option key={s.name}>{s.name}</option>)}
              </select>
            </div>
            <div><MapPin size={14} /> {job.address || <span className="muted">No address</span>}</div>
            <div><Calendar size={14} /> {job.start} → {job.end}</div>
            <div><span className="muted j-lbl">Progress</span><span className="bar-track"><span className="bar-fill" style={{ width: `${progress}%`, background: 'var(--info)' }} /></span> {progress}%</div>
            <div><span className="muted j-lbl">Contract</span> {contract ? money(contract) : <span className="muted">Not signed yet</span>}</div>
          </div>
        </section>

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

export default function JobDetail({ job, tabParam }: { job: Job; tabParam?: string }) {
  const L = useLookups();
  const nav = useNavigate();
  const [editing, setEditing] = useState(false);
  const actions = useSlot('jobActions');
  const tabs = useJobTabs();
  const normalized = normalizeJobTab(tabParam);
  const tab = tabs.find((t) => t.id === normalized) ?? tabs[0];
  const go = (t: string) => nav(jobHref(job.id, t), { replace: true });
  const status = JOB_STATUSES.find((s) => s.name === job.status);
  const customer = L.customers(job.id)[0];

  // Redirect legacy tab addresses (e.g. /jobs/j2/invoices → /jobs/j2/billing).
  if (tabParam && normalized && normalized !== tabParam) {
    return <Navigate to={jobHref(job.id, normalized)} replace />;
  }

  return (
    <div className="page scroll job-page">
      <PageHeader
        crumb={
          <Breadcrumb
            items={[
              { label: 'Jobs', to: '/jobs' },
              ...(customer ? [{ label: customer.name, to: customer.href }] : []),
              { label: job.name },
            ]}
          />
        }
        title={job.name}
        record={{ collection: 'jobs', id: job.id }}
        actions={
          <>
            {tab.id !== 'schedule' && actions.map(({ id, component: C }) => <C key={id} job={job} />)}
            <button type="button" className="btn" onClick={() => setEditing(true)}><Pencil size={14} /> Edit Job</button>
          </>
        }
      />
      <div className="j-bar">
        <SmartBack fallback={{ to: '/jobs', label: 'All jobs' }} />
        <span className="j-status-pill tint" style={tint(status?.color)}>{job.status}</span>
      </div>
      <nav className="j-tabs" aria-label="Job sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" className={'j-tab' + (t.id === tab.id ? ' active' : '')} onClick={() => go(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <div className="detail">
        {tab.component ? <tab.component job={job} /> : <Overview job={job} go={go} />}
      </div>
      {editing && <JobForm job={job} onClose={() => setEditing(false)} />}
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
