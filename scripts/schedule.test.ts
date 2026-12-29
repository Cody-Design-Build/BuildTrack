// Unit tests for Schedule Gantt drag/resize date math, dependencies (Free/Push/Shift),
// collapsible groups, theme color slots, and line-item reordering (src/plugins/schedule/rules.ts).
import type { ScheduleItem } from '../src/plugins/schedule/items';
import {
  addScheduleDependency,
  applyBarDrag,
  applyDragCascadeToEntries,
  buildJobScheduleSections,
  canLinkScheduleEntries,
  computeDragCascade,
  moveScheduleEntryBy,
  nextScheduleSort,
  removeScheduleDependency,
  removeScheduleEntry,
  renameScheduleGroup,
  reorderScheduleEntries,
  sanitizeDependencies,
  scheduleBarColorSlot,
  shiftYmd,
  sortScheduleItems,
  timelineBounds,
  wouldCreateDependencyCycle,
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

  const afterMoveDown = moveScheduleEntryBy(afterDrag, 'j1', 'a', 1);
  const j1AfterDown = sortScheduleItems(afterMoveDown.filter((e) => e.jobId === 'j1'));
  check(
    j1AfterDown.map((e) => `${e.id}:${e.sort}`).join(',') === 'c:0,b:1,a:2',
    'moveScheduleEntryBy(+1) moves entry down one slot',
  );

  const afterTopUp = moveScheduleEntryBy(afterMoveDown, 'j1', 'c', -1);
  check(
    sortScheduleItems(afterTopUp.filter((e) => e.jobId === 'j1')).map((e) => e.id).join(',') === 'c,b,a',
    'moveScheduleEntryBy(-1) at index 0 is a safe no-op',
  );
}

// 4. Finish-to-Start dependencies: cycle detection, sanitization, delete cleanup, and Free / Push / Shift modes
{
  const a = makeEntry({ id: 'a', jobId: 'j1', name: 'Demo', start: '2026-11-01', end: '2026-11-05' });
  const b = makeEntry({ id: 'b', jobId: 'j1', name: 'Framing', start: '2026-11-08', end: '2026-11-12', dependsOn: ['a'] });
  const c = makeEntry({ id: 'c', jobId: 'j1', name: 'Drywall', start: '2026-11-13', end: '2026-11-16', dependsOn: ['b'] });
  const chain = [a, b, c];

  check(wouldCreateDependencyCycle(chain, 'a', 'a'), 'self-dependency is rejected as a cycle');
  check(wouldCreateDependencyCycle(chain, 'a', 'c'), 'indirect cycle (a -> c when c -> b -> a) is detected');
  check(!wouldCreateDependencyCycle(chain, 'c', 'a'), 'valid transitive dependency (c -> a) is allowed');
  check(
    sanitizeDependencies(chain, 'a', ['a', 'c', 'missing']).length === 0,
    'sanitizeDependencies strips self, cyclic, and unknown IDs',
  );

  // Free mode: dragging A +5 days moves ONLY A
  const freeMap = computeDragCascade(chain, 'a', 'move', 5, 'free');
  check(
    freeMap.size === 1 && freeMap.get('a')?.start === '2026-11-06' && freeMap.get('a')?.end === '2026-11-10',
    'Free mode moves only the dragged bar without touching dependents',
  );

  // Push mode: dragging A +5 days (end becomes Nov 10) pushes B (was Nov 8-12 -> Nov 11-15) and cascades to C (was Nov 13-16 -> Nov 16-19)
  const pushMap = computeDragCascade(chain, 'a', 'move', 5, 'push');
  check(
    pushMap.get('a')?.end === '2026-11-10' &&
      pushMap.get('b')?.start === '2026-11-11' &&
      pushMap.get('b')?.end === '2026-11-15' &&
      pushMap.get('c')?.start === '2026-11-16' &&
      pushMap.get('c')?.end === '2026-11-19',
    'Push mode cascades overlapping delays down the dependency chain while preserving durations',
  );

  // Push mode: dragging A +1 day (end becomes Nov 6, still before B Nov 8) does NOT push B
  const pushGap = computeDragCascade(chain, 'a', 'move', 1, 'push');
  check(
    pushGap.size === 1 && pushGap.get('a')?.end === '2026-11-06',
    'Push mode respects existing buffer gap when predecessor does not collide with successor',
  );

  // Push mode: dragging A earlier (-3 days) does NOT pull B earlier
  const pushEarly = computeDragCascade(chain, 'a', 'move', -3, 'push');
  check(
    pushEarly.size === 1 && pushEarly.get('a')?.start === '2026-10-29',
    'Push mode leaves downstream booked subs in place when dragging earlier',
  );

  // Shift mode: dragging A -2 days pulls BOTH B and C earlier by 2 days (preserving gaps)
  const shiftEarly = computeDragCascade(chain, 'a', 'move', -2, 'shift');
  check(
    shiftEarly.get('a')?.start === '2026-10-30' &&
      shiftEarly.get('b')?.start === '2026-11-06' &&
      shiftEarly.get('c')?.start === '2026-11-11',
    'Shift mode moves the entire downstream chain in lockstep by the exact delta',
  );

  // Shift mode on resize-end: extending A finish +3 days shifts B and C by +3 days
  const shiftResize = applyDragCascadeToEntries(chain, 'j1', 'a', 'resize-end', 3, 'shift');
  check(
    shiftResize.find((x) => x.id === 'a')?.end === '2026-11-08' &&
      shiftResize.find((x) => x.id === 'b')?.start === '2026-11-11' &&
      shiftResize.find((x) => x.id === 'c')?.start === '2026-11-16',
    'Shift mode on resize-end shifts downstream bars by the finish-date delta',
  );

  // Delete cleanup: removing B strips B from C.dependsOn
  const afterDelete = removeScheduleEntry(chain, 'b');
  check(
    afterDelete.length === 2 && !afterDelete.find((x) => x.id === 'c')?.dependsOn,
    'removeScheduleEntry strips deleted entry ID from dependent entries',
  );

  // Direct chart drag-to-link validation & immutable mutations
  const otherJob = makeEntry({ id: 'x', jobId: 'j2', name: 'Other Job', start: '2026-11-01', end: '2026-11-03' });
  const pool = [...chain, otherJob];
  check(canLinkScheduleEntries(pool, 'a', 'a').ok === false, 'canLinkScheduleEntries rejects self-link');
  check(canLinkScheduleEntries(pool, 'a', 'b').ok === false, 'canLinkScheduleEntries rejects duplicate link');
  check(canLinkScheduleEntries(pool, 'c', 'a').ok === false, 'canLinkScheduleEntries rejects cycle');
  check(canLinkScheduleEntries(pool, 'a', 'x').ok === false, 'canLinkScheduleEntries rejects cross-job link');
  check(canLinkScheduleEntries(pool, 'a', 'c').ok === true, 'canLinkScheduleEntries allows valid same-job link');

  const linked = addScheduleDependency(pool, 'a', 'c');
  const linkedC = linked.find((e) => e.id === 'c')!;
  check(
    linkedC.dependsOn?.includes('a') === true &&
      linkedC.dependsOn?.includes('b') === true &&
      linkedC.start === c.start &&
      linkedC.end === c.end,
    'addScheduleDependency appends predecessor without altering dates',
  );
  check(
    linked.find((e) => e.id === 'a') === a && linked.find((e) => e.id === 'x') === otherJob,
    'addScheduleDependency preserves untouched records by reference',
  );

  const unlinked = removeScheduleDependency(linked, 'a', 'c');
  const unlinkedC = unlinked.find((e) => e.id === 'c')!;
  check(
    unlinkedC.dependsOn?.length === 1 && unlinkedC.dependsOn[0] === 'b',
    'removeScheduleDependency removes only the targeted predecessor',
  );
  const fullyUnlinked = removeScheduleDependency(unlinked, 'b', 'c');
  check(
    fullyUnlinked.find((e) => e.id === 'c')?.dependsOn === undefined,
    'removeScheduleDependency deletes dependsOn when last predecessor is removed',
  );
}

