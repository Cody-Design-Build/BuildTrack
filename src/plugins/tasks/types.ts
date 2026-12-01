import type { Db } from '../../data';

export const PROJECT_STATUSES = ['Planned', 'Active', 'Waiting', 'Blocked', 'Done', 'Archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface WaitingOn {
  side: 'us' | 'party';
  partyId?: string;
  since: string;
  note?: string;
}

export interface Project {
  id: string;
  name: string;
  jobId: string;
  status: ProjectStatus;
  ownerId: string;
  waitingOn?: WaitingOn;
  targetDate: string;
  created: string;
  updated: string;
}

export interface ProjectLink {
  id: string;
  projectId: string;
  partyId: string;
  role: string;
}

export interface Task {
  id: string;
  name: string;
  partyId: string; // person or account, optional
  jobId: string;
  projectId?: string;
  due: string;
  type: string;
  assignees: string[];
  done: boolean;
  waitingOnParty?: boolean;
}

/** Core's lists plus Tasks' own, which only this plugin can name. */
export type TasksDb = Db & { projects: Project[]; projectLinks: ProjectLink[]; tasks: Task[] };
