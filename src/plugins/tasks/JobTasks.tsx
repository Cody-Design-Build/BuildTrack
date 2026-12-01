// The Tasks tab on a job: projects linked to the job (each with its tasks inline) plus loose job tasks.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderKanban, Plus } from 'lucide-react';
import { Empty, Row, Section } from '../../components/Detail';
import { Avatar } from '../../components/Layout';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import type { Job } from '../../data';
import { useLookups } from '../../lookups';
import { fmtDate } from '../../model';
import { useStoreOf } from '../../store';
import { projectHref } from '../../urls';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PROJECT_STATUS_COLOR, ProjectForm, isClosedProject } from './ProjectForm';
import { TaskForm } from './TaskForm';
import { setTaskDone } from './tasks';
import type { Task, TasksDb } from './types';

function JobTaskRow({ task, onEdit }: { task: Task; onEdit: (t: Task) => void }) {
  const { update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const who = task.partyId ? L.party.get(task.partyId) : undefined;
  return (
    <Row className="flex-wrap gap-y-1">
      <input
        type="checkbox"
        checked={task.done}
        aria-label={task.done ? `Mark ${task.name} not done` : `Mark ${task.name} done`}
        onChange={() => update((d) => setTaskDone(d, task.id, !task.done))}
      />
      <button
        type="button"
        className={
          'min-w-0 flex-1 text-left text-sm hover:text-primary ' +
          (task.done ? 'text-muted-foreground line-through' : 'font-medium text-foreground')
        }
        onClick={() => onEdit(task)}
      >
        {task.name}
      </button>
      {task.waitingOnParty && <Pill label={who ? `Waiting · ${who.name}` : 'Waiting'} color={STATUS_TONE.pending} />}
      {task.type && <span className="hidden text-xs text-muted-foreground sm:inline">{task.type}</span>}
      {task.due && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{fmtDate(task.due)}</span>}
      {task.assignees.length > 0 && (
        <span className="inline-flex shrink-0 items-center -space-x-1">
          {task.assignees.map((a) => {
            const m = L.team.get(a);
            return m ? <Avatar key={a} text={m.initials} color={m.color} size={22} title={m.name} /> : null;
          })}
        </span>
      )}
    </Row>
  );
}

export function JobTasks({ job }: { job: Job }) {
  const { db } = useStoreOf<TasksDb>();
  const L = useLookups();
  const [addingProject, setAddingProject] = useState(false);
  const [addingTask, setAddingTask] = useState<{ projectId?: string } | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const projects = db.projects
    .filter((p) => p.jobId === job.id)
    .sort((a, b) => Number(isClosedProject(a.status)) - Number(isClosedProject(b.status)) || a.name.localeCompare(b.name));
  const jobTasks = db.tasks.filter((t) => t.jobId === job.id);
  const looseTasks = jobTasks
    .filter((t) => !t.projectId)
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999'));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setAddingProject(true)}>
          <Plus /> Project
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAddingTask({})}>
          <Plus /> Task
        </Button>
      </div>

      {projects.map((p) => {
        const tasks = jobTasks
          .filter((t) => t.projectId === p.id)
          .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999'));
        const waitParty = p.waitingOn?.partyId ? L.party.get(p.waitingOn.partyId) : undefined;
        return (
          <Card key={p.id} className="gap-0 py-0">
            <CardHeader className="border-b px-5 py-3.5 [.border-b]:pb-3.5">
              <CardTitle className="flex flex-wrap items-center gap-2 text-[15px]">
                <FolderKanban className="size-4 shrink-0 text-muted-foreground" />
                <Link to={projectHref(p.id)} className="hover:text-primary hover:underline">
                  {p.name}
                </Link>
                <Pill label={p.status} color={PROJECT_STATUS_COLOR[p.status]} />
                {p.waitingOn && (
                  <Pill
                    label={
                      p.waitingOn.side === 'us'
                        ? 'Waiting on us'
                        : waitParty
                          ? `Waiting on ${waitParty.name}`
                          : 'Waiting on contact'
                    }
                    color={p.waitingOn.side === 'party' ? STATUS_TONE.pending : STATUS_TONE.info}
                  />
                )}
              </CardTitle>
              <CardAction>
                <Button size="sm" variant="ghost" onClick={() => setAddingTask({ projectId: p.id })}>
                  <Plus /> Task
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="p-2">
              {tasks.length === 0 ? (
                <Empty>No tasks on this project yet.</Empty>
              ) : (
                tasks.map((t) => <JobTaskRow key={t.id} task={t} onEdit={setEditingTask} />)
              )}
            </CardContent>
          </Card>
        );
      })}

      {(looseTasks.length > 0 || projects.length === 0) && (
        <Section title={projects.length > 0 ? 'Other tasks' : 'Tasks'} count={looseTasks.length}>
          {looseTasks.length === 0 ? (
            <Empty>No projects or tasks for this job yet.</Empty>
          ) : (
            looseTasks.map((t) => <JobTaskRow key={t.id} task={t} onEdit={setEditingTask} />)
          )}
        </Section>
      )}

      {addingProject && <ProjectForm presetJobId={job.id} onClose={() => setAddingProject(false)} />}
      {addingTask && (
        <TaskForm
          presetPartyId={L.customers(job.id)[0]?.id}
          presetJobId={job.id}
          presetProjectId={addingTask.projectId}
          onClose={() => setAddingTask(null)}
        />
      )}
      {editingTask && <TaskForm task={editingTask} onClose={() => setEditingTask(null)} />}
    </div>
  );
}