// 5. Collapsible groups & theme-aware status/group color slots
{
  const g1 = makeEntry({ id: 'g1', jobId: 'j1', name: 'Demo', group: 'Rough-In', start: '2026-11-01', end: '2026-11-05', progress: 100 });
  const g2 = makeEntry({ id: 'g2', jobId: 'j1', name: 'Framing', group: 'Rough-In', start: '2026-11-06', end: '2026-11-12', progress: 50 });
  const g3 = makeEntry({ id: 'g3', jobId: 'j1', name: 'Paint', group: 'Finishes', start: '2026-11-20', end: '2026-11-25', progress: 0 });
  const g4 = makeEntry({ id: 'g4', jobId: 'j1', name: 'Cleanup', start: '2026-11-26', end: '2026-11-27', progress: 0 });

  const sections = buildJobScheduleSections([g1, g2, g3, g4]);
  check(
    sections.length === 3 &&
      sections[0].name === 'Rough-In' &&
      sections[0].start === '2026-11-01' &&
      sections[0].end === '2026-11-12' &&
      sections[0].progress === 75 &&
      sections[1].name === 'Finishes' &&
      sections[2].name === 'General',
    'buildJobScheduleSections rolls up groups with accurate span dates, average progress, and distinct theme color slots',
  );
  check(sections[0].colorSlot !== sections[1].colorSlot, 'distinct groups receive distinct theme color slots');

  const renamed = renameScheduleGroup([g1, g2, g3], 'j1', 'Rough-In', 'Site & Framing');
  check(
    renamed.filter((e) => e.group === 'Site & Framing').length === 2,
    'renameScheduleGroup renames all entries in that group on the job',
  );

  // Theme-aware color coding: Done = green, Late = red, Active = group color (or blue if ungrouped)
  check(scheduleBarColorSlot(g1, '2026-11-15', 'teal') === 'green', 'completed entry is always green');
  check(scheduleBarColorSlot(g2, '2026-11-15', 'teal') === 'red', 'incomplete entry past finish date is red (late)');
  check(scheduleBarColorSlot(g3, '2026-11-15', 'purple') === 'purple', 'on-schedule grouped entry uses its group theme color');
  check(scheduleBarColorSlot(g4, '2026-11-15') === 'blue', 'on-schedule ungrouped entry uses blue');
}

// 6. Timeline bounds calculation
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
