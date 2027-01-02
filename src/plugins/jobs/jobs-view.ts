import { JOB_STATUSES, type Job, type JobStatus } from '../../data';
import { contractTotal, isJobClosed, isJobOpen } from '../../jobs';

export type JobClosedFilter = 'open' | 'closed' | 'all';

export function parseClosedFilter(raw: string | null | undefined): JobClosedFilter {
  if (raw === 'closed' || raw === 'all') return raw;
  return 'open';
}

export const ALL_JOB_STATUSES: readonly JobStatus[] = JOB_STATUSES.map((s) => s.name);

const VALID_STATUSES = new Set<JobStatus>(ALL_JOB_STATUSES);

export function parseVisibleStatuses(raw: unknown): JobStatus[] {
  if (!Array.isArray(raw)) return [...ALL_JOB_STATUSES];
  const picked = new Set<JobStatus>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_STATUSES.has(item as JobStatus)) {
      picked.add(item as JobStatus);
    }
  }
  return ALL_JOB_STATUSES.filter((s) => picked.has(s));
}

export function toggleJobStatus(visible: readonly JobStatus[], status: JobStatus): JobStatus[] {
  const next = new Set(visible);
  if (next.has(status)) next.delete(status);
  else next.add(status);
  return ALL_JOB_STATUSES.filter((s) => next.has(s));
}

export function areAllStatusesVisible(visible: readonly JobStatus[]): boolean {
  const set = new Set(visible);
  return ALL_JOB_STATUSES.every((s) => set.has(s));
}

export type JobStagePreset = 'all' | 'precon' | 'active' | 'completed';

export interface StagePresetDef {
  id: JobStagePreset;
  label: string;
  statuses: readonly JobStatus[];
}

export const JOB_STAGE_PRESETS: readonly StagePresetDef[] = [
  { id: 'all', label: 'All', statuses: JOB_STATUSES.map((s) => s.name) },
  { id: 'precon', label: 'Pre-construction', statuses: ['Lead', 'Estimating', 'Negotiating', 'Pre-Construction'] },
  { id: 'active', label: 'Active', statuses: ['In Progress', 'Punch List'] },
  { id: 'completed', label: 'Completed', statuses: ['Completed'] },
];

export type JobSortField = 'pipeline' | 'name' | 'customer' | 'total';
export type SortDir = 'asc' | 'desc';

export interface JobSort {
  field: JobSortField;
  dir: SortDir;
}

export const DEFAULT_JOB_SORT: JobSort = { field: 'pipeline', dir: 'asc' };

const STATUS_INDEX: Record<JobStatus, number> = Object.fromEntries(
  JOB_STATUSES.map((s, i) => [s.name, i]),
) as Record<JobStatus, number>;

export function statusRank(status: JobStatus): number {
  return STATUS_INDEX[status] ?? JOB_STATUSES.length;
}

export function parseStagePreset(raw: string | null | undefined): JobStagePreset {
  switch (raw) {
    case 'precon':
    case 'active':
    case 'completed':
      return raw;
    default:
      return 'all';
  }
}

export function stageStatusesFor(preset: JobStagePreset, hideCompleted: boolean): JobStatus[] {
  const def = JOB_STAGE_PRESETS.find((p) => p.id === preset) ?? JOB_STAGE_PRESETS[0];
  if (preset === 'completed') return [...def.statuses];
  return hideCompleted ? def.statuses.filter((s) => s !== 'Completed') : [...def.statuses];
}

const SORT_FIELDS = new Set<JobSortField>(['pipeline', 'name', 'customer', 'total']);

export function parseJobSort(raw: string | null | undefined): JobSort {
  if (!raw) return DEFAULT_JOB_SORT;
  const [rawField, rawDir] = raw.split(':');
  if (!SORT_FIELDS.has(rawField as JobSortField)) return DEFAULT_JOB_SORT;
  const field = rawField as JobSortField;
  const dir: SortDir = rawDir === 'desc' ? 'desc' : 'asc';
  return { field, dir };
}

