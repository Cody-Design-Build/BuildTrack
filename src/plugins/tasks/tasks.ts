// Tasks: built and saved the same way by the task form (TaskForm.tsx) and agents' tools (tools.ts).
// Pure: no React or browser, so the agent server runs it.
import { isVisibleToMe, uid } from '../../model';
import type { Task, TasksDb as Db } from './types';

export type TaskFields = Pick<Task, 'name'> & Partial<Omit<Task, 'id' | 'name'>>;

/** Tasks visible to `meId`: all shared tasks plus private tasks owned by `meId`. */
export const visibleTasks = (tasks: readonly Task[], meId?: string): Task[] =>
  tasks.filter((t) => isVisibleToMe(t, meId));

/** Whether `meId` is allowed to toggle privacy on `task` (or on a new task when `task` is omitted). */
export function canChangeTaskPrivacy(
  task: Pick<Task, 'createdBy' | 'privateFor'> | undefined,
  meId?: string,
): boolean {
  const me = meId?.trim();
  if (!me) return false;
  if (!task) return true;
  const creator = task.createdBy?.trim();
  if (creator) return creator === me;
  return Boolean(task.privateFor?.trim() && task.privateFor.trim() === me);
}

/** A new task (`task` left out) or `task` with these changes, tidied. */
export function buildTask(f: TaskFields, task?: Task): Task {
  const description = (f.description ?? task?.description)?.trim();
  const projectId = (f.projectId ?? task?.projectId ?? '').trim();
  const createdBy = task?.createdBy?.trim() || f.createdBy?.trim() || '';
  const privateFor = ('privateFor' in f ? f.privateFor ?? '' : task?.privateFor ?? '').trim();
  const assignees = privateFor ? [privateFor] : (f.assignees ?? task?.assignees ?? []);
  return {
    id: task?.id ?? uid('t'),
    name: f.name.trim(),
    ...(description ? { description } : {}),
    partyId: f.partyId ?? task?.partyId ?? '',
    jobId: f.jobId ?? task?.jobId ?? '',
    ...(projectId ? { projectId } : {}),
    due: f.due ?? task?.due ?? '',
    type: (f.type ?? task?.type ?? '').trim(),
    assignees,
    done: f.done ?? task?.done ?? false,
    ...(createdBy ? { createdBy } : {}),
    ...(privateFor ? { privateFor } : {}),
  };
}

/** Why this task can't be saved ('' when allowed). */
export function whyNotTask(
  d: Db,
  t: Pick<Task, 'name' | 'projectId' | 'jobId' | 'partyId' | 'createdBy' | 'privateFor'>,
): string {
  if (!t.name.trim()) return 'A task needs a name.';
  if (t.projectId && !d.projects.some((p) => p.id === t.projectId)) return `There's no project ${t.projectId}.`;
  const creator = t.createdBy?.trim();
  if (creator && !d.team.some((m) => m.id === creator)) return `There's no team member ${creator}.`;
  const owner = t.privateFor?.trim();
  if (owner && !d.team.some((m) => m.id === owner)) return `There's no team member ${owner}.`;
  if (owner && creator && owner !== creator) return "Only the task's creator can mark it private.";
  return '';
}

/** Adds the task, or saves it over the one with its id. Syncs jobId from its project when linked. Unchanged when refused. */
export function putTask(d: Db, t: Task): Db {
  if (whyNotTask(d, t)) return d;
  const project = t.projectId ? d.projects.find((p) => p.id === t.projectId) : undefined;
  const task = project && t.jobId !== project.jobId ? { ...t, jobId: project.jobId } : t;
  return { ...d, tasks: d.tasks.some((x) => x.id === task.id) ? d.tasks.map((x) => (x.id === task.id ? task : x)) : [...d.tasks, task] };
}

/** Ticks a task off (or back on). Unchanged data when it's already that way. */
export function setTaskDone(d: Db, id: string, done: boolean): Db {
  const t = d.tasks.find((x) => x.id === id);
  return !t || t.done === done ? d : putTask(d, { ...t, done });
}

/** Deletes a task by id. Unchanged when not found. */
export function deleteTask(d: Db, id: string): Db {
  if (!d.tasks.some((x) => x.id === id)) return d;
  return { ...d, tasks: d.tasks.filter((x) => x.id !== id) };
}

export type TaskField = 'name' | 'due' | 'jobId';

export function editTaskCell(db: Db, id: string, field: TaskField, expected: string, input: string, meId?: string) {
  const task = db.tasks.find(t => t.id === id);
  if (!task || !isVisibleToMe(task, meId)) return { db, error: 'Task no longer available.' };
  if (task[field] !== expected) return { db, error: 'This field changed. Cancel and reopen to review.' };
  const value = input.trim();
  if (field === 'jobId') {
    if (task.projectId) return { db, error: 'Job follows the selected project.' };
    if (value && !db.jobs.some(j => j.id === value)) return { db, error: 'Job no longer available.' };
  }
  if (field === 'due' && value) {
    const date = new Date(value);
    if (!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value)
      return { db, error: 'Enter a valid date.' };
  }
  const next = { ...task, [field]: value };
  const error = whyNotTask(db, next);
  return { db: error || value === expected ? db : putTask(db, next), error };
}
