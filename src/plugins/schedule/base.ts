import { definePluginBase } from '../sdk';
import { list, sourceFor, text } from '../../core/documents/data';
import { longDate } from '../../core/documents/model';
import { pct } from '../../model';
import { sampleSchedule } from './sample';
import type { ScheduleDb } from './types';

/** sources/v1: the job's scheduled work, for a schedule page in a proposal or contract. */
const scheduleMilestones = sourceFor<ScheduleDb>()({
  id: 'schedule_milestones',
  label: 'Schedule milestones',
  about: "The job's scheduled work, in date order, with when each starts and finishes and how far along it is.",
  fields: {
    entries: list('Each piece of scheduled work, earliest first', {
      name: text('e.g. Framing'),
      start: text('When it starts, e.g. March 3, 2027'),
      end: text('When it finishes'),
      progress: text('How far along it is, e.g. 60%'),
    }),
  },
  build: (db, at) => ({
    entries: db.scheduleEntries
      .filter((e) => e.jobId === at.jobId)
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
      .map((e) => ({ name: e.name, start: longDate(e.start), end: longDate(e.end), progress: pct(e.progress) })),
  }),
});

export default definePluginBase<ScheduleDb>({
  id: 'buildtrack.schedule',
  name: 'Schedule',
  description: 'Who is working where and when, as a Gantt chart or a list.',
  sample: sampleSchedule,
  crewMilestones: db => db.scheduleEntries,
  explorerRows: db => ({ scheduleEntries: db.scheduleEntries }),
  collections: ['scheduleEntries'],
  dataSources: [scheduleMilestones],
  collectionNotes: [{ key: 'scheduleEntries', label: 'schedule entries', what: 'Scheduled work by job, start and finish dates, crew and progress' }],
  // a job with scheduled work is as far along as that work is, on average
  jobProgress(db, jobId) {
    const entries = db.scheduleEntries.filter((x) => x.jobId === jobId);
    return entries.length ? Math.round(entries.reduce((s, x) => s + x.progress, 0) / entries.length) : undefined;
  },
});
