import { definePluginBase } from '../sdk';
import { sampleTasks } from './sample';
import type { Task, TasksDb } from './types';

export default definePluginBase<TasksDb>({
  id: 'buildtrack.tasks',
  name: 'Tasks',
  description: 'To-dos for the team, with types, due dates and assignees.',
  sample: sampleTasks,
  collections: ['tasks'],
  collectionNotes: [{ key: 'tasks', label: 'tasks', what: 'Tasks with the person or account involved, job, due date, type and assignees' }],
  describe: (e) => {
    const [a, b] = [e.before as Task | null, e.after as Task | null];
    if (e.collection === 'tasks' && a && b && a.done !== b.done) return `${b.done ? 'Completed' : 'Reopened'} task ${b.name}`;
  },
  removeParty: (d, id) => ({ ...d, tasks: d.tasks.map((x) => (x.partyId === id ? { ...x, partyId: '' } : x)) }),
});
