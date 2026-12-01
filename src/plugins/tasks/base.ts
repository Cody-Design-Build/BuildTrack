import { jobRef, partyRef } from '../../core/notes/notes';
import { partyName } from '../../model';
import { projectHref } from '../../urls';
import { definePluginBase } from '../sdk';
import { projectLinksFor, removeTasksParty } from './projects';
import { sampleTasks } from './sample';
import type { Project, ProjectLink, Task, TasksDb } from './types';

export default definePluginBase<TasksDb>({
  id: 'buildtrack.tasks',
  name: 'Tasks',
  description: 'To-dos for the team, with types, due dates and assignees.',
  sample: sampleTasks,
  collections: ['projects', 'projectLinks', 'tasks'],
  notable: [
    {
      collection: 'projects',
      about: true,
      label: (p: Project) => p.name,
      href: (p: Project) => projectHref(p.id),
      links: (p: Project, db) => [
        ...jobRef(p.jobId),
        ...projectLinksFor(db as TasksDb, p.id).flatMap((l) => partyRef(db, l.partyId)),
      ],
    },
  ],
  collectionNotes: [
    { key: 'projects', label: 'projects', what: 'Active efforts on a job or standalone, with status, owner, target date and waiting-on state' },
    { key: 'projectLinks', label: 'project links', what: 'Each person or company involved in a project, with their role', after: 'projects' },
    { key: 'tasks', label: 'tasks', what: 'Tasks with the person or account involved, job, project, due date, type and assignees', after: 'projectLinks' },
  ],
  describe: (e, db) => {
    if (e.collection === 'tasks') {
      const [a, b] = [e.before as Task | null, e.after as Task | null];
      if (a && b && a.done !== b.done) return `${b.done ? 'Completed' : 'Reopened'} task ${b.name}`;
      return undefined;
    }
    if (e.collection === 'projects') {
      const [a, b] = [e.before as Project | null, e.after as Project | null];
      if (a && b && a.status !== b.status) return `Marked project ${b.name} as ${b.status}`;
      return undefined;
    }
    if (e.collection === 'projectLinks') {
      const l = (e.after ?? e.before) as ProjectLink;
      const who = partyName(db, l.partyId) || 'someone';
      const project = `project ${db.projects.find((p) => p.id === l.projectId)?.name ?? l.projectId}`;
      if (e.op === 'insert') return `Linked ${who} to ${project} as ${l.role}`;
      return e.op === 'delete' ? `Removed ${who} from ${project}` : `Made ${who} ${l.role} on ${project}`;
    }
  },
  removeParty: (d, id) => removeTasksParty(d, id),
});
