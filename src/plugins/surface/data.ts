import type { Job } from '../../data';
import { isJobActive } from '../../jobs';
import { addDays, isVisibleToMe } from '../../model';
import { jobHref } from '../../urls';
import type { TaskRef } from '../sdk';

type JobSummary = Pick<Job, 'id' | 'name' | 'status' | 'closed' | 'end'>;

// An unavailable module is distinct from an enabled source with zero matching records.
export function surfaceRows(jobs: readonly JobSummary[] | undefined, tasks: readonly TaskRef[] | undefined, viewer: string | undefined, today: string) {
  const names = new Map(jobs?.map(job => [job.id, job.name]));
  const open = tasks?.filter(task => !task.done && isVisibleToMe(task, viewer))
    .map(task => ({
      name: task.name, href: task.href, date: task.due || '', detail: names.get(task.jobId ?? '') ?? '',
    }))
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.name.localeCompare(b.name));
  const until = addDays(today, 14);
  return {
    jobs: jobs?.filter(isJobActive)
      .map(job => ({ name: job.name, href: jobHref(job.id), date: job.end, detail: job.status }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    tasks: open,
    overdue: open?.filter(row => row.date && row.date < today),
    lookahead: open?.filter(row => row.date >= today && row.date < until),
  };
}
