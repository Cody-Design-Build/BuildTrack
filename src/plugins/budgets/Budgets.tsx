import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronDown, Copy, FilePlus2, FileText, Plus } from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Modal, Page } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { useNotable } from '../../notable';
import { needsDraftContext, recordDraftContext } from './reason';
import { useLookups } from '../../lookups';
import { fmtDate, money, uid, pct } from '../../model';
import { jobHref } from '../../urls';
import type { Job } from '../../data';
import { isJobActive, isJobOpen } from '../../jobs';
import { BUDGET_KINDS, BUDGET_STATUSES, type Budget, type BudgetKind, type BudgetStatus } from '../../core/money-in/types';
import { useRememberedChoice } from '../../components/DocLayout';
import { BUDGET_STATUS_COLOR, addBudgets, budgetDisplayName, budgetLabel, budgetTotals, cloneBudget, combinedTotals, createBudget, linesByBudget } from '../../core/money-in/budgets';
import { Pill } from '../../components/Status';

export const StatusPill = ({ status }: { status: BudgetStatus }) => <Pill label={status} color={BUDGET_STATUS_COLOR[status]} />;

const KIND_HINT: Record<BudgetKind, string> = {
  Proposal: 'The main scope of work, or an option to price',
  'Change Order': 'Added or changed work on an agreed job',
};

export function NewBudgetDialog({ kind, jobId: presetJob = '', copy, onClose }: {
  kind: BudgetKind; jobId?: string; copy?: Budget; onClose: () => void;
}) {
  const { db, update } = useStore();
  const L = useLookups();
  const notable = useNotable();
  const nav = useNavigate();
  const [jobId, setJobId] = useState(copy?.jobId ?? presetJob);
  const [reason, setReason] = useState('');
  const [reporter, setReporter] = useState('');
  const [previous, setPrevious] = useState('');
  const jobs = db.jobs
    .filter((j) => isJobOpen(j) || j.id === jobId)
    .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name));
  const related = db.budgets.filter(b => b.jobId === jobId);
  const ask = !!jobId && needsDraftContext(db, jobId, kind);
  const selected = copy?.id || previous;
  const missing = !!selected && !related.some(b => b.id === selected);
  const create = (skip = false) => {
    if (!jobId || missing || (ask && !skip && !reason.trim())) return;
    const id = uid('bud');
    const context = skip ? { skipReason: true } : { internalReason: reason, reportedBy: reporter, previousBudgetId: previous || undefined };
    update(d => {
      const next = copy ? cloneBudget(d, copy.id, id) : createBudget(d, jobId, kind, L.customers(jobId)[0]?.id ?? '', id);
      return recordDraftContext(next, notable, id, context, false);
    });
    onClose();
    nav(`/budgets/${id}`);
  };
  return (
    <Modal title={copy ? `Copy ${budgetLabel(copy)}` : `New ${kind.toLowerCase()}`} onClose={onClose}>
      {copy ? <p className="form-note">The original stays unchanged. The new draft starts with the same lines and document notes.</p> : <>
        <p className="form-note">{KIND_HINT[kind]}.</p>
        <Field label="Job">
          <select value={jobId} onChange={e => {
            setJobId(e.target.value);
            setReason('');
            setReporter('');
            setPrevious('');
          }} autoFocus={!jobId}>
            <option value="">Choose a job…</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </Field>
      </>}
      {ask && <>
        <Field label={kind === 'Change Order' ? 'What prompted this change order?' : 'Why are you preparing another proposal?'}>
          <textarea rows={3} maxLength={1200} value={reason} onChange={e => setReason(e.target.value)}
            placeholder={kind === 'Change Order' ? 'The owner requested two additional outlets.' : 'The customer asked to remove painting to stay within budget.'} />
        </Field>
        <Field label="Source (optional)">
          <input value={reporter} maxLength={200} onChange={e => setReporter(e.target.value)} placeholder="For example, phone call with the owner" />
        </Field>
        {!copy && related.length > 0 && <Field label="Related document (optional)">
          <select value={previous} onChange={e => setPrevious(e.target.value)}>
            <option value="">None selected</option>
            {related.map(b => <option key={b.id} value={b.id}>{budgetLabel(b)} · {b.title || b.status}</option>)}
          </select>
        </Field>}
        <p className="form-note">Only your team sees this note. It appears in the job, customer and document logs.</p>
      </>}
      {missing && <p role="alert">The related document is no longer available. Close and try again.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        {ask && !reason.trim() && !reporter.trim() && !previous && <Button type="button" variant="secondary" disabled={missing} onClick={() => create(true)}>Create without a note</Button>}
        <Button type="button" onClick={() => create()} disabled={!jobId || missing || (ask && !reason.trim())}><FilePlus2 /> Create {kind.toLowerCase()}</Button>
      </div>
    </Modal>
  );
}

