import { PageEvidence } from '../../components/PageEvidence';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  ChevronDown,
  ChevronRight,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  User,
  MapPin,
  Columns3,
  List,
  Eye,
  EyeOff,
} from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { JobForm } from '../../components/Forms';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, money, plural } from '../../model';
import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { isJobClosed, isJobOpen } from '../../jobs';
import { jobHref, normalizeJobTab } from '../../urls';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusDot } from '../../components/Status';
import {
  ALL_JOB_STATUSES,
  areAllStatusesVisible,
  boardColumns,
  formatJobSort,
  nextJobSort,
  parseClosedFilter,
  parseJobSort,
  parseVisibleStatuses,
  selectJobs,
  toggleJobStatus,
  type JobClosedFilter,
  type JobSort,
  type JobSortField,
} from './jobs-view';

const STATUS_PREF_PREFIX = 'buildtrack.jobs.visibleStatuses';

function statusPrefKey(userId: string): string {
  return `${STATUS_PREF_PREFIX}:${userId || 'default'}`;
}

function readVisibleStatuses(userId: string): JobStatus[] {
  try {
    const raw = localStorage.getItem(statusPrefKey(userId));
    if (!raw) return [...ALL_JOB_STATUSES];
    return parseVisibleStatuses(JSON.parse(raw));
  } catch {
    return [...ALL_JOB_STATUSES];
  }
}

function writeVisibleStatuses(userId: string, statuses: readonly JobStatus[]) {
  try {
    localStorage.setItem(statusPrefKey(userId), JSON.stringify(statuses));
  } catch {
    // storage unavailable
  }
}

