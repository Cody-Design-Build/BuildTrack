// Tasks: built and saved the same way by the task form (src/components/Forms.tsx) and agents'
// tools (src/plugins/tasks/tools.ts). Kernel code, like the form, because several plugins open it.
// Pure: no React or browser, so the agent server runs it.
import type { Db } from './data';
import { uid } from './model';

type Task = Db['tasks'][number];

export type TaskFields = Pick<Task, 'name'> & Partial<Omit<Task, 'id' | 'name'>>;

/** A new task (`task` left out) or `task` with these changes, tidied. */
export function buildTask(f: TaskFields, task?: Task): Task {
  return {
    id: task?.id ?? uid('t'),
    name: f.name.trim(),
    partyId: f.partyId ?? task?.partyId ?? '',
    jobId: f.jobId ?? task?.jobId ?? '',
    due: f.due ?? task?.due ?? '',
    type: (f.type ?? task?.type ?? '').trim(),
    assignees: f.assignees ?? task?.assignees ?? [],
    done: f.done ?? task?.done ?? false,
  };
}

/** Adds the task, or saves it over the one with its id. */
export const putTask = (d: Db, t: Task): Db =>
  ({ ...d, tasks: d.tasks.some((x) => x.id === t.id) ? d.tasks.map((x) => (x.id === t.id ? t : x)) : [...d.tasks, t] });

/** Ticks a task off (or back on). Unchanged data when it's already that way. */
export function setTaskDone(d: Db, id: string, done: boolean): Db {
  const t = d.tasks.find((x) => x.id === id);
  return !t || t.done === done ? d : putTask(d, { ...t, done });
}
