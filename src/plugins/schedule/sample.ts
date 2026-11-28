// Sample schedule entries. Ones for jobs that aren't there are skipped.
import type { Db } from '../../data';
import type { ScheduleEntry } from './types';

const ENTRIES: ScheduleEntry[] = [
  { id: 'k1', jobId: 'j12', name: 'Demolition', start: '2026-10-12', end: '2026-10-23', crewIds: ['u2','u3'], progress: 100 },
  { id: 'k2', jobId: 'j12', name: 'Framing', start: '2026-10-26', end: '2026-11-20', crewIds: ['u2','u3'], progress: 60 },
  { id: 'k3', jobId: 'j12', name: 'Rough plumbing & electrical', start: '2026-11-23', end: '2026-12-18', crewIds: ['u4'], progress: 0 },
  { id: 'k4', jobId: 'j12', name: 'Drywall', start: '2027-01-04', end: '2027-01-29', crewIds: ['u3'], progress: 0 },
  { id: 'k5', jobId: 'j8', name: 'Tile', start: '2026-11-16', end: '2026-12-04', crewIds: ['u4'], progress: 40 },
  { id: 'k6', jobId: 'j8', name: 'Fixtures', start: '2026-12-07', end: '2026-12-18', crewIds: ['u2'], progress: 0 },
];

export const sampleSchedule = (db: Pick<Db, 'jobs'>): Pick<Db, 'scheduleEntries'> => ({
  scheduleEntries: ENTRIES.filter((e) => db.jobs.some((j) => j.id === e.jobId)),
});
