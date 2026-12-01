// Company-level unified Projects & Tasks page (/projects): Projects list, Tasks view, and
// ball-in-court Waiting on queue, switched via ?tab=.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Circle, CircleCheck, FolderKanban, Plus } from 'lucide-react';
import { Avatar, PageHeader } from '../../components/Layout';
import { Empty, Row, SearchInput, Section } from '../../components/Detail';
import { PartyLink } from '../../components/Party';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { desktop, isDesktop } from '../../desktop';
import { useLookups } from '../../lookups';
import { fmtDate, plural } from '../../model';
import { useStoreOf } from '../../store';
import { jobHref, projectHref } from '../../urls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PROJECT_STATUS_COLOR, ProjectForm, ProjectStatusDot, isClosedProject } from './ProjectForm';
import { TaskForm } from './TaskForm';
import { TasksView } from './Tasks';
import { TriageTab } from './TriageTab';
import { setTaskDone } from './tasks';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type Task, type TasksDb } from './types';

type ProjectsTab = 'projects' | 'tasks' | 'waiting' | 'triage';
type ScopeFilter = 'all' | 'job' | 'standalone';

function waitingLabel(waitingOn: NonNullable<Project['waitingOn']>, partyName?: string) {
  if (waitingOn.side === 'us') return 'Waiting on us';
  return partyName ? `Waiting on ${partyName}` : 'Waiting on contact';
}

