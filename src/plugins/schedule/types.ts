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
}

/** Core's lists plus the schedule's own, which only this plugin can name. */
export type ScheduleDb = Db & { scheduleEntries: ScheduleEntry[] };