function SortHeader({
  label,
  field,
  sort,
  align = 'left',
  onSort,
}: {
  label: string;
  field: JobSortField;
  sort: JobSort;
  align?: 'left' | 'right';
  onSort: (field: JobSortField) => void;
}) {
  const active = sort.field === field;
  const Icon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th
      className={align === 'right' ? 'num' : undefined}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={cn(
          'inline-flex items-center gap-1 font-inherit uppercase tracking-inherit transition-colors hover:text-foreground',
          align === 'right' && 'ml-auto flex-row-reverse',
          active ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        <span>{label}</span>
        <Icon className={cn('size-3 shrink-0', !active && 'opacity-50')} />
      </button>
    </th>
  );
}

function closedMeta(job: Job): string {
  const parts = [job.closedAt ? `Closed ${fmtDate(job.closedAt)}` : 'Closed', job.closedReason?.trim()].filter(Boolean);
  return parts.join(' · ');
}

function JobCard({ job }: { job: Job }) {
  const L = useLookups();
  const { update } = useStore();
  const [open, setOpen] = useState(false);
  const customer = L.customers(job.id)[0];
  const href = jobHref(job.id);
  const closed = isJobClosed(job);
  const meta = closed ? closedMeta(job) : '';
  return (
    <div
      className={cn(
        'group/card shrink-0 cursor-grab rounded-lg border bg-card p-3 shadow-xs transition-shadow hover:shadow-md active:cursor-grabbing',
        closed && 'border-dashed bg-muted/35 opacity-85',
      )}
      draggable
      onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}
    >
      <div className="flex items-start gap-2">
        <Link
          to={href}
          className="min-w-0 flex-1 text-sm font-semibold leading-snug text-foreground hover:text-primary"
        >
          {job.name}
        </Link>
        {closed && (
          <Badge variant="secondary" className="shrink-0 text-[10px] font-medium text-muted-foreground" title={meta}>
            Closed
          </Badge>
        )}
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? 'Hide details' : 'Show details'}
          aria-expanded={open}
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
      </div>
      {closed && (job.closedAt || job.closedReason) && (
        <div className="mt-1 truncate text-[11px] text-muted-foreground" title={meta}>
          {meta}
        </div>
      )}
      {customer && (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <User className="size-3 shrink-0" />
          <Link to={customer.href} className="truncate hover:text-foreground">
            {customer.name}
          </Link>
        </div>
      )}
      {job.address && (
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <MapPin className="size-3 shrink-0" />
          <span className="truncate">{job.address}</span>
        </div>
      )}
      {job.total > 0 && (
        <div className="mt-2.5 flex items-center justify-between border-t pt-2 text-xs">
          <span className="font-semibold tabular-nums text-foreground">{money(job.total)}</span>
          <Link
            to={href}
            className="inline-flex items-center gap-1 font-medium text-muted-foreground opacity-0 transition-opacity hover:text-primary group-hover/card:opacity-100"
          >
            Open <ArrowRight className="size-3" />
          </Link>
        </div>
      )}
      {open && (
        <div className="mt-2.5 border-t pt-2.5" onClick={(e) => e.stopPropagation()}>
          <Select
            value={job.status}
            onValueChange={(v) =>
              update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === job.id ? { ...j, status: v as JobStatus } : j)) }))
            }
          >
            <SelectTrigger className="h-7 text-xs" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JOB_STATUSES.map((st) => (
                <SelectItem key={st.name} value={st.name}>
                  <StatusDot status={st.name} /> {st.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

export default function Jobs() {
  const { db, update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const userId = meOf(db)?.id ?? 'default';
  const [visibleStatuses, setVisibleStatuses] = useState<JobStatus[]>(() => readVisibleStatuses(userId));
  const [hideEmpty, setHideEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Job | null>(null);
  const [creating, setCreating] = useState<JobStatus | null>(null);
  const [over, setOver] = useState<string>('');

  // Reload per-user saved status toggles whenever the signed-in user changes.
  useEffect(() => {
    setVisibleStatuses(readVisibleStatuses(userId));
  }, [userId]);

  const legacyJob = params.get('job');
  useEffect(() => {
    if (params.get('new')) {
      setCreating('Lead');
      setParams((p) => {
        p.delete('new');
        return p;
      }, { replace: true });
    }
  }, [params, setParams]);

  if (legacyJob) {
    return <Navigate to={jobHref(legacyJob, normalizeJobTab(params.get('tab')))} replace />;
  }

  const q = params.get('q') ?? '';
  const view: 'list' | 'kanban' = params.get('view') === 'kanban' || params.get('view') === 'board' ? 'kanban' : 'list';
  const closedFilter: JobClosedFilter = parseClosedFilter(params.get('closed'));
  const sort = parseJobSort(params.get('sort'));
  const allOn = areAllStatusesVisible(visibleStatuses);
  const visibleSet = new Set(visibleStatuses);

  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };

  const handleToggleStatus = (status: JobStatus) => {
    setVisibleStatuses((prev) => {
      const next = toggleJobStatus(prev, status);
      writeVisibleStatuses(userId, next);
      return next;
    });
  };

  const handleShowAll = () => {
    const all = [...ALL_JOB_STATUSES];
    setVisibleStatuses(all);
    writeVisibleStatuses(userId, all);
  };

  const handleSort = (field: JobSortField) => {
    setParam('sort', formatJobSort(nextJobSort(sort, field)));
  };

  const searchHaystack = (j: Job) => [j.name, j.address, ...L.customers(j.id).map((c) => c.name), j.closedReason ?? ''].join(' ');
  const customerName = (id: string) => L.customerName(id);

  const allSearchMatched = selectJobs(db.jobs, {
    query: q,
    statuses: ALL_JOB_STATUSES,
    closedFilter: 'all',
    sort,
    customerName,
    searchHaystack,
  });
  const openCount = allSearchMatched.filter(isJobOpen).length;
  const closedCount = allSearchMatched.length - openCount;

  const searchMatched =
    closedFilter === 'all'
      ? allSearchMatched
      : allSearchMatched.filter(closedFilter === 'closed' ? isJobClosed : isJobOpen);

  const jobs = selectJobs(db.jobs, {
    query: q,
    statuses: visibleStatuses,
    closedFilter,
    sort,
    customerName,
    searchHaystack,
  });

  const countByStatus = new Map<JobStatus, number>();
  for (const j of searchMatched) {
    countByStatus.set(j.status, (countByStatus.get(j.status) ?? 0) + 1);
  }

  const move = (id: string, status: JobStatus) => {
    if (!id) return;
    const current = db.jobs.find((j) => j.id === id);
    if (!current || current.status === status) return;
    update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, status } : j)) }));
  };

  const columns = boardColumns(jobs, { statuses: visibleStatuses, hideEmpty });

  return (
    <div className="page fill">
      <PageEvidence label="Surface · Jobs" scope={{view,query:q,statuses:visibleStatuses,closedFilter,sort}}
        rows={jobs.map(({name,address,status,start,end,progress})=>({name,address,status,start,end,progress}))}/>
      <PageHeader
        title="Jobs"
        actions={
          <Button onClick={() => setCreating('Lead')}>
            <Plus /> New job
          </Button>
        }
      />
      <div className="flex flex-col gap-2.5 px-4 pb-3 sm:px-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Tabs value={view} onValueChange={(v) => setParam('view', v === 'kanban' ? 'kanban' : '')}>
            <TabsList>
              <TabsTrigger value="list">
                <List /> List
              </TabsTrigger>
              <TabsTrigger value="kanban">
                <Columns3 /> Board
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <SearchInput value={q} onChange={(v) => setParam('q', v)} placeholder="Search jobs" className="w-auto flex-1" />
          <Tabs
            value={closedFilter}
            onValueChange={(v) => setParam('closed', v === 'open' ? '' : v)}
            aria-label="Job state filter"
          >
            <TabsList>
              <TabsTrigger value="open">Open ({openCount})</TabsTrigger>
              <TabsTrigger value="closed">Closed ({closedCount})</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
          {view === 'kanban' && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" className={cn(hideEmpty && 'bg-muted')} aria-pressed={hideEmpty} onClick={() => setHideEmpty((h) => !h)}>
                {hideEmpty ? <Eye /> : <EyeOff />} {hideEmpty ? 'Show empty' : 'Hide empty'}
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Status filter">
          <button
            type="button"
            aria-pressed={allOn}
            onClick={handleShowAll}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
              allOn
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-card text-foreground hover:bg-muted',
            )}
          >
            <span>All</span>
            <span className={cn('tabular-nums text-[11px]', allOn ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
              {searchMatched.length}
            </span>
          </button>

          {JOB_STATUSES.map((st) => {
            const on = visibleSet.has(st.name);
            const count = countByStatus.get(st.name) ?? 0;
            return (
              <button
                key={st.name}
                type="button"
                aria-pressed={on}
                onClick={() => handleToggleStatus(st.name)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all',
                  on
                    ? 'border-border bg-card text-foreground shadow-2xs hover:border-foreground/30'
                    : 'border-transparent bg-muted/50 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground',
                )}
              >
                <StatusDot status={st.name} className={cn('size-2', !on && 'opacity-35')} />
                <span>{st.name}</span>
                <span className={cn('tabular-nums text-[11px]', on ? 'text-muted-foreground' : 'text-muted-foreground/50')}>
                  {count}
                </span>
              </button>
            );
          })}

          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {allOn ? plural(jobs.length, 'job') : `${jobs.length} of ${plural(searchMatched.length, 'job')}`}
          </span>
        </div>
      </div>

      {view === 'kanban' ? (
        <div className="kanban">
          {columns.map((s) => {
            const list = jobs.filter((j) => j.status === s.name);
            const isCollapsed = collapsed[s.name];
            const value = list.reduce((a, j) => a + j.total, 0);
            return (
              <div
                key={s.name}
                className={'k-col' + (over === s.name ? ' over' : '') + (isCollapsed ? ' collapsed' : '')}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(s.name);
                }}
                onDragLeave={() => setOver('')}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver('');
                  move(e.dataTransfer.getData('text/plain'), s.name);
                }}
              >
                <div className="k-head">
                  <button
                    type="button"
                    className="k-toggle"
                    aria-label={isCollapsed ? 'Expand column' : 'Collapse column'}
                    onClick={() => setCollapsed((c) => ({ ...c, [s.name]: !c[s.name] }))}
                  >
                    <ChevronRight size={14} className={cn('transition-transform', !isCollapsed && 'rotate-90')} />
                  </button>
                  <StatusDot status={s.name} />
                  <span className="k-title truncate">{s.name}</span>
                  {value > 0 && <span className="text-xs font-normal tabular-nums text-muted-foreground">{money(value)}</span>}
                  <span className="k-count">{list.length}</span>
                </div>
                {!isCollapsed && (
                  <div className="k-body">
                    {list.map((j) => (
                      <JobCard key={j.id} job={j} />
                    ))}
                    {list.length === 0 && <div className="k-empty">Drop jobs here</div>}
                  </div>
                )}
              </div>
            );
          })}
          {columns.length === 0 && <div className="wt-empty w-full">No jobs match your filters.</div>}
        </div>
      ) : (
        <div className="table-wrap mx-4 mb-4 rounded-xl border bg-card sm:mx-6">
          <table className="grid-table w-full">
            <thead>
              <tr>
                <SortHeader label="Job" field="name" sort={sort} onSort={handleSort} />
                <SortHeader label="Customer" field="customer" sort={sort} onSort={handleSort} />
                <th>Address</th>
                <SortHeader label="Status" field="pipeline" sort={sort} onSort={handleSort} />
                <SortHeader label="Total" field="total" sort={sort} align="right" onSort={handleSort} />
              </tr>
            </thead>
            <tbody>
              {jobs.map((j, idx) => {
                const statusChanged = sort.field === 'pipeline' && idx > 0 && jobs[idx - 1].status !== j.status;
                const closed = isJobClosed(j);
                const meta = closed ? closedMeta(j) : '';
                return (
                  <tr
                    key={j.id}
                    onClick={() => nav(jobHref(j.id))}
                    className={cn(
                      'clickable',
                      statusChanged && 'border-t-2 border-border',
                      closed && 'bg-muted/25 text-muted-foreground',
                    )}
                  >
                    <td className="font-medium text-foreground">
                      <div className="flex items-center gap-2">
                        <span className={cn('truncate', closed && 'text-muted-foreground')} title={j.name}>{j.name}</span>
                        {closed && (
                          <Badge variant="secondary" className="shrink-0 text-[10px] font-medium text-muted-foreground" title={meta}>
                            Closed
                          </Badge>
                        )}
                      </div>
                      {closed && (j.closedAt || j.closedReason) && (
                        <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground" title={meta}>
                          {meta}
                        </span>
                      )}
                    </td>
                    <td className="text-muted-foreground">{L.customerName(j.id)}</td>
                    <td className="text-muted-foreground">{j.address}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Select value={j.status} onValueChange={(v) => move(j.id, v as JobStatus)}>
                        <SelectTrigger
                          className="h-7 w-auto gap-1.5 rounded-full border-border/80 bg-background px-2.5 text-xs font-medium shadow-none hover:bg-muted/60"
                          aria-label={`Status for ${j.name}`}
                        >
                          <SelectValue>
                            <span className="inline-flex items-center gap-1.5">
                              <StatusDot status={j.status} className="size-1.5" />
                              <span>{j.status}</span>
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {JOB_STATUSES.map((st) => (
                            <SelectItem key={st.name} value={st.name}>
                              <StatusDot status={st.name} /> {st.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="num tabular-nums">{j.total ? money(j.total) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {jobs.length === 0 && (
            <div className="wt-empty">
              {visibleStatuses.length === 0 ? (
                <span>
                  All statuses are hidden.{' '}
                  <button type="button" className="font-medium text-primary hover:underline" onClick={handleShowAll}>
                    Show all
                  </button>
                </span>
              ) : closedFilter === 'closed' && closedCount === 0 ? (
                'No closed jobs.'
              ) : closedFilter === 'open' && closedCount > 0 && openCount === 0 ? (
                <span>
                  No open jobs match.{' '}
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => setParam('closed', 'closed')}>
                    View {plural(closedCount, 'closed job')}
                  </button>
                </span>
              ) : (
                'No jobs match your filters.'
              )}
            </div>
          )}
        </div>
      )}
      {editing && <JobForm job={editing} onClose={() => setEditing(null)} />}
      {creating && <JobForm defaultStatus={creating} onClose={() => setCreating(null)} />}
    </div>
  );
}
