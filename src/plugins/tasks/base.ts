import { jobRef, partyRef } from '../../core/notes/notes';
import { partyName } from '../../model';
import { projectHref } from '../../urls';
import { definePluginBase } from '../sdk';
import { projectEndDate, projectLinksFor, projectProgress, removeTasksParty } from './projects';
import { sampleTasks } from './sample';
import type { Project, ProjectLink, Task, TasksDb } from './types';

export default definePluginBase<TasksDb>({
  id: 'buildtrack.tasks',
  name: 'Tasks',
  description: 'Tasks and optional projects for the team, with due dates, assignees, and schedule dates.',
  sample: sampleTasks,
  explorerRows: db => ({ projects: db.projects, projectLinks: db.projectLinks, tasks: db.tasks }),
  collections: ['projects', 'projectLinks', 'tasks'],
  projectRefs: (db) =>
    db.projects.map((p) => {
      const end = projectEndDate(p);
      return {
        id: p.id,
        name: p.name,
        ...(p.jobId ? { jobId: p.jobId } : {}),
        status: p.status,
        ...(p.startDate ? { startDate: p.startDate } : {}),
        ...(end ? { endDate: end } : {}),
        ...(p.ownerId ? { ownerId: p.ownerId } : {}),
        progress: projectProgress(db, p),
        href: projectHref(p.id),
      };
    }),
  taskRefs: (db) =>
    db.tasks.map((t) => ({
      id: t.id,
      name: t.name,
      ...(t.type ? { type: t.type } : {}),
      ...(t.jobId ? { jobId: t.jobId } : {}),
      ...(t.projectId ? { projectId: t.projectId } : {}),
      ...(t.due ? { due: t.due } : {}),
      done: t.done,
      assignees: t.assignees,
      ...(t.privateFor ? { privateFor: t.privateFor } : {}),
      href: `/tasks?id=${encodeURIComponent(t.id)}`,
    })),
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
    { key: 'projects', label: 'projects', what: 'Optional projects on a job or standalone, with status, owner, and start/finish dates' },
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
