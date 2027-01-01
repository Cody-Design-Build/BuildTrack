import assert from 'node:assert/strict';
import { surfaceRows } from '../src/plugins/surface/data';
import type { TaskRef } from '../src/plugins/sdk';

const task = (id: string, due?: string, privateFor?: string): TaskRef => ({
  id, name: id, due, privateFor, done: false, assignees: [], href: '/tasks?id=' + id, jobId: 'j',
});
const tasks = [
  task('later', '2027-01-13'), task('last', '2027-01-12'), task('today', '2026-12-30', 'me'),
  task('late', '2026-12-29'), task('private', '2026-12-28', 'other'), task('undated'),
  { ...task('done', '2026-12-28'), done: true },
];
const jobs = [
  { id: 'j', name: 'Example', status: 'Lead' as const, end: '' },
  { id: 'c', name: 'Closed', status: 'Lead' as const, closed: true, end: '' },
  { id: 'd', name: 'Finished', status: 'Completed' as const, end: '' },
];
const rows = surfaceRows(jobs, tasks, 'me', '2026-12-30');
assert.deepEqual(rows.jobs?.map(r => r.name), ['Example']);
assert.deepEqual(rows.tasks?.map(r => r.name), ['late', 'today', 'last', 'later', 'undated']);
assert.deepEqual(rows.overdue?.map(r => r.name), ['late']);
assert.deepEqual(rows.lookahead?.map(r => r.name), ['today', 'last']);
assert.equal(rows.tasks?.[0].detail, 'Example');
assert.equal(rows.tasks?.[0].meta, 'No type · Unassigned');
const unavailable = surfaceRows(undefined, tasks, undefined, '2026-12-30');
assert.equal(unavailable.jobs, undefined);
assert.equal(unavailable.tasks?.[0].detail, '');
assert.deepEqual(unavailable.lookahead?.map(r => r.name), ['last']);
assert.equal(surfaceRows(jobs, undefined, 'me', '2026-12-30').overdue, undefined);
console.log('Surface data checks passed');