function ProjectsListTab() {
  const { db } = useStoreOf<TasksDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [status, setStatus] = useState<'all' | ProjectStatus>('all');
  const [q, setQ] = useState('');
  const [showClosed, setShowClosed] = useState(false);

  const openTasksByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of db.tasks) {
      if (!t.done && t.projectId) counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    }
    return counts;
  }, [db.tasks]);

  const needle = q.trim().toLowerCase();
  const includeClosed = showClosed || (status !== 'all' && isClosedProject(status));

  const projects = useMemo(() => {
    return db.projects
      .filter((p) => {
        if (!includeClosed && isClosedProject(p.status)) return false;
        if (scope === 'job' && !p.jobId) return false;
        if (scope === 'standalone' && p.jobId) return false;
        if (status !== 'all' && p.status !== status) return false;
        if (!needle) return true;
        const job = p.jobId ? L.job.get(p.jobId)?.name : 'company';
        const owner = p.ownerId ? L.team.get(p.ownerId)?.name : '';
        const waitParty = p.waitingOn?.partyId ? L.party.get(p.waitingOn.partyId)?.name : '';
        return [p.name, p.status, job, owner, waitParty, p.waitingOn?.note].join(' ').toLowerCase().includes(needle);
      })
      .sort((a, b) => {
        const closedDiff = Number(isClosedProject(a.status)) - Number(isClosedProject(b.status));
        if (closedDiff !== 0) return closedDiff;
        return (a.targetDate || '9999').localeCompare(b.targetDate || '9999') || a.name.localeCompare(b.name);
      });
  }, [db.projects, includeClosed, scope, status, needle, L]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={scope} onValueChange={(v) => setScope(v as ScopeFilter)}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="job">Job-linked</TabsTrigger>
            <TabsTrigger value="standalone">Standalone</TabsTrigger>
          </TabsList>
        </Tabs>

        <select
          className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
          aria-label="Status filter"
          value={status}
          onChange={(e) => setStatus(e.target.value as 'all' | ProjectStatus)}
        >
          <option value="all">All statuses</option>
          {PROJECT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <SearchInput value={q} onChange={setQ} placeholder="Search projects, jobs, owners…" />

        <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={showClosed} onCheckedChange={setShowClosed} />
          Show Done &amp; Archived
        </label>

        <span className="text-sm text-muted-foreground sm:ml-auto">{plural(projects.length, 'project')}</span>
      </div>

      <Card className="overflow-hidden py-0">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">Project</TableHead>
              <TableHead>Job</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="hidden md:table-cell">Owner</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Open tasks</TableHead>
              <TableHead className="hidden lg:table-cell">Waiting on</TableHead>
              <TableHead className="hidden pr-5 md:table-cell">Target date</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.map((p) => {
              const job = p.jobId ? L.job.get(p.jobId) : undefined;
              const owner = p.ownerId ? L.team.get(p.ownerId) : undefined;
              const openCount = openTasksByProject.get(p.id) ?? 0;
              const waitParty = p.waitingOn?.partyId ? L.party.get(p.waitingOn.partyId) : undefined;
              return (
                <TableRow key={p.id} className="cursor-pointer" onClick={() => nav(projectHref(p.id))}>
                  <TableCell className="pl-5">
                    <Link
                      to={projectHref(p.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="font-medium text-foreground hover:text-primary"
                    >
                      {p.name}
                    </Link>
                    {p.waitingOn && (
                      <div className="mt-1 lg:hidden">
                        <Pill
                          label={`${waitingLabel(p.waitingOn, waitParty?.name)} · ${fmtDate(p.waitingOn.since)}`}
                          color={p.waitingOn.side === 'party' ? STATUS_TONE.pending : STATUS_TONE.info}
                        />
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    {job ? (
                      <Link
                        to={jobHref(job.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="text-sm text-primary hover:underline"
                      >
                        {job.name}
                      </Link>
                    ) : (
                      <Badge variant="secondary" className="font-normal">
                        Company
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <ProjectStatusDot status={p.status} />
                      {p.status}
                    </span>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {owner ? (
                      <span className="inline-flex items-center gap-2 text-sm">
                        <Avatar text={owner.initials} color={owner.color} size={22} title={owner.name} />
                        <span className="truncate">{owner.name}</span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {openCount > 0 ? openCount : <span className="text-muted-foreground">0</span>}
                  </TableCell>
                  <TableCell className="hidden max-w-72 lg:table-cell">
                    {p.waitingOn ? (
                      <div className="flex flex-col items-start gap-0.5">
                        <Pill
                          label={waitingLabel(p.waitingOn, waitParty?.name)}
                          color={p.waitingOn.side === 'party' ? STATUS_TONE.pending : STATUS_TONE.info}
                        />
                        <span className="truncate text-xs text-muted-foreground">
                          Since {fmtDate(p.waitingOn.since)}
                          {p.waitingOn.note ? ` · ${p.waitingOn.note}` : ''}
                        </span>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap pr-5 text-muted-foreground md:table-cell">
                    {p.targetDate ? fmtDate(p.targetDate) : '—'}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {projects.length === 0 && (
          <Empty>
            {db.projects.length === 0 ? 'No projects yet. Use “+ Project” to add one.' : 'No projects match these filters.'}
          </Empty>
        )}
      </Card>
    </div>
  );
}

function WaitingOnTab() {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const projectById = useMemo(() => new Map(db.projects.map((p) => [p.id, p])), [db.projects]);

  const waitingOnContactsProjects = useMemo(
    () =>
      db.projects
        .filter((p) => !isClosedProject(p.status) && p.waitingOn?.side === 'party')
        .sort((a, b) => (a.waitingOn?.since ?? '').localeCompare(b.waitingOn?.since ?? '') || a.name.localeCompare(b.name)),
    [db.projects],
  );

  const waitingOnContactsTasks = useMemo(
    () =>
      db.tasks
        .filter((t) => !t.done && t.waitingOnParty)
        .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.name.localeCompare(b.name)),
    [db.tasks],
  );

  const waitingOnUs = useMemo(
    () =>
      db.projects
        .filter((p) => !isClosedProject(p.status) && p.waitingOn?.side === 'us')
        .sort((a, b) => (a.waitingOn?.since ?? '').localeCompare(b.waitingOn?.since ?? '') || a.name.localeCompare(b.name)),
    [db.projects],
  );

  const contactTotal = waitingOnContactsProjects.length + waitingOnContactsTasks.length;

  return (
    <div className="flex flex-col gap-4">
      <Section title="Waiting on contacts" count={contactTotal}>
        {contactTotal === 0 && <Empty>Not waiting on any contacts right now.</Empty>}
        {waitingOnContactsProjects.map((p) => {
          const job = p.jobId ? L.job.get(p.jobId) : undefined;
          const w = p.waitingOn!;
          return (
            <Row key={`p:${p.id}`} className="flex-wrap gap-y-1">
              <Badge variant="outline" className="shrink-0 font-normal">
                <FolderKanban className="mr-1 size-3" /> Project
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link to={projectHref(p.id)} className="font-medium text-foreground hover:text-primary">
                    {p.name}
                  </Link>
                  {job && (
                    <Link to={jobHref(job.id)} className="text-xs text-muted-foreground hover:text-primary hover:underline">
                      {job.name}
                    </Link>
                  )}
                </div>
                {w.note && <div className="text-xs text-muted-foreground">{w.note}</div>}
              </div>
              {w.partyId && <PartyLink id={w.partyId} size={22} className="shrink-0 text-sm" />}
              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">since {fmtDate(w.since)}</span>
              <Pill label={p.status} color={PROJECT_STATUS_COLOR[p.status]} />
            </Row>
          );
        })}
        {waitingOnContactsTasks.map((t) => {
          const job = t.jobId ? L.job.get(t.jobId) : undefined;
          const project = t.projectId ? projectById.get(t.projectId) : undefined;
          return (
            <Row key={`t:${t.id}`} className="flex-wrap gap-y-1">
              <button
                type="button"
                className="check-btn shrink-0"
                aria-label={`Mark ${t.name} done`}
                onClick={() => update((d) => setTaskDone(d, t.id, true))}
              >
                {t.done ? <CircleCheck size={16} /> : <Circle size={16} />}
              </button>
              <Badge variant="secondary" className="shrink-0 font-normal">
                Task
              </Badge>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="text-left text-sm font-medium text-foreground hover:text-primary"
                  onClick={() => setEditingTask(t)}
                >
                  {t.name}
                </button>
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  {project && (
                    <Link to={projectHref(project.id)} className="hover:text-primary hover:underline">
                      {project.name}
                    </Link>
                  )}
                  {job && (
                    <Link to={jobHref(job.id)} className="hover:text-primary hover:underline">
                      {job.name}
                    </Link>
                  )}
                </div>
              </div>
              {t.partyId && <PartyLink id={t.partyId} size={22} className="shrink-0 text-sm" />}
              {t.due && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">due {fmtDate(t.due)}</span>}
            </Row>
          );
        })}
      </Section>

      <Section title="Waiting on us" count={waitingOnUs.length}>
        {waitingOnUs.length === 0 && <Empty>Nothing waiting on the team right now.</Empty>}
        {waitingOnUs.map((p) => {
          const job = p.jobId ? L.job.get(p.jobId) : undefined;
          const owner = p.ownerId ? L.team.get(p.ownerId) : undefined;
          const w = p.waitingOn!;
          return (
            <Row key={p.id} className="flex-wrap gap-y-1">
              <ProjectStatusDot status={p.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link to={projectHref(p.id)} className="font-medium text-foreground hover:text-primary">
                    {p.name}
                  </Link>
                  {job ? (
                    <Link to={jobHref(job.id)} className="text-xs text-muted-foreground hover:text-primary hover:underline">
                      {job.name}
                    </Link>
                  ) : (
                    <Badge variant="secondary" className="text-[11px] font-normal">
                      Company
                    </Badge>
                  )}
                </div>
                {w.note && <div className="text-xs text-muted-foreground">{w.note}</div>}
              </div>
              {owner && (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <Avatar text={owner.initials} color={owner.color} size={20} title={owner.name} />
                  {owner.name}
                </span>
              )}
              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">since {fmtDate(w.since)}</span>
              <Pill label={p.status} color={PROJECT_STATUS_COLOR[p.status]} />
            </Row>
          );
        })}
      </Section>

      {editingTask && <TaskForm task={editingTask} onClose={() => setEditingTask(null)} />}
    </div>
  );
}

export default function ProjectsPage() {
  const { db } = useStoreOf<TasksDb>();
  const [params, setParams] = useSearchParams();
  const [creatingProject, setCreatingProject] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const desktopApp = isDesktop();
  const [pendingTriage, setPendingTriage] = useState<number | null>(null);

  useEffect(() => {
    if (!desktopApp) return;
    let active = true;
    desktop()
      ?.getStatus()
      .then((s) => {
        if (active) setPendingTriage(s.pendingTriageCount);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [desktopApp]);

  const rawTab = params.get('tab');
  const tab: ProjectsTab =
    rawTab === 'triage' && desktopApp
      ? 'triage'
      : rawTab === 'tasks' || rawTab === 'waiting'
        ? rawTab
        : rawTab === 'projects'
          ? 'projects'
          : params.has('id') || params.has('types')
            ? 'tasks'
            : 'projects';

  const goTab = (next: ProjectsTab) => {
    setParams(
      (p) => {
        const sp = new URLSearchParams(p);
        if (next === 'projects') sp.delete('tab');
        else sp.set('tab', next);
        return sp;
      },
      { replace: true },
    );
  };

  const activeProjectsCount = db.projects.filter((p) => !isClosedProject(p.status)).length;
  const openTasksCount = db.tasks.filter((t) => !t.done).length;
  const waitingCount =
    db.projects.filter((p) => !isClosedProject(p.status) && !!p.waitingOn).length +
    db.tasks.filter((t) => !t.done && !!t.waitingOnParty).length;

  return (
    <div className={tab === 'tasks' ? 'page fill job-page' : 'page scroll job-page'}>
      <PageHeader
        title="Projects"
        actions={
          <>
            <Button onClick={() => setCreatingProject(true)}>
              <Plus /> Project
            </Button>
            <Button variant="outline" onClick={() => setCreatingTask(true)}>
              <Plus /> Task
            </Button>
          </>
        }
      />

      <nav className="j-tabs flex-wrap items-center" aria-label="Projects views">
        <button type="button" className={'j-tab' + (tab === 'projects' ? ' active' : '')} onClick={() => goTab('projects')}>
          Projects <span className="ml-1 text-xs text-muted-foreground tabular-nums">{activeProjectsCount}</span>
        </button>
        <button type="button" className={'j-tab' + (tab === 'tasks' ? ' active' : '')} onClick={() => goTab('tasks')}>
          Tasks <span className="ml-1 text-xs text-muted-foreground tabular-nums">{openTasksCount}</span>
        </button>
        <button type="button" className={'j-tab' + (tab === 'waiting' ? ' active' : '')} onClick={() => goTab('waiting')}>
          Waiting on <span className="ml-1 text-xs text-muted-foreground tabular-nums">{waitingCount}</span>
        </button>
        {desktopApp && (
          <button type="button" className={'j-tab' + (tab === 'triage' ? ' active' : '')} onClick={() => goTab('triage')}>
            Triage{' '}
            {pendingTriage !== null && (
              <span className="ml-1 text-xs text-muted-foreground tabular-nums">{pendingTriage}</span>
            )}
          </button>
        )}
      </nav>

      {tab === 'tasks' ? (
        <TasksView />
      ) : (
        <div className="detail">
          {tab === 'projects' ? (
            <ProjectsListTab />
          ) : tab === 'triage' && desktopApp ? (
            <TriageTab onPendingChange={setPendingTriage} />
          ) : (
            <WaitingOnTab />
          )}
        </div>
      )}

      {creatingProject && <ProjectForm onClose={() => setCreatingProject(false)} />}
      {creatingTask && <TaskForm onClose={() => setCreatingTask(false)} />}
    </div>
  );
}