export function NewProposalDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  return <NewBudgetDialog kind="Proposal" jobId={jobId} onClose={onClose} />;
}

export function NewChangeOrderDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  return <NewBudgetDialog kind="Change Order" jobId={jobId} onClose={onClose} />;
}

/** One "New" button that asks which kind of budget to start. Disabled until there is a job. */
export function NewBudgetMenu({ jobId, label = 'New', primary = true }: { jobId: string; label?: string; primary?: boolean }) {
  const [creating, setCreating] = useState<BudgetKind>();
  return (
    <>
    {creating && <NewBudgetDialog kind={creating} jobId={jobId} onClose={() => setCreating(undefined)} />}
    <DropdownMenu>
      <DropdownMenuTrigger className={'btn' + (primary ? ' primary' : '')} disabled={!jobId}>
        <Plus size={14} /> {label} <ChevronDown size={14} className="opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        {BUDGET_KINDS.map((k) => (
          <DropdownMenuItem key={k} className="items-start gap-3 py-2" onSelect={() => setCreating(k)}>
            <FilePlus2 className="mt-0.5 size-4 text-muted-foreground" />
            <span className="flex flex-col">
              <span className="font-medium">{k}</span>
              <span className="text-xs text-muted-foreground">{KIND_HINT[k]}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
    </>
  );
}

type GroupBy = 'status' | 'kind' | 'job' | 'none';
type SortKey = 'number' | 'title' | 'job' | 'customer' | 'status' | 'price' | 'updated';
const GROUP_LABEL: Record<GroupBy, string> = { status: 'Status', kind: 'Type', job: 'Job', none: 'None' };
// approved first, since that's the signed work
const STATUS_ORDER: BudgetStatus[] = ['Approved', 'Sent', 'Draft', 'Declined', 'Void'];

/**
 * A list of budgets that can be grouped (by status, type or job) and sorted. Group rows show
 * totals: grouped by status they add up the group, otherwise they show what's approved in it.
 */
