// Pure unit tests for Jobs Board & List filtering, sorting, presets, and stage grouping.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import type { Job, JobStatus } from '../src/data';
import { buildJob, isJobActive, isJobClosed, isJobOpen } from '../src/jobs';
import { todayYmd } from '../src/model';
import {
  ALL_JOB_STATUSES,
  DEFAULT_JOB_SORT,
  areAllStatusesVisible,
  boardColumns,
  formatJobSort,
  groupJobsByStage,
  nextJobSort,
  parseClosedFilter,
  parseJobSort,
  parseStagePreset,
  parseVisibleStatuses,
  selectJobs,
  stageStatusesFor,
  toggleJobStatus,
} from '../src/plugins/jobs/jobs-view';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const makeJob = (id: string, name: string, status: JobStatus, total: number, address = ''): Job => ({
  id,
  name,
  address,
  status,
  total,
  projectedCost: 0,
  start: '2026-01-01',
  end: '2026-12-31',
  progress: 0,
});

const CUSTOMERS: Record<string, string> = {
  j1: 'Zara Builders',
  j2: 'Alpha Homes',
  j3: 'Beta Household',
  j4: 'Delta Estates',
  j5: 'Gamma Studio',
  j6: 'Cedar Family',
  j7: 'Omega Group',
};
const customerName = (id: string) => CUSTOMERS[id] ?? '';

const sample: Job[] = [
  makeJob('j7', 'Zeta Closeout', 'Completed', 450000, '700 Pine St'),
  makeJob('j5', 'Maple Kitchen', 'In Progress', 220000, '500 Maple Ave'),
  makeJob('j3', 'Beta Addition', 'Estimating', 90000, '300 Oak St'),
  makeJob('j1', 'First Lead', 'Lead', 0, '100 Main St'),
  makeJob('j6', 'Punch House', 'Punch List', 310000, '600 Birch Rd'),
  makeJob('j2', 'Alpha Remodel', 'Estimating', 150000, '200 Elm St'),
  makeJob('j4', 'Precon ADU', 'Pre-Construction', 180000, '400 Cedar Way'),
];

