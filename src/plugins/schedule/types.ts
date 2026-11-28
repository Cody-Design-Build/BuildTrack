// The Schedule plugin's records.

export interface ScheduleEntry {
  id: string;
  jobId: string;
  name: string;
  start: string;
  end: string;
  crewIds: string[];
  progress: number;
}
