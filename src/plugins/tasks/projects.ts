import { localIso, uid } from '../../model';
import { PROJECT_STATUSES, type Project, type ProjectLink, type TasksDb, type WaitingOn } from './types';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

const hasParty = (db: Pick<TasksDb, 'people' | 'accounts'>, id: string) =>
  db.people.some((p) => p.id === id) || db.accounts.some((a) => a.id === id);

/** Why this project can't be saved ('' when allowed). */
export function whyNotProject(
  db: TasksDb,
  input: Pick<Project, 'name' | 'jobId' | 'status' | 'ownerId' | 'waitingOn' | 'targetDate'>,
): string {
  if (!input.name.trim()) return 'A project needs a name.';
  if (!PROJECT_STATUSES.includes(input.status)) return `A project's status is one of: ${PROJECT_STATUSES.join(', ')}.`;
  if (input.jobId && !db.jobs.some((j) => j.id === input.jobId)) return `There's no job ${input.jobId}.`;
  if (input.ownerId && !db.team.some((m) => m.id === input.ownerId)) return `There's no team member ${input.ownerId}.`;
  if (input.targetDate && !YMD.test(input.targetDate)) return 'Target date must be yyyy-mm-dd.';
  if (input.waitingOn) {
    const w = input.waitingOn;
    if (w.side !== 'us' && w.side !== 'party') return 'Waiting on must be "us" or "party".';
    if (!YMD.test(w.since)) return 'Waiting on needs a date (yyyy-mm-dd).';
    if (w.side === 'party') {
      if (!w.partyId) return 'Waiting on a party requires a person or company.';
      if (!hasParty(db, w.partyId)) return `There's no person or company ${w.partyId}.`;
    } else if (w.partyId?.trim()) {
      return 'Waiting on us cannot also name a party.';
    }
  }
  return '';
}

export type ProjectFields = Pick<Project, 'name'> & Partial<Omit<Project, 'id' | 'name' | 'created' | 'updated'>>;

function normalizeWaitingOn(w: WaitingOn | undefined): WaitingOn | undefined {
  if (!w) return undefined;
  const note = w.note?.trim();
  const partyId = w.side === 'party' ? w.partyId?.trim() : undefined;
  return {
    side: w.side,
    ...(partyId ? { partyId } : {}),
    since: w.since.trim(),
    ...(note ? { note } : {}),
  };
}

/** A new project (`existing` omitted) or `existing` with these changes, tidied. */
export function buildProject(fields: ProjectFields, existing?: Project): Project {
  const now = localIso();
  const rawWaiting = 'waitingOn' in fields ? fields.waitingOn : existing?.waitingOn;
  const waitingOn = normalizeWaitingOn(rawWaiting);
  return {
    id: existing?.id ?? uid('p'),
    name: fields.name.trim(),
    jobId: (fields.jobId ?? existing?.jobId ?? '').trim(),
    status: fields.status ?? existing?.status ?? 'Planned',
    ownerId: (fields.ownerId ?? existing?.ownerId ?? '').trim(),
    ...(waitingOn ? { waitingOn } : {}),
    targetDate: (fields.targetDate ?? existing?.targetDate ?? '').trim(),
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
  const projects = db.projects.some((p) => p.waitingOn?.partyId === partyId)
    ? db.projects.map((p) => {
        if (p.waitingOn?.partyId !== partyId) return p;
        const { waitingOn: _, ...rest } = p;
        return rest;
      })
    : db.projects;
  const tasks = db.tasks.some((t) => t.partyId === partyId)
    ? db.tasks.map((t) => {
        if (t.partyId !== partyId) return t;
        const { waitingOnParty: _, ...rest } = t;
        return { ...rest, partyId: '' };
      })
    : db.tasks;
  if (projectLinks === db.projectLinks && projects === db.projects && tasks === db.tasks) return db;
  return { ...db, projectLinks, projects, tasks };
}
