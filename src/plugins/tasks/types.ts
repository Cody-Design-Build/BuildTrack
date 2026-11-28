// The Tasks plugin's records.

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
