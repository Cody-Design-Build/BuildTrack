import { PageEvidence } from '../../components/PageEvidence';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  User,
  MapPin,
  Columns3,
  GripVertical,
  FoldVertical, UnfoldVertical, ChevronDown,
  FoldHorizontal,
  UnfoldHorizontal,
  List,
  Eye,
  EyeOff,
} from 'lucide-react';
import { tone } from '../../colors';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuCheckboxItem } from '@/components/ui/dropdown-menu';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { JobForm } from '../../components/Forms';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, money, plural } from '../../model';
import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { contractTotal, isJobClosed, isJobOpen } from '../../jobs';
import { jobHref, normalizeJobTab } from '../../urls';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { JobStatusSelect } from './JobStatusSelect';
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
      <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5">
        <JobStatusSelect job={job} />
        {job.total !== undefined && job.total > 0 && <span className="text-sm font-semibold tabular-nums">{money(job.total)}</span>}
      </div>
    </div>
  );
}

function contractLabel(rows: readonly Job[]) {
  const value = contractTotal(rows);
  return value === undefined ? 'Restricted' : money(value);
}

export default function Jobs() {
  const { db, update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const userId = meOf(db)?.id ?? 'default';
  const [visibleStatuses, setVisibleStatuses] = useState<JobStatus[]>(() => readVisibleStatuses(userId));
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [hideEmpty, setHideEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Job | null>(null);
  const [creating, setCreating] = useState<JobStatus | null>(null);
  const [draggedJob, setDraggedJob] = useState<Job | null>(null);
  const endDrag = () => {
    setDraggedJob(null);
    setOver('');
  };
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

  const grouping = params.get('group');
  const groupBy = grouping === 'customer' || grouping === 'none' ? grouping : 'status';
  const buckets = new Map<string, Job[]>();
  if (view === 'list') {
    for (const job of jobs) {
      const key = groupBy === 'status' ? job.status : groupBy === 'customer' ? L.customers(job.id)[0]?.id ?? '' : '';
      const rows = buckets.get(key) ?? [];
      rows.push(job);
      buckets.set(key, rows);
    }
  }
  const groups = Array.from(buckets, ([key, rows]) => ({
    key, rows,
    label: groupBy === 'customer' ? customerName(rows[0].id) || 'No customer' : key,
    stage: groupBy === 'status' ? JOB_STATUSES.find(s => s.name === key) : undefined,
  }));
  if (groupBy === 'status') {
    groups.sort((a, b) => ALL_JOB_STATUSES.indexOf(a.rows[0].status) - ALL_JOB_STATUSES.indexOf(b.rows[0].status));
    if (sort.field === 'pipeline' && sort.dir === 'desc') groups.reverse();
    // Append empty targets so the existing rows stay under the pointer.
    if (draggedJob) {
      for (const stage of JOB_STATUSES) {
        if (visibleSet.has(stage.name) && !buckets.has(stage.name)) {
          groups.push({ key: stage.name, label: stage.name, stage, rows: [] });
        }
      }
    }
  } else if (groupBy === 'customer') {
    groups.sort((a, b) => a.label.localeCompare(b.label));
    if (sort.field === 'customer' && sort.dir === 'desc') groups.reverse();
  }

  const columns = boardColumns(jobs, { statuses: visibleStatuses, hideEmpty });

  const setColumnsCollapsed = (value: boolean) => {
    setCollapsed((previous) => ({
      ...previous,
      ...Object.fromEntries(columns.map(({ name }) => [name, value])),
    }));
  };

  return (
    <div className="page fill jobs-page">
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
        <div className="jobs-tools flex flex-wrap items-center gap-2">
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
          <SearchInput value={q} onChange={(v) => setParam('q', v)} placeholder="Search jobs" className="min-w-48 flex-1" />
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
          {view === 'list' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="px-2">{allOn ? 'All stages' : visibleStatuses.length + ' stages'} <ChevronDown /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={handleShowAll}>Show all stages</DropdownMenuItem>
                  {JOB_STATUSES.map(({ name }) => (
                    <DropdownMenuCheckboxItem key={name} checked={visibleSet.has(name)}
                      onSelect={e => e.preventDefault()} onCheckedChange={() => handleToggleStatus(name)}>
                      <StatusDot status={name} /> {name}
                      <span className="ml-auto text-muted-foreground">{countByStatus.get(name) ?? 0}</span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <label className="flex items-center gap-1 text-xs text-muted-foreground">
                Group by
                <select className="h-9 rounded-md border bg-card px-1 text-sm text-foreground" value={groupBy}
                  onChange={e => { setFolded(new Set()); setParam('group', e.target.value); }}>
                  <option value="status">Status</option>
                  <option value="customer">Customer</option>
                  <option value="none">None</option>
                </select>
              </label>
              {groupBy !== 'none' && <>
                <Button variant="outline" size="icon" title="Collapse all" aria-label="Collapse all"
                  disabled={!groups.some(g => !folded.has(g.key))}
                  onClick={() => setFolded(new Set(groups.map(g => g.key)))}><FoldVertical /></Button>
                <Button variant="outline" size="icon" title="Expand all" aria-label="Expand all"
                  disabled={!groups.some(g => folded.has(g.key))}
                  onClick={() => setFolded(new Set())}><UnfoldVertical /></Button>
              </>}
            </div>
          )}
          {view === 'kanban' && (
            <>
              <div role="group" aria-label="Board columns" className="inline-flex">
                <Button variant="outline" className="rounded-r-none px-3" disabled={!columns.some(s => !collapsed[s.name])}
                  onClick={() => setColumnsCollapsed(true)}>
                  <FoldHorizontal /> Collapse all
                </Button>
                <Button variant="outline" className="-ml-px rounded-l-none px-3" disabled={!columns.some(s => collapsed[s.name])}
                  onClick={() => setColumnsCollapsed(false)}>
                  <UnfoldHorizontal /> Expand all
                </Button>
              </div>
              <Button variant="outline" className={cn(hideEmpty && 'bg-muted')} aria-pressed={hideEmpty} onClick={() => setHideEmpty((h) => !h)}>
                {hideEmpty ? <Eye /> : <EyeOff />} {hideEmpty ? 'Show empty' : 'Hide empty'}
              </Button>
            </>
          )}
        </div>

        {view === 'kanban' && <div className="jobs-stages" role="group" aria-label="Status filter">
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
            <span>All stages</span>
            <span className={cn('tabular-nums text-[11px]', allOn ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
              {allOn ? jobs.length : `${jobs.length}/${searchMatched.length}`}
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

        </div>}
      </div>

      {view === 'kanban' ? (
        <div className="kanban">
          {columns.map((s) => {
            const list = jobs.filter((j) => j.status === s.name);
            const isCollapsed = collapsed[s.name];
            const value = contractTotal(list);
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
                <button
                  type="button"
                  className="k-head"
                  aria-expanded={!isCollapsed}
                  aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${s.name}, ${plural(list.length, 'job')}`}
                  onClick={() => setCollapsed((c) => ({ ...c, [s.name]: !c[s.name] }))}
                >
                  <ChevronRight size={16} className={cn('k-toggle transition-transform', !isCollapsed && 'rotate-90')} />
                  <StatusDot status={s.name} />
                  <span className="k-title">{s.name}</span>
                  <span className="k-count">{list.length}</span>
                  {!isCollapsed && value !== undefined && value > 0 && <span className="ml-auto text-xs font-medium tabular-nums text-muted-foreground">{money(value)}</span>}
                </button>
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
            <colgroup><col className="w-[40%]" /><col /><col className="w-48" /><col className="w-32" /></colgroup>
            <thead>
              <tr>
                <SortHeader label="Job" field="name" sort={sort} onSort={handleSort} />
                <SortHeader label="Customer" field="customer" sort={sort} onSort={handleSort} />
                <SortHeader label="Status" field="pipeline" sort={sort} onSort={handleSort} />
                <SortHeader label="Total" field="total" sort={sort} align="right" onSort={handleSort} />
              </tr>
            </thead>
            {groups.map(({ key, label, stage, rows }) => (
            <tbody key={key}
              className={draggedJob && over === key ? 'jobs-drop-target' : undefined}
              onDragOver={e => {
                if (!stage || !draggedJob || draggedJob.status === stage.name) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setOver(key);
              }}
              onDragLeave={e => {
                if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver('');
              }}
              onDrop={e => {
                if (!stage || !draggedJob) return;
                e.preventDefault();
                move(draggedJob.id, stage.name);
                endDrag();
              }}
            >
              {groupBy !== 'none' && (
                <tr className="jobs-group">
                  <td colSpan={4}>
                    <button type="button" aria-expanded={!folded.has(key)}
                      style={{ borderLeftColor: tone(stage?.color), backgroundColor: `color-mix(in oklab, ${tone(stage?.color)} 10%, var(--card))` }}
                      className="flex h-8 w-full items-center gap-2 border-l-[3px] pl-2 pr-4 text-sm font-semibold hover:brightness-105"
                      onClick={() => setFolded(previous => {
                        const next = new Set(previous);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })}>
                      <ChevronRight size={14} className={cn('shrink-0', !folded.has(key) && 'rotate-90')} />
                      <span className="truncate">{label}</span>
                      <span className="text-xs font-medium text-muted-foreground">{rows.length}</span>
                      <span className="ml-auto tabular-nums">{contractLabel(rows)}</span>
                    </button>
                  </td>
                </tr>
              )}
              {!folded.has(key) && rows.map((j) => {
                const closed = isJobClosed(j);
                const meta = closed ? closedMeta(j) : '';
                return (
                  <tr
                    key={j.id}
                    draggable={!!stage}
                    onDragStart={e => {
                      if (!stage) return;
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('application/x-buildtrack-job', j.id);
                      setDraggedJob(j);
                    }}
                    onDragEnd={endDrag}
                    onClick={() => nav(jobHref(j.id))}
                    className={cn(
                      'clickable',
                      closed && 'bg-muted/25 text-muted-foreground',
                    )}
                  >
                    <td className="font-medium text-foreground">
                      <div className="flex items-center gap-2">
                        {stage && <GripVertical size={18} aria-hidden className="job-grip cursor-grab text-muted-foreground" />}
                        <Link draggable={stage ? false : undefined} to={jobHref(j.id)} onClick={(event) => event.stopPropagation()}
                          className={cn('job-name font-semibold hover:underline', closed && 'text-muted-foreground')} title={j.name}>
                          {j.name}
                        </Link>
                        {closed && (
                          <Badge variant="secondary" className="shrink-0 text-[10px] font-medium text-muted-foreground" title={meta}>
                            Closed
                          </Badge>
                        )}
                      </div>
                      {j.address && <div className="mt-0.5 truncate text-xs font-normal text-muted-foreground" title={j.address}>{j.address}</div>}
                      {closed && (j.closedAt || j.closedReason) && (
                        <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground" title={meta}>
                          {meta}
                        </span>
                      )}
                    </td>
                    <td className="text-muted-foreground">{L.customerName(j.id)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <JobStatusSelect job={j} />
                    </td>
                    <td className="num font-medium tabular-nums">{j.total ? money(j.total) : <span className="text-muted-foreground">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
            ))}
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
