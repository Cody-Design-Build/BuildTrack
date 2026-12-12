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
  Layers,
  CheckCircle2,
  GripVertical,
} from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { JobForm } from '../../components/Forms';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money, plural } from '../../model';
import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { jobHref, normalizeJobTab } from '../../urls';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusDot } from '../../components/Status';
import {
  JOB_STAGE_PRESETS,
  boardColumns,
  formatJobSort,
  groupJobsByStage,
  nextJobSort,
  parseJobSort,
  parseStagePreset,
  selectJobs,
  stageStatusesFor,
  type JobSort,
  type JobSortField,
} from './jobs-view';

const HIDE_COMPLETED_KEY = 'buildtrack.jobs.hideCompleted';
const GROUP_BY_STAGE_KEY = 'buildtrack.jobs.groupByStage';

function readBoolPref(key: string, fallback = false): boolean {
  try {
    const v = localStorage.getItem(key);
    if (v === '1' || v === 'true') return true;
    if (v === '0' || v === 'false') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function writeBoolPref(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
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

function JobCard({ job }: { job: Job }) {
  const L = useLookups();
  const { update } = useStore();
  const [open, setOpen] = useState(false);
  const customer = L.customers(job.id)[0];
  const href = jobHref(job.id);
  return (
    <div
      className="group/card shrink-0 cursor-grab rounded-lg border bg-card p-3 shadow-xs transition-shadow hover:shadow-md active:cursor-grabbing"
      draggable
      onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}
    >
      <div className="flex items-start gap-2">
        <Link
          to={href}
          className="min-w-0 flex-1 text-left text-sm font-semibold leading-snug text-foreground outline-none hover:text-primary focus-visible:text-primary"
        >
          {job.name}
        </Link>
        <Button
          variant="ghost"
          size="icon"
          className="-mr-1 -mt-1 size-7 text-muted-foreground"
          aria-label={open ? 'Hide details' : 'Show details'}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
        </Button>
      </div>
      <div className="mt-2 space-y-1 text-[13px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <User className="size-3.5 shrink-0" />
          {customer ? (
            <Link to={customer.href} className="truncate hover:text-foreground hover:underline hover:underline-offset-2">
              {customer.name}
            </Link>
          ) : (
            <span>—</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <MapPin className="size-3.5 shrink-0" />
          <span className="truncate">{job.address || '—'}</span>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between">
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {job.total ? money(job.total) : <span className="font-normal text-muted-foreground">No total yet</span>}
        </span>
        <Link
          to={href}
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground opacity-0 transition-opacity hover:text-primary focus-visible:opacity-100 group-hover/card:opacity-100"
        >
          Open <ArrowRight className="size-3" />
        </Link>
      </div>
      {open && (
        <div className="mt-3 border-t pt-3">
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">Status</div>
          <Select
            value={job.status}
            onValueChange={(v) => update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === job.id ? { ...j, status: v as JobStatus } : j)) }))}
          >
            <SelectTrigger size="sm" className="w-full">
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
  const [hideEmpty, setHideEmpty] = useState(false);
  const [hideCompleted, setHideCompleted] = useState(() => readBoolPref(HIDE_COMPLETED_KEY, false));
  const [groupByStage, setGroupByStage] = useState(() => readBoolPref(GROUP_BY_STAGE_KEY, true));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Job | null>(null);
  const [creating, setCreating] = useState<JobStatus | null>(null);
  const [draggingId, setDraggingId] = useState<string>('');
  const [over, setOver] = useState<string>('');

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
  const stage = parseStagePreset(params.get('stage'));
  const sort = parseJobSort(params.get('sort'));

  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };

  const toggleHideCompleted = () => {
    setHideCompleted((prev) => {
      const next = !prev;
      writeBoolPref(HIDE_COMPLETED_KEY, next);
      return next;
    });
  };

  const toggleGroupByStage = () => {
    setGroupByStage((prev) => {
      const next = !prev;
      writeBoolPref(GROUP_BY_STAGE_KEY, next);
      return next;
    });
  };

  const handleSort = (field: JobSortField) => {
    setParam('sort', formatJobSort(nextJobSort(sort, field)));
  };

  const searchHaystack = (j: Job) => [j.name, j.address, ...L.customers(j.id).map((c) => c.name)].join(' ');
  const customerName = (id: string) => L.customerName(id);

  const searchMatched = selectJobs(db.jobs, {
    query: q,
    stage: 'all',
    hideCompleted: false,
    sort,
    customerName,
    searchHaystack,
  });

  const jobs = selectJobs(db.jobs, {
    query: q,
    stage,
    hideCompleted,
    sort,
    customerName,
    searchHaystack,
  });

  const move = (id: string, status: JobStatus) => {
    if (!id) return;
    const current = db.jobs.find((j) => j.id === id);
    if (!current || current.status === status) return;
    update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, status } : j)) }));
  };

  const columns = boardColumns(jobs, { stage, hideCompleted, hideEmpty });
  const allowedStatuses = stageStatusesFor(stage, hideCompleted);
  const stageGroups = groupByStage
    ? groupJobsByStage(jobs, sort.field === 'pipeline' ? sort.dir : 'asc', draggingId ? allowedStatuses : undefined)
    : [];

  const renderJobRow = (j: Job, draggableRow = false) => (
    <tr
      key={j.id}
      draggable={draggableRow}
      onDragStart={
        draggableRow
          ? (e) => {
              e.dataTransfer.setData('text/plain', j.id);
              e.dataTransfer.effectAllowed = 'move';
              setDraggingId(j.id);
            }
          : undefined
      }
      onDragEnd={
        draggableRow
          ? () => {
              setDraggingId('');
              setOver('');
            }
          : undefined
      }
      onClick={() => nav(jobHref(j.id))}
      className={cn(
        'group/row clickable',
        draggableRow && 'cursor-grab active:cursor-grabbing',
        draggingId === j.id && 'opacity-40',
      )}
    >
      <td className="font-medium text-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          {draggableRow && (
            <GripVertical
              className="size-3.5 shrink-0 text-muted-foreground/40 transition-colors group-hover/row:text-muted-foreground"
              aria-hidden
            />
          )}
          <span className="truncate" title={j.name}>{j.name}</span>
        </div>
      </td>
      <td className="text-muted-foreground">{L.customerName(j.id)}</td>
      <td className="text-muted-foreground">{j.address}</td>
      <td>
        <Badge variant="outline" className="font-medium">
          <StatusDot status={j.status} className="size-1.5" /> {j.status}
        </Badge>
      </td>
      <td className="num tabular-nums">{j.total ? money(j.total) : ''}</td>
    </tr>
  );

  return (
    <div className="page fill">
      <PageHeader
        title="Jobs"
        actions={
          <Button onClick={() => setCreating('Lead')}>
            <Plus /> New job
          </Button>
        }
      />
      <div className="flex flex-col gap-2 px-4 pb-3 sm:px-6">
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
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <Button
              variant="outline"
              className={cn(hideCompleted && 'bg-muted')}
              aria-pressed={hideCompleted}
              onClick={toggleHideCompleted}
            >
              <CheckCircle2 className="size-4" /> Hide completed
            </Button>
            {view === 'kanban' ? (
              <Button variant="outline" className={cn(hideEmpty && 'bg-muted')} aria-pressed={hideEmpty} onClick={() => setHideEmpty((h) => !h)}>
                {hideEmpty ? <Eye /> : <EyeOff />} {hideEmpty ? 'Show empty' : 'Hide empty'}
              </Button>
            ) : (
              <Button
                variant="outline"
                className={cn(groupByStage && 'bg-muted')}
                aria-pressed={groupByStage}
                onClick={toggleGroupByStage}
              >
                <Layers className="size-4" /> Group by stage
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Stage filter">
          {JOB_STAGE_PRESETS.map((preset) => {
            const active = stage === preset.id;
            const allowed = new Set(stageStatusesFor(preset.id, hideCompleted));
            const count = searchMatched.filter((j) => allowed.has(j.status)).length;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => setParam('stage', preset.id === 'all' ? '' : preset.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <span>{preset.label}</span>
                <span className={cn('tabular-nums text-[11px]', active ? 'text-primary-foreground/80' : 'text-muted-foreground/80')}>
                  {count}
                </span>
              </button>
            );
          })}
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{plural(jobs.length, 'job')}</span>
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
            {groupByStage ? (
              stageGroups.map((g) => {
                const isOver = over === g.status;
                const isCollapsed = !!collapsed[g.status];
                return (
                  <tbody
                    key={g.status}
                    data-stage-group={g.status}
                    className={cn(isOver && 'bg-primary/5')}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (over !== g.status) setOver(g.status);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver('');
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const droppedId = e.dataTransfer.getData('text/plain') || draggingId;
                      setOver('');
                      setDraggingId('');
                      move(droppedId, g.status);
                    }}
                  >
                    <tr className={cn('bg-muted/60 hover:bg-muted/60 transition-colors', isOver && 'bg-primary/15 hover:bg-primary/15')}>
                      <td colSpan={5} className="py-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                          <button
                            type="button"
                            className="inline-flex items-center justify-center rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label={isCollapsed ? `Expand ${g.status}` : `Collapse ${g.status}`}
                            onClick={() => setCollapsed((c) => ({ ...c, [g.status]: !c[g.status] }))}
                          >
                            <ChevronRight className={cn('size-3.5 transition-transform', !isCollapsed && 'rotate-90')} />
                          </button>
                          <StatusDot status={g.status} />
                          <span>{g.status}</span>
                          <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-medium tabular-nums">
                            {g.jobs.length}
                          </Badge>
                          {isOver && (
                            <span className="text-[11px] font-medium text-primary">Drop to move here</span>
                          )}
                          {g.total > 0 && (
                            <span className="ml-auto font-medium tabular-nums text-muted-foreground">
                              {money(g.total)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                    {!isCollapsed && (
                      g.jobs.length > 0 ? (
                        g.jobs.map((j) => renderJobRow(j, true))
                      ) : (
                        <tr className="hover:bg-transparent">
                          <td colSpan={5} className="py-2.5 text-center text-xs text-muted-foreground">
                            Drop job here to move to {g.status}
                          </td>
                        </tr>
                      )
                    )}
                  </tbody>
                );
              })
            ) : (
              <tbody>{jobs.map((j) => renderJobRow(j, false))}</tbody>
            )}
          </table>
          {jobs.length === 0 && <div className="wt-empty">No jobs match your filters.</div>}
        </div>
      )}
      {editing && <JobForm job={editing} onClose={() => setEditing(null)} />}
      {creating && <JobForm defaultStatus={creating} onClose={() => setCreating(null)} />}
    </div>
  );
}
