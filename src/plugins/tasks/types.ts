// The Tasks plugin's records, and the data as it sees it.
import type { Db } from '../../data';

export interface Task {
  id: string;
  name: string;
  partyId: string; // person or account, optional
  jobId: string;
  due: string;
  type: string;
  assignees: string[];
  done: boolean;
}

/** Core's lists plus Tasks' own, which only this plugin can name. */
export type TasksDb = Db & { tasks: Task[] };
