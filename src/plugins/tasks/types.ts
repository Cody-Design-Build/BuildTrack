import type { Db } from '../../data';

export const PROJECT_STATUSES = ['Planned', 'Active', 'Blocked', 'Done', 'Archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface Project {
  id: string;
  name: string;
  jobId: string;
  status: ProjectStatus;
  ownerId: string;
  startDate?: string;
  endDate?: string;
  targetDate?: string;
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
  description?: string;
  id: string;
  name: string;
  partyId: string; // person or account, optional
  jobId: string;
  projectId?: string;
  due: string;
  type: string;
  assignees: string[];
  done: boolean;
  createdBy?: string; // team member id of who created the task
  privateFor?: string; // team member id when private; omitted when shared
}

/** Core's lists plus Tasks' own, which only this plugin can name. */
export type TasksDb = Db & { projects: Project[]; projectLinks: ProjectLink[]; tasks: Task[] };