function BudgetList({ budgets, showJob, groups, storageKey, defaultSort, toolbar, actions }: {
  budgets: Budget[];
  showJob?: boolean;
  groups: GroupBy[];
  storageKey: string;
  defaultSort: { key: SortKey; dir: 1 | -1 };
  toolbar?: ReactNode;
  actions?: ReactNode; // right-hand end of the toolbar, after Group by
}) {
  const { db } = useStore();
  const L = useLookups();
  const [copy, setCopy] = useState<Budget>();
  const [groupBy, setGroupBy] = useRememberedChoice<GroupBy>(storageKey, groups, groups[0]);
  const [sort, setSort] = useState(defaultSort);
  const byBudget = useMemo(() => linesByBudget(db), [db]);
  const t = (b: Budget) => budgetTotals(byBudget, b);

  const keyOf: Record<SortKey, (b: Budget) => string | number> = {
    number: (b) => b.number.split('-').map((x) => x.padStart(6, '0')).join('-'),
    title: (b) => budgetDisplayName(b).toLowerCase(),
    job: (b) => L.job.get(b.jobId)?.name ?? '',
    customer: (b) => L.party.get(b.partyId)?.name ?? '',
    status: (b) => STATUS_ORDER.indexOf(b.status),
    price: (b) => t(b).price,
    updated: (b) => b.updated,
  };
  const rows = [...budgets].sort((a, b) => {
    const x = keyOf[sort.key](a);
    const y = keyOf[sort.key](b);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
  });
  const sections: { key: string; label: ReactNode; rows: Budget[] }[] =
    groupBy === 'status'
      ? STATUS_ORDER.map((st) => ({ key: st, label: <StatusPill status={st} />, rows: rows.filter((b) => b.status === st) }))
      : groupBy === 'kind'
        ? BUDGET_KINDS.map((k) => ({ key: k, label: <b>{k === 'Proposal' ? 'Proposals' : 'Change orders'}</b>, rows: rows.filter((b) => b.kind === k) }))
        : groupBy === 'job'
          ? [...new Set(rows.map((b) => b.jobId))]
              .sort((x, y) => (L.job.get(x)?.name ?? '').localeCompare(L.job.get(y)?.name ?? ''))
              .map((jid) => ({
                key: jid,
                label: (
                  <>
                    <Link to={jobHref(jid, 'estimating')} className="font-semibold hover:underline">{L.job.get(jid)?.name ?? 'No job'}</Link>
                    <span className="muted small-text ml-2">{L.customerName(jid)}</span>
                  </>
                ),
                rows: rows.filter((b) => b.jobId === jid),
              }))
          : [{ key: 'all', label: null, rows }];

  const labelCols = showJob ? 4 : 3;
  const Th = ({ k, children, className = '' }: { k: SortKey; children: string; className?: string }) => (
    <th className={className} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="inline-flex items-center gap-1 font-[inherit] uppercase"
        onClick={() => setSort((x) => ({ key: k, dir: x.key === k ? (x.dir === 1 ? -1 : 1) : k === 'price' || k === 'updated' ? -1 : 1 }))}
      >
        {children}
        {sort.key === k && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
    </th>
  );

  return (
    <>
      {copy && <NewBudgetDialog kind={copy.kind} copy={copy} onClose={() => setCopy(undefined)} />}
      <div className="toolbar b-toolbar flex-wrap">
        {toolbar}
        <span className="grow" />
        {groups.length > 1 && (
          <label className="inline-flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Group by</span>
            <select className="btn select-btn" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group by">
              {groups.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}
            </select>
          </label>
        )}
        {actions}
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <Th k="title">Proposal</Th>
              {showJob && <Th k="job">Job</Th>}
              <Th k="customer">To</Th>
              <Th k="status">Status</Th>
              <th className="num">Cost</th>
              <Th k="price" className="num">Price</Th>
              <th className="num">Margin</th>
              <Th k="updated">Updated</Th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          {sections.filter((sec) => sec.rows.length > 0).map((sec) => {
            const sum = combinedTotals(byBudget, sec.rows);
            const approved = sec.rows.filter((b) => b.status === 'Approved');
            const approvedPrice = addBudgets(byBudget, approved, 'price');
            return (
              <tbody key={sec.key}>
                {sec.label && (
                  <tr className="b-group">
                    <td colSpan={labelCols}>
                      <span className="inline-flex items-center gap-2">
                        {sec.label}
                        <span className="muted small-text">{sec.rows.length}</span>
                        {groupBy === 'status'
                          ? <b className="tabular-nums">{money(sum.price)}</b>
                          : approved.length > 0 && <span className="muted small-text">· {money(approvedPrice)} approved</span>}
                      </span>
                    </td>
                    {groupBy === 'status' ? (
                      <>
                        <td className="num">{money(sum.cost)}</td>
                        <td className="num bold">{money(sum.price)}</td>
                        <td className="num">{pct(sum.margin)}</td>
                      </>
                    ) : <td colSpan={3} />}
                    <td colSpan={2} />
                  </tr>
                )}
                {sec.rows.map((b) => {
                  const bt = t(b);
                  return (
                    <tr key={b.id} className={b.status === 'Declined' || b.status === 'Void' ? 'text-muted-foreground' : ''}>
                      <td className="bt-wrap">
                        <Link to={`/budgets/${b.id}`} className="font-medium text-primary hover:underline"><FileText size={13} className="mr-1 inline" />{budgetDisplayName(b)}</Link>
                        {b.title.trim() && <div className="text-xs text-muted-foreground">{b.kind} #{b.number}</div>}
                      </td>
                      {showJob && <td><Link to={jobHref(b.jobId, b.kind === 'Proposal' ? 'estimating' : 'change-orders')} className="hover:underline">{L.job.get(b.jobId)?.name}</Link></td>}
                      <td>{L.party.get(b.partyId)?.name}</td>
                      <td><StatusPill status={b.status} /></td>
                      <td className="num">{money(bt.cost)}</td>
                      <td className="num bold">{money(bt.price)}</td>
                      <td className="num">{pct(bt.margin)}</td>
                      <td className="whitespace-nowrap">{fmtDate(b.updated)}</td>
                      <td className="center">
                        <button type="button" className="icon-btn" title="Clone as a new draft" aria-label={`Clone ${budgetDisplayName(b)}`} onClick={() => setCopy(b)}><Copy size={14} /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
        {rows.length === 0 && <div className="wt-empty">No proposals or change orders match.</div>}
      </div>
    </>
  );
}

/** One document kind within Estimating. */
export function JobBudgets({ job, kind }: { job: Job; kind: BudgetKind }) {
  const { db } = useStore();
  const budgets = db.budgets.filter((b) => b.jobId === job.id && b.kind === kind);
  const [creating, setCreating] = useState(false);
  const title = kind === 'Proposal' ? 'Proposals' : 'Change orders';
  const action = <>
    <Button onClick={() => setCreating(true)}><Plus /> New {kind.toLowerCase()}</Button>
    {creating && <NewBudgetDialog jobId={job.id} kind={kind} onClose={() => setCreating(false)} />}
  </>;
  const byBudget = useMemo(() => linesByBudget(db), [db]);
  if (budgets.length === 0) {
    return (
      <section>
        <div className="toolbar b-toolbar">
          <h2 className="text-base font-semibold">{title}</h2>
          <span className="grow" />
          {action}
        </div>
        <div className="card b-empty">
          <p>No {title.toLowerCase()} yet.</p>
        </div>
      </section>
    );
  }
  const approved = addBudgets(byBudget, budgets.filter((b) => b.status === 'Approved'), 'price');
  return (
    <section>
      <BudgetList
        budgets={budgets}
        groups={['status', 'none']}
        storageKey="buildtrack-job-budgets-group"
        defaultSort={{ key: 'number', dir: 1 }}
        toolbar={
          <>
            <h2 className="text-base font-semibold">{title}</h2>
            <span className="muted small-text">{budgets.length} · {money(approved)} approved</span>
          </>
        }
        actions={action}
      />
    </section>
  );
}

/** Proposals & change orders tab inside the company-level Money page. Filters stay in the URL. */
export function MoneyBudgets() {
  const { db } = useStore();
  const L = useLookups();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const kind = (BUDGET_KINDS.includes(params.get('kind') as BudgetKind) ? params.get('kind') : '') as BudgetKind | '';
  const status = (BUDGET_STATUSES.includes(params.get('status') as BudgetStatus) ? params.get('status') : '') as BudgetStatus | '';
  const jobId = params.get('job') ?? '';
  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };
  const byBudget = useMemo(() => linesByBudget(db), [db]);

  const rows = db.budgets.filter((b) => {
    if (kind && b.kind !== kind) return false;
    if (status && b.status !== status) return false;
    if (jobId && b.jobId !== jobId) return false;
    if (!q) return true;
    return [budgetLabel(b), b.title, L.job.get(b.jobId)?.name, L.party.get(b.partyId)?.name].join(' ').toLowerCase().includes(q.toLowerCase());
  });
  const approvedTotal = addBudgets(byBudget, rows.filter((b) => b.status === 'Approved'), 'price');
  const jobsWithBudgets = db.jobs.filter((j) => db.budgets.some((b) => b.jobId === j.id));

  return (
    <BudgetList
      budgets={rows}
      showJob
      groups={['job', 'status', 'kind', 'none']}
      storageKey="buildtrack-budgets-group"
      defaultSort={{ key: 'updated', dir: -1 }}
      toolbar={
        <>
          <SearchInput compact value={q} onChange={(v) => setParam('q', v)} placeholder="Search proposals & COs" />
          <select className="btn select-btn" value={kind} onChange={(e) => setParam('kind', e.target.value)} aria-label="Type">
            <option value="">All types</option>
            {BUDGET_KINDS.map((k) => <option key={k}>{k}</option>)}
          </select>
          <select className="btn select-btn" value={status} onChange={(e) => setParam('status', e.target.value)} aria-label="Status">
            <option value="">All statuses</option>
            {BUDGET_STATUSES.map((s) => <option key={s}>{s}</option>)}
          </select>
          <select className="btn select-btn" value={jobId} onChange={(e) => setParam('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {jobsWithBudgets.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
          <span className="muted small-text">{rows.length} · {money(approvedTotal)} approved</span>
        </>
      }
    />
  );
}

export default function Budgets() {
  const [params] = useSearchParams();
  const [creating, setCreating] = useState<BudgetKind | null>(null);
  return (
    <Page
      title="Proposals & Change Orders"
      plain
      actions={
        <>
          <Button variant="outline" onClick={() => setCreating('Change Order')}>
            <Plus /> New Change Order
          </Button>
          <Button onClick={() => setCreating('Proposal')}>
            <Plus /> New Proposal
          </Button>
        </>
      }
      after={creating && <NewBudgetDialog kind={creating} jobId={params.get('job') ?? undefined} onClose={() => setCreating(null)} />}
    >
      <MoneyBudgets />
    </Page>
  );
}
