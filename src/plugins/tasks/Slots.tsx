// What Tasks draws on other plugins' pages (see the slots in index.tsx): Task buttons, Projects
// and open tasks on jobs, people and companies, and "My tasks" on Home.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, Hammer, Plus, SquareCheck } from 'lucide-react';
import { Empty, Row, Section } from '../../components/Detail';
import { RoleBadge } from '../../components/Party';
import { Stat } from '../../components/Stat';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf } from '../../model';
import { projectHref } from '../../urls';
import type { Job } from '../../data';
import { tint } from '../../colors';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardHeader, CardTitle } from '@/components/ui/card';
import { ProjectForm, ProjectStatusDot, isClosedProject } from './ProjectForm';
import { PrivateTaskLock, TaskForm } from './TaskForm';
import { visibleTasks } from './tasks';
import type { Project, TasksDb } from './types';

function useMyOpenTasks() {
  const { db } = useStoreOf<TasksDb>();
  const me = meOf(db);
  return visibleTasks(db.tasks, me?.id).filter((t) => !t.done && !!me && t.assignees.includes(me.id));
}

export function JobTaskButton({ job }: { job: Job }) {
  const L = useLookups();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={14} /> Task</button>
      {adding && <TaskForm presetPartyId={L.customers(job.id)[0]?.id} presetJobId={job.id} onClose={() => setAdding(false)} />}
    </>
  );
}

export function JobOpenTasks({ job, go }: { job: Job; go: (tab: string) => void }) {
  const { db } = useStoreOf<TasksDb>();
  const tasks = visibleTasks(db.tasks, meOf(db)?.id).filter((x) => x.jobId === job.id && !x.done);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Open Tasks ({tasks.length})</h2>
        <button type="button" className="btn btn-sm" onClick={() => go('tasks')}>All tasks</button>
      </div>
      <div className="card-body">
        {tasks.length === 0 && <div className="wt-empty">Nothing open</div>}
        {tasks.map((x) => (
          <Link key={x.id} to={`/tasks?id=${encodeURIComponent(x.id)}`} className="list-row">
            <span className="grow inline-flex min-w-0 items-center gap-1.5">
              {x.privateFor && <PrivateTaskLock />}
              <span className="truncate">{x.name}</span>
            </span>
            <span className="muted">{x.due}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function PartyTaskButton({ partyId }: { partyId: string }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setAdding(true)}><Plus /> Task</Button>
      {adding && <TaskForm presetPartyId={partyId} onClose={() => setAdding(false)} />}
    </>
  );
}

export function PartyProjects({ partyId }: { partyId: string }) {
  const { db } = useStoreOf<TasksDb>();
  const [adding, setAdding] = useState(false);

  const byId = new Map<string, { project: Project; roles: string[] }>();
  const projectById = new Map(db.projects.map((p) => [p.id, p]));

  for (const l of db.projectLinks) {
    if (l.partyId !== partyId) continue;
    const project = projectById.get(l.projectId);
    if (!project) continue;
    const existing = byId.get(project.id);
    if (existing) {
      if (!existing.roles.includes(l.role)) existing.roles.push(l.role);
    } else {
      byId.set(project.id, { project, roles: [l.role] });
    }
  }

  const items = [...byId.values()].sort(
    (a, b) => Number(isClosedProject(a.project.status)) - Number(isClosedProject(b.project.status)) || a.project.name.localeCompare(b.project.name),
  );

  return (
    <>
      <Section
        title="Projects"
        count={items.length}
        action={<Button size="sm" variant="ghost" onClick={() => setAdding(true)}><Plus /> Project</Button>}
      >
        {items.length === 0 && <Empty>No projects yet</Empty>}
        {items.map(({ project, roles }) => (
          <Row key={project.id} className="flex-wrap gap-y-1">
            <ProjectStatusDot status={project.status} />
            <Link to={projectHref(project.id)} className="min-w-0 truncate text-sm font-medium text-foreground hover:text-primary">
              {project.name}
            </Link>
            <span className="ml-auto flex shrink-0 flex-wrap items-center gap-1">
              {roles.map((r) => <RoleBadge key={r} role={r} />)}
            </span>
          </Row>
        ))}
      </Section>
      {adding && <ProjectForm presetPartyId={partyId} onClose={() => setAdding(false)} />}
    </>
  );
}

export function PartyOpenTasks({ partyId }: { partyId: string }) {
  const { db } = useStoreOf<TasksDb>();
  const [adding, setAdding] = useState(false);
  const tasks = visibleTasks(db.tasks, meOf(db)?.id).filter((t) => t.partyId === partyId && !t.done);
  return (
    <>
      <Section title="Open tasks" count={tasks.length} action={<Button size="sm" variant="ghost" onClick={() => setAdding(true)}><Plus /> Add</Button>}>
        {tasks.length === 0 && <Empty>Nothing open</Empty>}
        {tasks.map((t) => (
          <Row key={t.id}>
            <Link to={`/tasks?id=${encodeURIComponent(t.id)}`} className="inline-flex min-w-0 items-center gap-1.5 text-sm text-foreground hover:text-primary">
              {t.privateFor && <PrivateTaskLock />}
              <span className="line-clamp-2">{t.name}</span>
            </Link>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{t.due}</span>
          </Row>
        ))}
      </Section>
      {adding && <TaskForm presetPartyId={partyId} onClose={() => setAdding(false)} />}
    </>
  );
}

export function MyTasksStat() {
  const mine = useMyOpenTasks();
  return <Stat label="My tasks" value={String(mine.length)} sub={mine.length ? 'open and assigned to you' : 'all caught up'} icon={SquareCheck} to="/tasks" />;
}

export function MyOpenTasks() {
  const L = useLookups();
  const mine = useMyOpenTasks();
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b px-5 py-4 [.border-b]:pb-4">
        <CardTitle className="text-[15px]">My Open Tasks</CardTitle>
        <CardAction>
          <Button variant="ghost" size="sm" asChild className="text-muted-foreground">
            <Link to="/tasks">
              View all <ArrowUpRight />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <div className="max-h-80 overflow-y-auto p-2">
        {mine.length === 0 && <div className="px-3 py-8 text-center text-sm text-muted-foreground">Nothing to do — nice!</div>}
        {mine.map((t) => (
          <Link
            key={t.id}
            to={`/tasks?id=${encodeURIComponent(t.id)}`}
            className="group flex items-center gap-3 rounded-lg p-3 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
          >
            <span className="tint flex size-9 shrink-0 items-center justify-center rounded-lg" style={tint('var(--c-blue)')}>
              <Hammer className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium leading-snug text-foreground">
                {t.privateFor && <PrivateTaskLock />}
                <span className="line-clamp-2">{t.name}</span>
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {t.jobId ? L.job.get(t.jobId)?.name ?? '' : t.partyId ? L.party.get(t.partyId)?.name ?? '' : 'Task'}
                {t.due ? ` · due ${t.due}` : ''}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </Link>
        ))}
      </div>
    </Card>
  );
}
