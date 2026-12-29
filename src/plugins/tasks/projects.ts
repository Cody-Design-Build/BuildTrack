import { localIso, uid } from '../../model';
import { PROJECT_STATUSES, type Project, type ProjectLink, type TasksDb } from './types';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

const hasParty = (db: Pick<TasksDb, 'people' | 'accounts'>, id: string) =>
  db.people.some((p) => p.id === id) || db.accounts.some((a) => a.id === id);

/** Canonical end date for a project, falling back to legacy targetDate on older records. */
export function projectEndDate(p: Pick<Project, 'endDate' | 'targetDate'>): string {
  return (p.endDate || p.targetDate || '').trim();
}

/** Completion percent for a project: 100 when Done, else percent of its shared tasks completed (0 if none). */
export function projectProgress(
  db: Pick<TasksDb, 'tasks'>,
  project: Pick<Project, 'id' | 'status'>,
): number {
  if (project.status === 'Done') return 100;
  const tasks = db.tasks.filter((t) => t.projectId === project.id && !t.privateFor?.trim());
  if (tasks.length === 0) return 0;
  const done = tasks.filter((t) => t.done).length;
  return Math.round((done / tasks.length) * 100);
}

/** Why this project can't be saved ('' when allowed). */
export function whyNotProject(
  db: TasksDb,
  input: Pick<Project, 'name' | 'jobId' | 'status' | 'ownerId' | 'startDate' | 'endDate' | 'targetDate'>,
): string {
  if (!input.name.trim()) return 'A project needs a name.';
  if (!PROJECT_STATUSES.includes(input.status)) return `A project's status is one of: ${PROJECT_STATUSES.join(', ')}.`;
  if (input.jobId && !db.jobs.some((j) => j.id === input.jobId)) return `There's no job ${input.jobId}.`;
  if (input.ownerId && !db.team.some((m) => m.id === input.ownerId)) return `There's no team member ${input.ownerId}.`;
  const start = (input.startDate ?? '').trim();
  const end = projectEndDate(input);
  if (start && !YMD.test(start)) return 'Start date must be yyyy-mm-dd.';
  if (end && !YMD.test(end)) return 'Finish date must be yyyy-mm-dd.';
  if (start && end && end < start) return 'Finish date cannot be before start date.';
  return '';
}

export type ProjectFields = Pick<Project, 'name'> & Partial<Omit<Project, 'id' | 'name' | 'created' | 'updated'>>;

/** A new project (`existing` omitted) or `existing` with these changes, tidied. */
export function buildProject(fields: ProjectFields, existing?: Project): Project {
  const now = localIso();
  const startDate = ('startDate' in fields ? fields.startDate : existing?.startDate)?.trim() ?? '';
  const rawEnd =
    'endDate' in fields
      ? fields.endDate
      : 'targetDate' in fields
        ? fields.targetDate
        : projectEndDate(existing ?? {});
  const endDate = (rawEnd ?? '').trim();
  return {
    id: existing?.id ?? uid('p'),
    name: fields.name.trim(),
    jobId: (fields.jobId ?? existing?.jobId ?? '').trim(),
    status: fields.status ?? existing?.status ?? 'Planned',
    ownerId: (fields.ownerId ?? existing?.ownerId ?? '').trim(),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
    created: existing?.created ?? now,
    updated: now,
  };
}

/** Upserts a project; if an existing project's jobId changed, cascades to its tasks. Unchanged when refused. */
export function putProject(db: TasksDb, project: Project): TasksDb {
  if (whyNotProject(db, project)) return db;
  const old = db.projects.find((p) => p.id === project.id);
  const projects = old ? db.projects.map((p) => (p.id === project.id ? project : p)) : [...db.projects, project];
  const cascade = old && old.jobId !== project.jobId && db.tasks.some((t) => t.projectId === project.id && t.jobId !== project.jobId);
  const tasks = cascade
    ? db.tasks.map((t) => (t.projectId === project.id && t.jobId !== project.jobId ? { ...t, jobId: project.jobId } : t))
    : db.tasks;
  return { ...db, projects, tasks };
}

/** Deletes a project, removes its contact links, and detaches its tasks (leaving the tasks intact). */
export function deleteProject(db: TasksDb, projectId: string): TasksDb {
  if (!db.projects.some((p) => p.id === projectId)) return db;
  const projects = db.projects.filter((p) => p.id !== projectId);
  const projectLinks = db.projectLinks.some((l) => l.projectId === projectId)
    ? db.projectLinks.filter((l) => l.projectId !== projectId)
    : db.projectLinks;
  const tasks = db.tasks.some((t) => t.projectId === projectId)
    ? db.tasks.map((t) => {
        if (t.projectId !== projectId) return t;
        const { projectId: _, ...rest } = t;
        return rest;
      })
    : db.tasks;
  return { ...db, projects, projectLinks, tasks };
}

/** Why this contact can't be linked to the project in this role ('' when allowed). */
export function whyNotProjectLink(db: TasksDb, projectId: string, partyId: string, role: string): string {
  if (!db.projects.some((p) => p.id === projectId)) return `There's no project ${projectId}.`;
  if (!partyId || !hasParty(db, partyId)) return `There's no person or company ${partyId}.`;
  const cleanRole = role.trim();
  if (!cleanRole) return 'A project link needs a role.';
  const lower = cleanRole.toLowerCase();
  if (db.projectLinks.some((l) => l.projectId === projectId && l.partyId === partyId && l.role.trim().toLowerCase() === lower)) {
    return `That contact is already linked to this project as ${cleanRole}.`;
  }
  return '';
}

/** Links a person or company to a project in a role. Unchanged when refused. */
export function linkProjectParty(db: TasksDb, projectId: string, partyId: string, role: string): TasksDb {
  if (whyNotProjectLink(db, projectId, partyId, role)) return db;
  const link: ProjectLink = { id: uid('pl'), projectId, partyId, role: role.trim() };
  return { ...db, projectLinks: [...db.projectLinks, link] };
}

export function unlinkProjectParty(db: TasksDb, linkId: string): TasksDb {
  if (!db.projectLinks.some((l) => l.id === linkId)) return db;
  return { ...db, projectLinks: db.projectLinks.filter((l) => l.id !== linkId) };
}

export const projectLinksFor = (db: TasksDb, projectId: string): ProjectLink[] =>
  db.projectLinks.filter((l) => l.projectId === projectId);

export function removeTasksParty(db: TasksDb, partyId: string): TasksDb {
  const projectLinks = db.projectLinks.some((l) => l.partyId === partyId)
    ? db.projectLinks.filter((l) => l.partyId !== partyId)
    : db.projectLinks;
  const tasks = db.tasks.some((t) => t.partyId === partyId)
    ? db.tasks.map((t) => (t.partyId === partyId ? { ...t, partyId: '' } : t))
    : db.tasks;
  if (projectLinks === db.projectLinks && tasks === db.tasks) return db;
  return { ...db, projectLinks, tasks };
}
