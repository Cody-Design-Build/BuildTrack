// Tasks: built and saved the same way by the task form (TaskForm.tsx) and agents' tools (tools.ts).
// Pure: no React or browser, so the agent server runs it.
import { isVisibleToMe, uid } from '../../model';
import type { Task, TasksDb as Db } from './types';

export type TaskFields = Pick<Task, 'name'> & Partial<Omit<Task, 'id' | 'name'>>;

/** Tasks visible to `meId`: all shared tasks plus private tasks owned by `meId`. */
export const visibleTasks = (tasks: readonly Task[], meId?: string): Task[] =>
  tasks.filter((t) => isVisibleToMe(t, meId));

/** A new task (`task` left out) or `task` with these changes, tidied. */
export function buildTask(f: TaskFields, task?: Task): Task {
  const projectId = (f.projectId ?? task?.projectId ?? '').trim();
  const privateFor = ('privateFor' in f ? f.privateFor ?? '' : task?.privateFor ?? '').trim();
  const assignees = privateFor ? [privateFor] : (f.assignees ?? task?.assignees ?? []);
  return {
    id: task?.id ?? uid('t'),
    name: f.name.trim(),
    partyId: f.partyId ?? task?.partyId ?? '',
    jobId: f.jobId ?? task?.jobId ?? '',
    ...(projectId ? { projectId } : {}),
    due: f.due ?? task?.due ?? '',
    type: (f.type ?? task?.type ?? '').trim(),
    assignees,
    done: f.done ?? task?.done ?? false,
    ...(privateFor ? { privateFor } : {}),
  };
}

/** Why this task can't be saved ('' when allowed). */
export function whyNotTask(
  d: Db,
  t: Pick<Task, 'name' | 'projectId' | 'jobId' | 'partyId' | 'privateFor'>,
): string {
  if (!t.name.trim()) return 'A task needs a name.';
  if (t.projectId && !d.projects.some((p) => p.id === t.projectId)) return `There's no project ${t.projectId}.`;
  const owner = t.privateFor?.trim();
  if (owner && !d.team.some((m) => m.id === owner)) return `There's no team member ${owner}.`;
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
