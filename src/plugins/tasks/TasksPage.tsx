// Company-level Tasks & Projects page (/tasks): Tasks tab (default) and Projects tab (?tab=projects).
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Avatar, PageHeader } from '../../components/Layout';
import { Empty, SearchInput } from '../../components/Detail';
import { useLookups } from '../../lookups';
import { isJobActive, isJobClosed, isJobOpen } from '../../jobs';
import { fmtDate, meOf, plural } from '../../model';
import { useStoreOf } from '../../store';
import { jobHref, projectHref } from '../../urls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProjectForm, ProjectStatusDot, formatProjectDates, isClosedProject } from './ProjectForm';
import { projectEndDate } from './projects';
import { visibleTasks } from './tasks';
import { TaskForm } from './TaskForm';
import { TasksView } from './Tasks';
import { PROJECT_STATUSES, type ProjectStatus, type TasksDb } from './types';

type TasksTab = 'tasks' | 'projects';

function ProjectsListTab() {
  const { db } = useStoreOf<TasksDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [jobFilter, setJobFilter] = useState<string>('all');
  const [status, setStatus] = useState<'all' | ProjectStatus>('all');
  const [q, setQ] = useState('');
  const [showClosed, setShowClosed] = useState(false);

  const me = meOf(db)?.id;
  const openTasksByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of visibleTasks(db.tasks, me)) {
      if (!t.done && t.projectId) counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    }
    return counts;
  }, [db.tasks, me]);

  const sortedJobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobFilter)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobFilter],
  );

  const needle = q.trim().toLowerCase();
  const includeClosed = showClosed || (status !== 'all' && isClosedProject(status));

  const projects = useMemo(() => {
    const isProjectClosedOrOnClosedJob = (p: (typeof db.projects)[number]) => {
      if (isClosedProject(p.status)) return true;
      const job = p.jobId ? L.job.get(p.jobId) : undefined;
      return Boolean(job && isJobClosed(job));
    };
    return db.projects
      .filter((p) => {
        if (!includeClosed && isProjectClosedOrOnClosedJob(p) && jobFilter !== p.jobId) return false;
        if (jobFilter === '__standalone__' && p.jobId) return false;
        if (jobFilter !== 'all' && jobFilter !== '__standalone__' && p.jobId !== jobFilter) return false;
        if (status !== 'all' && p.status !== status) return false;
        if (!needle) return true;
        const job = p.jobId ? L.job.get(p.jobId)?.name : 'company';
        const owner = p.ownerId ? L.team.get(p.ownerId)?.name : '';
        return [p.name, p.status, job, owner].join(' ').toLowerCase().includes(needle);
      })
      .sort((a, b) => {
        const closedDiff = Number(isProjectClosedOrOnClosedJob(a)) - Number(isProjectClosedOrOnClosedJob(b));
        if (closedDiff !== 0) return closedDiff;
        const aDate = a.startDate || projectEndDate(a) || '9999';
        const bDate = b.startDate || projectEndDate(b) || '9999';
        return aDate.localeCompare(bDate) || a.name.localeCompare(b.name);
      });
  }, [db.projects, includeClosed, jobFilter, status, needle, L]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
          aria-label="Job filter"
          value={jobFilter}
          onChange={(e) => setJobFilter(e.target.value)}
        >
          <option value="all">All jobs</option>
          <option value="__standalone__">Company (no job)</option>
          {sortedJobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </select>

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
              <TableHead className="hidden md:table-cell">Start</TableHead>
              <TableHead className="hidden md:table-cell">Finish</TableHead>
              <TableHead className="hidden lg:table-cell">Owner</TableHead>
              <TableHead className="hidden pr-5 text-right sm:table-cell">Open tasks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.map((p) => {
              const job = p.jobId ? L.job.get(p.jobId) : undefined;
              const owner = p.ownerId ? L.team.get(p.ownerId) : undefined;
              const openCount = openTasksByProject.get(p.id) ?? 0;
              const dates = formatProjectDates(p);
              const finishDate = projectEndDate(p);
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
                    {dates && <div className="mt-0.5 text-xs text-muted-foreground md:hidden">{dates}</div>}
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
                  <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground md:table-cell">
                    {p.startDate ? fmtDate(p.startDate) : '—'}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground md:table-cell">
                    {finishDate ? fmtDate(finishDate) : '—'}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {owner ? (
                      <span className="inline-flex items-center gap-2 text-sm">
                        <Avatar text={owner.initials} color={owner.color} size={22} title={owner.name} />
                        <span className="truncate">{owner.name}</span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden pr-5 text-right tabular-nums sm:table-cell">
                    {openCount > 0 ? openCount : <span className="text-muted-foreground">0</span>}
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

export default function TasksPage() {
  const { db } = useStoreOf<TasksDb>();
  const [params, setParams] = useSearchParams();
  const [creatingTask, setCreatingTask] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);

  const tab: TasksTab = params.get('tab') === 'projects' ? 'projects' : 'tasks';

  const goTab = (next: TasksTab) => {
    setParams(
      (p) => {
        const sp = new URLSearchParams(p);
        if (next === 'tasks') sp.delete('tab');
        else sp.set('tab', next);
        return sp;
      },
      { replace: true },
    );
  };

  const me = meOf(db)?.id;
  const openTasksCount = visibleTasks(db.tasks, me).filter((t) => !t.done).length;
  const activeProjectsCount = db.projects.filter((p) => !isClosedProject(p.status)).length;

  return (
    <div className={tab === 'tasks' ? 'page fill job-page' : 'page scroll job-page'}>
      <PageHeader
        title="Tasks"
        actions={
          tab === 'projects' ? (
            <>
              <Button onClick={() => setCreatingProject(true)}>
                <Plus /> Project
              </Button>
              <Button variant="outline" onClick={() => setCreatingTask(true)}>
                <Plus /> Task
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setCreatingTask(true)}>
                <Plus /> Task
              </Button>
              <Button variant="outline" onClick={() => setCreatingProject(true)}>
                <Plus /> Project
              </Button>
            </>
          )
        }
      />

      <nav className="j-tabs flex-wrap items-center" aria-label="Tasks views">
        <button type="button" className={'j-tab' + (tab === 'tasks' ? ' active' : '')} onClick={() => goTab('tasks')}>
          Tasks <span className="ml-1 text-xs text-muted-foreground tabular-nums">{openTasksCount}</span>
        </button>
        <button type="button" className={'j-tab' + (tab === 'projects' ? ' active' : '')} onClick={() => goTab('projects')}>
          Projects <span className="ml-1 text-xs text-muted-foreground tabular-nums">{activeProjectsCount}</span>
        </button>
      </nav>

      {tab === 'tasks' ? (
        <TasksView />
      ) : (
        <div className="detail">
          <ProjectsListTab />
        </div>
      )}

      {creatingTask && <TaskForm onClose={() => setCreatingTask(false)} />}
      {creatingProject && <ProjectForm onClose={() => setCreatingProject(false)} />}
    </div>
  );
}
