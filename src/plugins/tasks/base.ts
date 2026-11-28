import { definePluginBase } from '../sdk';
import { sampleTasks } from './sample';
import type { TasksDb } from './types';

export default definePluginBase<TasksDb>({
  id: 'buildtrack.tasks',
  name: 'Tasks',
  description: 'To-dos for the team, with types, due dates and assignees.',
  sample: sampleTasks,
  collections: ['tasks'],
  collectionNotes: [{ key: 'tasks', label: 'tasks', what: 'Tasks with the person or account involved, job, due date, type and assignees' }],
  removeParty: (d, id) => ({ ...d, tasks: d.tasks.map((x) => (x.partyId === id ? { ...x, partyId: '' } : x)) }),
});
