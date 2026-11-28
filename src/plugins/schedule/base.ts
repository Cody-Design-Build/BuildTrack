import { definePluginBase } from '../sdk';
import { sampleSchedule } from './sample';
import type { ScheduleDb } from './types';

export default definePluginBase<ScheduleDb>({
  id: 'buildtrack.schedule',
  name: 'Schedule',
  description: 'Who is working where and when, as a Gantt chart or a list.',
  sample: sampleSchedule,
  collections: ['scheduleEntries'],
  collectionNotes: [{ key: 'scheduleEntries', label: 'schedule entries', what: 'Scheduled work by job, start and finish dates, crew and progress' }],
  // a job with scheduled work is as far along as that work is, on average
  jobProgress(db, jobId) {
    const entries = db.scheduleEntries.filter((x) => x.jobId === jobId);
    return entries.length ? Math.round(entries.reduce((s, x) => s + x.progress, 0) / entries.length) : undefined;
  },
});