// 1. Default pipeline ordering (JOB_STATUSES index, tie-broken by job.name)
const defaultOrdered = selectJobs(sample, { customerName });
check(
  'default pipeline order follows JOB_STATUSES and tie-breaks by name',
  same(
    defaultOrdered.map((j) => j.id),
    ['j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'j7'],
  ),
  defaultOrdered.map((j) => `${j.id}:${j.status}`).join(', '),
);

// 2. Hide completed removes Completed jobs in default (All) preset
const noCompleted = selectJobs(sample, { hideCompleted: true, customerName });
check(
  'hideCompleted filters out Completed jobs',
  !noCompleted.some((j) => j.status === 'Completed') && noCompleted.length === 6,
  `got ${noCompleted.length} jobs`,
);

// 3. Stage presets
const precon = selectJobs(sample, { stage: 'precon', customerName });
check(
  'Pre-construction preset includes Lead, Estimating, Negotiating, Pre-Construction only',
  same(
    precon.map((j) => j.id),
    ['j1', 'j2', 'j3', 'j4'],
  ),
  precon.map((j) => j.id).join(', '),
);

const active = selectJobs(sample, { stage: 'active', customerName });
check(
  'Active preset includes In Progress and Punch List only',
  same(
    active.map((j) => j.id),
    ['j5', 'j6'],
  ),
  active.map((j) => j.id).join(', '),
);

// 4. Completed preset overrides hideCompleted
const completedWithHide = selectJobs(sample, { stage: 'completed', hideCompleted: true, customerName });
check(
  'Completed preset overrides hideCompleted so completed jobs are shown',
  same(
    completedWithHide.map((j) => j.id),
    ['j7'],
  ),
  completedWithHide.map((j) => j.id).join(', '),
);
check(
  'stageStatusesFor("completed", true) still returns ["Completed"]',
  same(stageStatusesFor('completed', true), ['Completed']),
);
check(
  'boardColumns keeps Completed column when stage="completed" even with hideCompleted=true',
  same(
    boardColumns(completedWithHide, { stage: 'completed', hideCompleted: true, hideEmpty: false }).map((c) => c.name),
    ['Completed'],
  ),
);
check(
  'boardColumns hides Completed column when stage="all" and hideCompleted=true',
  !boardColumns(noCompleted, { stage: 'all', hideCompleted: true, hideEmpty: false }).some((c) => c.name === 'Completed'),
);

// 5. Column sort & URL parsing/formatting
check('parseStagePreset defaults unknown values to all', parseStagePreset('bogus') === 'all' && parseStagePreset('active') === 'active');
check('parseJobSort defaults to pipeline asc', same(parseJobSort(null), DEFAULT_JOB_SORT) && same(parseJobSort('bad'), DEFAULT_JOB_SORT));
check('formatJobSort omits default sort from URL', formatJobSort(DEFAULT_JOB_SORT) === '');
check('formatJobSort round-trips non-default sorts', same(parseJobSort(formatJobSort({ field: 'total', dir: 'desc' })), { field: 'total', dir: 'desc' }));
check('nextJobSort toggles asc/desc on same column and starts total on desc', same(nextJobSort(DEFAULT_JOB_SORT, 'pipeline'), { field: 'pipeline', dir: 'desc' }) && same(nextJobSort(DEFAULT_JOB_SORT, 'total'), { field: 'total', dir: 'desc' }) && same(nextJobSort({ field: 'total', dir: 'desc' }, 'total'), { field: 'total', dir: 'asc' }));

const byNameDesc = selectJobs(sample, { sort: { field: 'name', dir: 'desc' }, customerName });
check(
  'sort by name desc orders Z to A',
  byNameDesc[0].id === 'j7' && byNameDesc[byNameDesc.length - 1].id === 'j2',
  byNameDesc.map((j) => j.name).join(', '),
);

const byCustomerAsc = selectJobs(sample, { sort: { field: 'customer', dir: 'asc' }, customerName });
check(
  'sort by customer asc orders by customer name',
  same(
    byCustomerAsc.map((j) => j.id),
    ['j2', 'j3', 'j6', 'j4', 'j5', 'j7', 'j1'],
  ),
  byCustomerAsc.map((j) => `${j.id}:${customerName(j.id)}`).join(', '),
);

const byTotalDesc = selectJobs(sample, { sort: { field: 'total', dir: 'desc' }, customerName });
check(
  'sort by total desc orders highest total first',
  same(
    byTotalDesc.map((j) => j.id),
    ['j7', 'j6', 'j5', 'j4', 'j2', 'j3', 'j1'],
  ),
  byTotalDesc.map((j) => `${j.id}:${j.total}`).join(', '),
);

const byPipelineDesc = selectJobs(sample, { sort: { field: 'pipeline', dir: 'desc' }, customerName });
check(
  'sort by pipeline desc reverses stage order while tie-breaking by name',
  same(
    byPipelineDesc.map((j) => j.id),
    ['j7', 'j6', 'j5', 'j4', 'j2', 'j3', 'j1'],
  ),
  byPipelineDesc.map((j) => `${j.id}:${j.status}`).join(', '),
);

// 6. Stage grouping
const groups = groupJobsByStage(defaultOrdered);
check(
  'groupJobsByStage groups in pipeline order with counts and totals',
  same(
    groups.map((g) => ({ status: g.status, count: g.jobs.length, total: g.total })),
    [
      { status: 'Lead', count: 1, total: 0 },
      { status: 'Estimating', count: 2, total: 240000 },
      { status: 'Pre-Construction', count: 1, total: 180000 },
      { status: 'In Progress', count: 1, total: 220000 },
      { status: 'Punch List', count: 1, total: 310000 },
      { status: 'Completed', count: 1, total: 450000 },
    ],
  ),
  JSON.stringify(groups.map((g) => ({ status: g.status, count: g.jobs.length, total: g.total }))),
);

const reverseGroups = groupJobsByStage(byPipelineDesc, 'desc');
check(
  'groupJobsByStage respects desc direction when sorted by pipeline desc',
  reverseGroups[0].status === 'Completed' && reverseGroups[reverseGroups.length - 1].status === 'Lead',
);

const withEmptyGroups = groupJobsByStage(defaultOrdered, 'asc', stageStatusesFor('all', false));
check(
  'groupJobsByStage includes empty drop-target statuses when includeStatuses is passed',
  withEmptyGroups.some((g) => g.status === 'Negotiating' && g.jobs.length === 0 && g.total === 0) &&
    withEmptyGroups.length === stageStatusesFor('all', false).length,
  withEmptyGroups.map((g) => `${g.status}:${g.jobs.length}`).join(', '),
);

// 7. Search filter works with stage and hideCompleted
const searched = selectJobs(sample, { query: 'elm', customerName });
check('search matches job address', same(searched.map((j) => j.id), ['j2']));

// 8. Multi-status toggle helpers & filtering
check('parseVisibleStatuses defaults invalid/missing storage to all statuses in pipeline order', same(parseVisibleStatuses(null), ALL_JOB_STATUSES) && same(parseVisibleStatuses('bad'), ALL_JOB_STATUSES));
check('parseVisibleStatuses keeps valid statuses in pipeline order and drops unknown values', same(parseVisibleStatuses(['Completed', 'Lead', 'Bogus', 'Lead']), ['Lead', 'Completed']));
check('parseVisibleStatuses preserves explicit empty array', same(parseVisibleStatuses([]), []));
const toggledOff = toggleJobStatus(ALL_JOB_STATUSES, 'Completed');
check('toggleJobStatus turns a status off while keeping pipeline order', !toggledOff.includes('Completed') && toggledOff.length === ALL_JOB_STATUSES.length - 1 && !areAllStatusesVisible(toggledOff));
const toggledBackOn = toggleJobStatus(toggledOff, 'Completed');
check('toggleJobStatus turns a status back on in pipeline order', same(toggledBackOn, ALL_JOB_STATUSES) && areAllStatusesVisible(toggledBackOn));
const filteredByStatuses = selectJobs(sample, { statuses: ['Lead', 'In Progress'], customerName });
check('selectJobs filters strictly by explicit statuses in pipeline order', same(filteredByStatuses.map((j) => j.id), ['j1', 'j5']));
const colsByStatuses = boardColumns(filteredByStatuses, { statuses: ['Lead', 'Negotiating', 'In Progress'], hideEmpty: false });
check('boardColumns respects explicit statuses list', same(colsByStatuses.map((c) => c.name), ['Lead', 'Negotiating', 'In Progress']));

// 9. buildJob close/reopen lifecycle & canonical helpers
const openJob = buildJob({ name: '697 Rhode Island - Remodel', address: '697 Rhode Island St', status: 'Estimating' });
check(
  'new job defaults to open with no closed fields',
  isJobOpen(openJob) && !isJobClosed(openJob) && isJobActive(openJob) && !('closed' in openJob) && !('closedAt' in openJob) && !('closedReason' in openJob),
);

const closedEstimating = buildJob({ closed: true, closedReason: '  Client paused project  ' }, openJob);
check(
  'closing a job stamps closed=true, today closedAt, trimmed closedReason, and preserves status',
  isJobClosed(closedEstimating) &&
    !isJobOpen(closedEstimating) &&
    !isJobActive(closedEstimating) &&
    closedEstimating.status === 'Estimating' &&
    closedEstimating.closedAt === todayYmd() &&
    closedEstimating.closedReason === 'Client paused project',
);

const closedWithCustomDate = buildJob({ closed: true, closedAt: '2026-10-15', closedReason: 'Lost bid' }, openJob);
const reclosedIdempotent = buildJob({ closed: true }, closedWithCustomDate);
check(
  're-closing an already closed job is idempotent and preserves closedAt and closedReason',
  reclosedIdempotent.closed === true &&
    reclosedIdempotent.closedAt === '2026-10-15' &&
    reclosedIdempotent.closedReason === 'Lost bid',
);

const editedWhileClosed = buildJob({ name: '697 Rhode Island - Updated' }, closedWithCustomDate);
check(
  'editing another field on a closed job preserves closed state and metadata',
  editedWhileClosed.name === '697 Rhode Island - Updated' &&
    editedWhileClosed.closed === true &&
    editedWhileClosed.closedAt === '2026-10-15' &&
    editedWhileClosed.closedReason === 'Lost bid',
);

const reopenedJob = buildJob({ closed: false }, closedEstimating);
check(
  'reopening a job clears closed, closedAt, and closedReason while preserving status',
  isJobOpen(reopenedJob) &&
    !isJobClosed(reopenedJob) &&
    isJobActive(reopenedJob) &&
    reopenedJob.status === 'Estimating' &&
    !('closed' in reopenedJob) &&
    !('closedAt' in reopenedJob) &&
    !('closedReason' in reopenedJob),
);

const completedOpenJob = buildJob({ name: 'Done Bath', status: 'Completed' });
check(
  'isJobActive is false for Completed open jobs, while isJobOpen remains true',
  isJobOpen(completedOpenJob) && !isJobClosed(completedOpenJob) && !isJobActive(completedOpenJob),
);

// 10. Open / Closed / All filtering in jobs-view
check(
  'parseClosedFilter defaults unknown/null to open and accepts closed/all',
  parseClosedFilter(null) === 'open' &&
    parseClosedFilter('bogus') === 'open' &&
    parseClosedFilter('closed') === 'closed' &&
    parseClosedFilter('all') === 'all',
);

const closedSampleJob: Job = {
  ...makeJob('j8', '697 Rhode Island - Remodel', 'Estimating', 0, '697 Rhode Island St'),
  closed: true,
  closedAt: '2026-11-20',
  closedReason: 'Went with another GC',
};
const withClosedSample: Job[] = [...sample, closedSampleJob];

const openDefault = selectJobs(withClosedSample, { customerName });
check(
  'selectJobs hides closed jobs by default (open filter)',
  !openDefault.some((j) => j.id === 'j8') && openDefault.length === sample.length,
  `got ${openDefault.length}`,
);

const closedOnly = selectJobs(withClosedSample, { closedFilter: 'closed', customerName });
check(
  'selectJobs with closedFilter="closed" returns only closed jobs regardless of pipeline status',
  same(closedOnly.map((j) => j.id), ['j8']) && closedOnly[0].status === 'Estimating',
  closedOnly.map((j) => j.id).join(', '),
);

const allIncludingClosed = selectJobs(withClosedSample, { closedFilter: 'all', customerName });
check(
  'selectJobs with closedFilter="all" returns both open and closed jobs',
  allIncludingClosed.some((j) => j.id === 'j8') && allIncludingClosed.length === sample.length + 1,
);

const closedReasonSearch = selectJobs(withClosedSample, { closedFilter: 'all', query: 'another gc', customerName });
check(
  'selectJobs search matches closedReason on closed jobs',
  same(closedReasonSearch.map((j) => j.id), ['j8']),
);

if (failed) {
  console.error(`\n${failed} jobs-view check${failed === 1 ? '' : 's'} failed.`);
  process.exit(1);
}
console.log('\nAll jobs-view checks passed.');
