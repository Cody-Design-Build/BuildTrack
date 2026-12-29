// The Schedule plugin's records, and the data as it sees it.
import type { Db } from '../../data';

export interface ScheduleEntry {
  id: string;
  jobId: string;
  name: string;
  start: string;
  end: string;
  crewIds: string[];
  progress: number;
  /** Optional explicit display order within a job (0, 1, 2, …). */
  sort?: number;
  /** Optional collapsible phase/group name (e.g. "Rough-In", "Finishes"). */
  group?: string;
  /** Optional Finish-to-Start predecessor entry IDs on the same job. */
  dependsOn?: string[];
}

/** Core's lists plus the schedule's own, which only this plugin can name. */
export type ScheduleDb = Db & { scheduleEntries: ScheduleEntry[] };