export function formatJobSort(sort: JobSort): string {
  if (sort.field === DEFAULT_JOB_SORT.field && sort.dir === DEFAULT_JOB_SORT.dir) return '';
  return sort.dir === 'desc' ? `${sort.field}:desc` : sort.field;
}

export function nextJobSort(current: JobSort, clicked: JobSortField): JobSort {
  if (current.field === clicked) {
    return { field: clicked, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  }
  return { field: clicked, dir: clicked === 'total' ? 'desc' : 'asc' };
}

export function compareJobs(a: Job, b: Job, sort: JobSort, customerName: (jobId: string) => string): number {
  const mult = sort.dir === 'desc' ? -1 : 1;
  let cmp = 0;
  switch (sort.field) {
    case 'pipeline':
      cmp = statusRank(a.status) - statusRank(b.status);
      break;
    case 'name':
      cmp = a.name.localeCompare(b.name);
      break;
    case 'customer':
      cmp = (customerName(a.id) || '').localeCompare(customerName(b.id) || '');
      break;
    case 'total':
      cmp = a.total === undefined || b.total === undefined ? 0 : a.total - b.total;
      break;
  }
  if (cmp !== 0) return cmp * mult;
  return a.name.localeCompare(b.name);
}

export interface SelectJobsOptions {
  query?: string;
  statuses?: readonly JobStatus[];
  stage?: JobStagePreset;
  hideCompleted?: boolean;
  closedFilter?: JobClosedFilter;
  sort?: JobSort;
  customerName: (jobId: string) => string;
  searchHaystack?: (job: Job) => string;
}

export function selectJobs(jobs: readonly Job[], opts: SelectJobsOptions): Job[] {
  const allowed = new Set(
    opts.statuses !== undefined ? opts.statuses : stageStatusesFor(opts.stage ?? 'all', Boolean(opts.hideCompleted)),
  );
  const closedFilter = opts.closedFilter ?? 'open';
  const needle = (opts.query ?? '').trim().toLowerCase();
  const sort = opts.sort ?? DEFAULT_JOB_SORT;
  return jobs
    .filter((j) => {
      if (closedFilter === 'open' && isJobClosed(j)) return false;
      if (closedFilter === 'closed' && isJobOpen(j)) return false;
      if (!allowed.has(j.status)) return false;
      if (!needle) return true;
      const hay = (
        opts.searchHaystack ? opts.searchHaystack(j) : `${j.name} ${j.address} ${opts.customerName(j.id)} ${j.closedReason ?? ''}`
      ).toLowerCase();
      return hay.includes(needle);
    })
    .sort((a, b) => compareJobs(a, b, sort, opts.customerName));
}

export interface JobStageGroup {
  status: JobStatus;
  jobs: Job[];
  total?: number;
}

export function groupJobsByStage(
  jobs: readonly Job[],
  dir: SortDir = 'asc',
  includeStatuses?: readonly JobStatus[],
): JobStageGroup[] {
  const order = dir === 'desc' ? [...JOB_STATUSES].reverse() : JOB_STATUSES;
  const include = includeStatuses ? new Set(includeStatuses) : undefined;
  const byStatus = new Map<JobStatus, Job[]>();
  for (const job of jobs) {
    const list = byStatus.get(job.status);
    if (list) list.push(job);
    else byStatus.set(job.status, [job]);
  }
  const groups: JobStageGroup[] = [];
  for (const s of order) {
    const list = byStatus.get(s.name) ?? [];
    if (list.length === 0 && !include?.has(s.name)) continue;
    groups.push({
      status: s.name,
      jobs: list,
      total: contractTotal(list),
    });
  }
  return groups;
}

export function boardColumns(
  jobs: readonly Job[],
  opts: { statuses?: readonly JobStatus[]; stage?: JobStagePreset; hideCompleted?: boolean; hideEmpty: boolean },
) {
  const allowed = new Set(
    opts.statuses !== undefined ? opts.statuses : stageStatusesFor(opts.stage ?? 'all', Boolean(opts.hideCompleted)),
  );
  return JOB_STATUSES.filter((s) => allowed.has(s.name) && (!opts.hideEmpty || jobs.some((j) => j.status === s.name)));
}
