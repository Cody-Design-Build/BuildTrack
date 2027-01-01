// Jobs and the people on them: built, checked and saved the same way by the job forms
// (src/components/Forms.tsx) and agents' tools (src/plugins/jobs/tools.ts). Kernel code, like the
// forms, because several plugins open them. Pure: no React or browser, so the agent server runs it.
import type { Db, Job, JobLink, JobStatus } from './data';
import { todayYmd, uid } from './model';

/** Do not display a subtotal as a complete contract value. */
export function contractTotal(jobs: readonly Job[]): number | undefined {
  let total = 0;
  for (const job of jobs) {
    if (job.total === undefined) return undefined;
    total += job.total;
  }
  return total;
}

export interface JobFields {
  name: string;
  address: string;
  status: JobStatus;
  total: number;
  start: string; // yyyy-mm-dd; '' defaults to today on creation
  end: string; // '' defaults to start on creation
  progress: number;
  closed?: boolean;
  closedAt?: string; // yyyy-mm-dd
  closedReason?: string;
}

/** Whether a job has been explicitly closed, independent of its pipeline stage. */
export const isJobClosed = (j: Pick<Job, 'closed'>): boolean => Boolean(j.closed);

/** Whether a job is open (not explicitly closed). */
export const isJobOpen = (j: Pick<Job, 'closed'>): boolean => !j.closed;

/** Whether a job is active for pickers, operational rollups, and active lists (open and not Completed). */
export const isJobActive = (j: Pick<Job, 'status' | 'closed'>): boolean => !j.closed && j.status !== 'Completed';

/** A new job (`job` left out) or `job` with these changes. New dates default to today, in local time like every stored date. */
export function buildJob(fields: Partial<JobFields>, job?: Job): Job {
  const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<JobFields>;
  const j: Job = { id: uid('j'), name: '', address: '', status: 'Lead', ...(job ? {} : { total: 0, projectedCost: 0 }), start: '', end: '', progress: 0, ...job, ...set };
  const start = job ? j.start : j.start || todayYmd();
  const next: Job = { ...j, name: j.name.trim(), address: j.address.trim(), start, end: job ? j.end : j.end || start };
  const nextClosed = fields.closed !== undefined ? Boolean(fields.closed) : Boolean(job?.closed);
  if (nextClosed) {
    next.closed = true;
    const rawClosedAt = fields.closedAt !== undefined ? fields.closedAt.trim() : (job?.closedAt?.trim() ?? '');
    next.closedAt = rawClosedAt || todayYmd();
    const rawReason = fields.closedReason !== undefined ? fields.closedReason.trim() : (job?.closedReason?.trim() ?? '');
    if (rawReason) next.closedReason = rawReason;
    else delete next.closedReason;
  } else {
    delete next.closed;
    delete next.closedAt;
    delete next.closedReason;
  }
  return next;
}

/** Why a job can't be saved with this name ('' when it can): it needs one, and no other job may have it. */
export function whyNotJobName(db: Db, name: string, id?: string): string {
  if (!name.trim()) return 'A job needs a name.';
  const dup = db.jobs.find((j) => j.id !== id && j.name.trim().toLowerCase() === name.trim().toLowerCase());
  return dup ? `There's already a job called "${dup.name}".` : '';
}

/** Adds the job, or saves it over the one with its id. */
export const putJob = (d: Db, job: Job): Db =>
  ({ ...d, jobs: d.jobs.some((j) => j.id === job.id) ? d.jobs.map((j) => (j.id === job.id ? job : j)) : [...d.jobs, job] });

/** Makes `customerId` the job's main customer in place of `current` ('' for none), keeping anyone else on the job. */
export function setJobCustomer(d: Db, jobId: string, customerId: string, current = ''): Db {
  if (customerId === current) return d;
  let jobLinks = d.jobLinks.filter((l) => !(l.jobId === jobId && l.partyId === current && l.role === 'Customer'));
  if (customerId && !jobLinks.some((l) => l.jobId === jobId && l.partyId === customerId && l.role === 'Customer')) {
    jobLinks = [...jobLinks, { id: uid('l'), jobId, partyId: customerId, role: 'Customer' }];
  }
  return { ...d, jobLinks };
}

/** Why someone can't be put on a job in this role ('' when they can): a role is needed, and once per person per job. */
export function whyNotJobLink(db: Db, link: Omit<JobLink, 'id'>, id?: string): string {
  if (!link.jobId || !link.partyId) return 'Choose a job and who to put on it.';
  if (!link.role.trim()) return 'Give them a role on the job.';
  const dup = db.jobLinks.some((l) => l.id !== id && l.jobId === link.jobId && l.partyId === link.partyId && l.role.toLowerCase() === link.role.trim().toLowerCase());
  return dup ? 'They already have this role on the job.' : '';
}

/** Adds the link (or saves it over the one with its id), with the role tidied. */
export function putJobLink(d: Db, link: Omit<JobLink, 'id'> & { id?: string }): Db {
  const next: JobLink = { id: link.id ?? uid('l'), jobId: link.jobId, partyId: link.partyId, role: link.role.trim() };
  return { ...d, jobLinks: d.jobLinks.some((l) => l.id === next.id) ? d.jobLinks.map((l) => (l.id === next.id ? next : l)) : [...d.jobLinks, next] };
}
