import assert from 'node:assert/strict';
import { boardDates, parseHours, buildRows, checkShifts, matchingAssignments } from '../src/plugins/crew/boardRules';

assert.deepEqual(boardDates('2026-12-31', '2027-01-04', [1, 2, 3, 4, 5]), ['2026-12-31', '2027-01-01', '2027-01-04']);
assert.equal(parseHours('7.5'), 450);
assert.equal(parseHours('7:30'), 450);
for (const bad of ['7:90', '-1', '24:01', '0', '', '1e1']) assert.equal(parseHours(bad), 0);
const base = { personId: 'a', site: 'Oak', jobId: 'oak', hours: '5', start: '', end: '', breakMinutes: 0 };
const dates = ['2026-12-30'];
const split = buildRows(
  [base, { ...base, site: 'Pine', jobId: 'pine', hours: '3' }, { ...base, personId: 'b', hours: '8' }],
  dates,
);
assert.deepEqual(
  split.map((e) => e.minutes),
  [300, 180, 480],
);
const timed = { ...base, start: '07:30', end: '16:00', breakMinutes: 30 };
assert.equal(buildRows([timed], dates)[0].minutes, 480);
assert.deepEqual(
  buildRows([{ ...base, start: '22:30', end: '01:15' }], dates).map((e) => [e.day, e.start, e.minutes]),
  [
    ['2026-12-30', 1350, 90],
    ['2026-12-31', 0, 75],
  ],
);
const work = buildRows([timed], dates)[0];
assert.equal(checkShifts([work], [], false).error, '');
assert.ok(checkShifts([work, { ...work, start: 910 }], [], false).error);
assert.ok(checkShifts([work, { ...work, start: 910 }], [], true).conflicts.length);
assert.equal(checkShifts([work, { ...work, start: 960, minutes: 45 }], [], false).error, '');
assert.ok(checkShifts([split[0], split[0]], [], false).duplicate);
assert.ok(checkShifts([{ ...split[0], minutes: 1200 }, split[0]], [], false).error);
console.log('✓ Crew board dates, split sites, duration entry, breaks, overnight split, duplicate and overlap checks');

const plan = { ...split[0], id: 'planned', status: 'planned' as const, updated: '', actor: '', source: '' };
assert.deepEqual(matchingAssignments(split, [plan]), ['planned', undefined, undefined]);
assert.deepEqual(matchingAssignments([split[0]], [plan, { ...plan, id: 'another' }]), [undefined]);
assert.deepEqual(
  matchingAssignments([split[0]], [plan, { ...plan, id: 'actual', assignmentId: 'planned', status: 'draft' }]),
  [undefined],
);
assert.equal(checkShifts([{ ...plan, minutes: 0 }], [], true).error, '');
assert.ok(checkShifts([{ ...plan, minutes: 0 }], [], false).error);
const night = { ...base, start: '23:45', end: '07:45', breakMinutes: 30 };
assert.deepEqual(
  buildRows([night], dates).map((row) => row.minutes),
  [15, 435],
);
assert.deepEqual(
  buildRows([{ ...night, start: '22:00' }], dates, 'before').map((row) => row.minutes),
  [90, 465],
);

import { copyWeek } from '../src/plugins/crew/boardRules';
import type { Entry } from '../src/plugins/crew/types';
{
  const shift: Entry = {
    personId: 'x',
    day: '2026-12-21',
    minutes: 480,
    site: 'Shop',
    jobId: '',
    status: 'planned',
    id: 'p',
    actor: 'test',
    source: '',
    updated: '',
  };
  const copied = copyWeek([shift, { ...shift, status: 'submitted', id: 'w' }], '2026-12-28', ['x']);
  assert.deepEqual(copied, [
    {
      personId: 'x',
      day: '2026-12-28',
      minutes: 480,
      site: 'Shop',
      jobId: '',
      start: undefined,
      breakMinutes: undefined,
    },
  ]);
  assert.equal(copyWeek([shift, { ...shift, day: '2026-12-28', id: 'q' }], '2026-12-28', ['x']).length, 0);
  assert.equal(copyWeek([shift], '2026-12-28', []).length, 0);
}
