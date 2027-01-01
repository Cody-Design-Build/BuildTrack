import type { TaskRef } from './plugins/sdk';

export function taskAssignees(task: Pick<TaskRef, 'assignees'>, team: ReadonlyMap<string, {name: string}>) {
  return task.assignees.map(id => team.get(id)?.name || 'Unknown member').join(', ') || 'Unassigned';
}

export function taskDetails(task: TaskRef, team: ReadonlyMap<string, {name: string}>) {
  return [task.type || 'No type', taskAssignees(task, team)].join(' · ');
}
