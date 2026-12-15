// Unit tests for Schedule Gantt drag/resize date math and line-item reordering (src/plugins/schedule/rules.ts).
import type { ScheduleItem } from '../src/plugins/schedule/items';
import {
  applyBarDrag,
  moveScheduleEntryBy,
  nextScheduleSort,
  reorderScheduleEntries,
  shiftYmd,
  sortScheduleItems,
  timelineBounds,
} from '../src/plugins/schedule/rules';
import type { ScheduleEntry } from '../src/plugins/schedule/types';

let passed = 0;
let failed = 0;

function check(cond: boolean, msg: string) {
  if (cond) {
    passed += 1;
    console.log(`✓ ${msg}`);
  } else {
    failed += 1;
    console.error(`✗ ${msg}`);
  }
}

const makeEntry = (overrides: Partial<ScheduleEntry> & Pick<ScheduleEntry, 'id' | 'jobId' | 'name' | 'start' | 'end'>): ScheduleEntry => ({
  crewIds: [],
  progress: 0,
  ...overrides,
});

// 1. Date shift & bar drag/resize math (including month/year boundaries and clamping)
{
  check(shiftYmd('2026-12-30', 3) === '2027-01-02', 'shiftYmd crosses year boundary cleanly in UTC');
  check(shiftYmd('2027-01-02', -3) === '2026-12-30', 'shiftYmd steps backward across year boundary cleanly');

  const base = { start: '2026-11-10', end: '2026-11-15' };
  const movedFwd = applyBarDrag(base, 'move', 4);
  check(movedFwd.start === '2026-11-14' && movedFwd.end === '2026-11-19', 'move shifts start and finish together preserving exact duration');

  const movedBack = applyBarDrag(base, 'move', -10);
  check(movedBack.start === '2026-10-31' && movedBack.end === '2026-11-05', 'move backward crosses month boundary preserving duration');

  const shrinkStart = applyBarDrag(base, 'resize-start', 2);
  check(shrinkStart.start === '2026-11-12' && shrinkStart.end === '2026-11-15', 'resize-start moves start forward while holding finish fixed');

  const clampStart = applyBarDrag(base, 'resize-start', 20);
  check(clampStart.start === '2026-11-15' && clampStart.end === '2026-11-15', 'resize-start clamps at finish date (minimum 1-day span)');

  const extendEnd = applyBarDrag(base, 'resize-end', 5);
  check(extendEnd.start === '2026-11-10' && extendEnd.end === '2026-11-20', 'resize-end extends finish while holding start fixed');

  const clampEnd = applyBarDrag(base, 'resize-end', -20);
  check(clampEnd.start === '2026-11-10' && clampEnd.end === '2026-11-10', 'resize-end clamps at start date (minimum 1-day span)');

  const noop = applyBarDrag(base, 'move', 0);
  check(noop.start === base.start && noop.end === base.end, 'zero delta returns unchanged dates');
}

// 2. Default chronological order vs custom sort order + overlaid Projects/Tasks
{
  const e1 = makeEntry({ id: 'e1', jobId: 'j1', name: 'Framing', start: '2026-11-05', end: '2026-11-12' });
  const e2 = makeEntry({ id: 'e2', jobId: 'j1', name: 'Demo', start: '2026-11-01', end: '2026-11-04' });
  const e3 = makeEntry({ id: 'e3', jobId: 'j1', name: 'Plumbing', start: '2026-11-13', end: '2026-11-18' });
  const proj: ScheduleItem = {
    id: 'project:p1',
    jobId: 'j1',
    name: 'Permits',
    start: '2026-11-03',
    end: '2026-11-10',
    crewIds: [],
    progress: 50,
    itemKind: 'project',
  };

  const defaultOrder = sortScheduleItems([e1, e2, e3, proj]).map((x) => x.id);
  check(
    defaultOrder.join(',') === 'e2,project:p1,e1,e3',
    'without custom sort, entries and overlaid projects sort chronologically',
  );

  const customOrdered = sortScheduleItems([
    { ...e1, sort: 2 },
    { ...e2, sort: 1 },
    { ...e3, sort: 0 },
    proj,
  ]).map((x) => x.id);
  check(
    customOrdered.join(',') === 'e3,e2,e1,project:p1',
    'with custom sort, schedule entries obey sort order and overlays follow chronologically',
  );
}

// 3. Reordering entries within a job preserves other jobs by reference
{
  const j1a = makeEntry({ id: 'a', jobId: 'j1', name: 'Demo', start: '2026-11-01', end: '2026-11-04' });
  const j1b = makeEntry({ id: 'b', jobId: 'j1', name: 'Framing', start: '2026-11-05', end: '2026-11-10' });
  const j1c = makeEntry({ id: 'c', jobId: 'j1', name: 'Drywall', start: '2026-11-11', end: '2026-11-15' });
  const j2other = makeEntry({ id: 'other', jobId: 'j2', name: 'Other Job Work', start: '2026-11-02', end: '2026-11-08' });
  const all = [j1a, j1b, j1c, j2other];

  check(nextScheduleSort(all, 'j1') === undefined, 'nextScheduleSort returns undefined before custom ordering');

  // Drag Drywall (c) to top (before Demo a)
  const afterDrag = reorderScheduleEntries(all, 'j1', 'c', 'a');
  const j1Ordered = sortScheduleItems(afterDrag.filter((e) => e.jobId === 'j1'));
  check(
    j1Ordered.map((e) => `${e.id}:${e.sort}`).join(',') === 'c:0,a:1,b:2',
    'reorderScheduleEntries assigns clean sequential sort indices (0, 1, 2)',
  );
  check(
    afterDrag.find((e) => e.id === 'other') === j2other,
    'reordering entries on job 1 leaves job 2 entries untouched by reference',
  );
  check(nextScheduleSort(afterDrag, 'j1') === 3, 'nextScheduleSort returns max + 1 once custom ordering is active');

  // Move Demo (a, currently index 1) down by 1 -> c:0, b:1, a:2
  const afterMoveDown = moveScheduleEntryBy(afterDrag, 'j1', 'a', 1);
  const j1AfterDown = sortScheduleItems(afterMoveDown.filter((e) => e.jobId === 'j1'));
  check(
    j1AfterDown.map((e) => `${e.id}:${e.sort}`).join(',') === 'c:0,b:1,a:2',
    'moveScheduleEntryBy(+1) moves entry down one slot',
  );

  // Move c (index 0) up by -1 -> no-op
  const afterTopUp = moveScheduleEntryBy(afterMoveDown, 'j1', 'c', -1);
  check(
    sortScheduleItems(afterTopUp.filter((e) => e.jobId === 'j1')).map((e) => e.id).join(',') === 'c,b,a',
    'moveScheduleEntryBy(-1) at index 0 is a safe no-op',
  );
}

// 4. Timeline bounds calculation
{
  const bounds = timelineBounds(
    [{ start: '2026-11-10', end: '2026-11-25' }],
    '2026-11-15',
    45,
  );
  check(bounds.days.length >= 45 && bounds.months.length >= 2, 'timelineBounds generates at least minDays and grouped month headers');
}

console.log(`\nSchedule rules tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
