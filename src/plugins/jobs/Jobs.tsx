import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, ChevronDown, ChevronRight, ArrowRight, User, MapPin, Columns3, List, Eye, EyeOff } from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { JobForm } from '../../components/Forms';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money } from '../../model';
import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { jobHref, normalizeJobTab } from '../../urls';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusDot } from '../../components/Status';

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
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Job | null>(null);
  const [creating, setCreating] = useState<JobStatus | null>(null);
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

  // Old links (/jobs?job=j2&tab=invoices) redirect to real job addresses (/jobs/j2/billing).
  if (legacyJob) {
    return <Navigate to={jobHref(legacyJob, normalizeJobTab(params.get('tab')))} replace />;
  }

  const q = params.get('q') ?? '';
  const view: 'kanban' | 'list' = params.get('view') === 'list' ? 'list' : 'kanban';
  const setParam = (key: string, value: string) => {
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });
  };

  const needle = q.trim().toLowerCase();
  const jobs = db.jobs.filter((j) => {
    if (!needle) return true;
    const hay = [j.name, j.address, ...L.customers(j.id).map((c) => c.name)].join(' ').toLowerCase();
    return hay.includes(needle);
  });
  const move = (id: string, status: JobStatus) => update((d) => ({ ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, status } : j)) }));
  const columns = JOB_STATUSES.filter((s) => !hideEmpty || jobs.some((j) => j.status === s.name));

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
      <div className="flex flex-col gap-2 px-4 pb-4 sm:flex-row sm:items-center sm:px-6">
        <Tabs value={view} onValueChange={(v) => setParam('view', v === 'list' ? 'list' : '')}>
          <TabsList>
            <TabsTrigger value="kanban">
              <Columns3 /> Board
            </TabsTrigger>
            <TabsTrigger value="list">
              <List /> List
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <SearchInput value={q} onChange={(v) => setParam('q', v)} placeholder="Search jobs" className="w-auto flex-1" />
        {view === 'kanban' && (
          <Button variant="outline" className={cn('sm:ml-auto', hideEmpty && 'bg-muted')} aria-pressed={hideEmpty} onClick={() => setHideEmpty((h) => !h)}>
            {hideEmpty ? <Eye /> : <EyeOff />} {hideEmpty ? 'Show empty' : 'Hide empty'}
          </Button>
        )}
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
        </div>
      ) : (
        <div className="table-wrap mx-4 mb-4 rounded-xl border bg-card sm:mx-6">
          <table className="grid-table w-full">
            <thead>
              <tr>
                <th>Job</th>
                <th>Customer</th>
                <th>Address</th>
                <th>Status</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} onClick={() => nav(jobHref(j.id))} className="clickable">
                  <td className="font-medium text-foreground">{j.name}</td>
                  <td className="text-muted-foreground">{L.customerName(j.id)}</td>
                  <td className="text-muted-foreground">{j.address}</td>
                  <td>
                    <Badge variant="outline" className="font-medium">
                      <StatusDot status={j.status} className="size-1.5" /> {j.status}
                    </Badge>
                  </td>
                  <td className="num tabular-nums">{j.total ? money(j.total) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <JobForm job={editing} onClose={() => setEditing(null)} />}
      {creating && <JobForm defaultStatus={creating} onClose={() => setCreating(null)} />}
    </div>
  );
}
