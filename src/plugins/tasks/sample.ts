import type { Project, ProjectLink, Task, TasksDb as Db } from './types';

const PROJECTS: Project[] = [
  {
    id: 'p1',
    name: 'Replace Siding and Windows',
    jobId: 'j6',
    status: 'Active',
    ownerId: 'u1',
    startDate: '2026-11-23',
    endDate: '2026-12-18',
    created: '2026-11-18T09:00:00',
    updated: '2026-11-24T14:30:00',
  },
  {
    id: 'p2',
    name: 'Workers Comp Audit',
    jobId: '',
    status: 'Active',
    ownerId: 'u1',
    startDate: '2026-11-26',
    endDate: '2026-12-15',
    created: '2026-11-20T10:00:00',
    updated: '2026-11-26T11:00:00',
  },
];

const PROJECT_LINKS: ProjectLink[] = [
  { id: 'pl1', projectId: 'p1', partyId: 'c2', role: 'Customer' },
  { id: 'pl2', projectId: 'p1', partyId: 'p3', role: 'Customer' },
  { id: 'pl3', projectId: 'p1', partyId: 'v1', role: 'Supplier' },
  { id: 'pl4', projectId: 'p2', partyId: 'v2', role: 'Subcontractor' },
];

const TASKS: Task[] = [
  { id: 't1', name: 'Follow up with client about the next steps for the project', partyId: 'c2', jobId: 'j6', projectId: 'p1', due: '', type: 'Project Management', assignees: ['u1'], done: false, createdBy: 'u1' },
  { id: 't2', name: 'Make an appointment with clients to be able to walk the project before starting it', partyId: 'c3', jobId: 'j9', due: '2026-12-02', type: 'Site Visit', assignees: ['u1', 'u2'], done: false, createdBy: 'u1' },
  { id: 't3', name: 'Make an appointment with clients to be able to walk the project before starting it', partyId: 'c3', jobId: 'j10', due: '2026-12-09', type: 'Site Visit', assignees: ['u1'], done: false, createdBy: 'u1' },
  { id: 't4', name: 'Order tile samples', partyId: 'c4', jobId: 'j7', due: '2026-12-04', type: 'Purchasing', assignees: ['u1'], done: false, createdBy: 'u1' },
  { id: 't5', name: 'Vendor intake', partyId: 'v1', jobId: '', due: '', type: '', assignees: ['u1', 'u2', 'u3', 'u4'], done: false, createdBy: 'u1' },
];

export function sampleTasks(
  db: Pick<Db, 'jobs' | 'people' | 'accounts' | 'team'>,
): Pick<Db, 'projects' | 'projectLinks' | 'tasks'> {
  const hasJob = (id: string) => db.jobs.some((j) => j.id === id);
  const hasTeam = (id: string) => db.team.some((m) => m.id === id);
  const hasParty = (id: string) => db.people.some((p) => p.id === id) || db.accounts.some((a) => a.id === id);

  const projects = PROJECTS.filter((p) => (!p.jobId || hasJob(p.jobId)) && (!p.ownerId || hasTeam(p.ownerId)));
  const keptProjects = new Set(projects.map((p) => p.id));
  const projectLinks = PROJECT_LINKS.filter((l) => keptProjects.has(l.projectId) && hasParty(l.partyId));
  const tasks = TASKS.filter((t) => (!t.jobId || hasJob(t.jobId)) && (!t.partyId || hasParty(t.partyId))).map((t) => {
    let next = t;
    if (next.projectId && !keptProjects.has(next.projectId)) {
      const { projectId: _, ...rest } = next;
      next = rest;
    }
    if (next.createdBy && !hasTeam(next.createdBy)) {
      const { createdBy: _, ...rest } = next;
      next = rest;
    }
    return next;
  });
  return { projects, projectLinks, tasks };
}
