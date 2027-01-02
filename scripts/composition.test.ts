import assert from 'node:assert/strict';
import { barCounts, compositionData } from '../src/composition-data';
import { composeList, composedViewSchema, type Widget } from '../src/composition';
import { seed } from '../src/seed';
import type { TaskRef } from '../src/plugins/sdk';

const db = seed();
const [first, second] = db.jobs;
const company = db.accounts[0];
const person = db.people[0];
company.types = ['Vendor', 'Supplier'];
company.bankAccountNumber = 'never-display';
company.notes = 'never-display';
db.jobLinks = [
  { id: 'a', partyId: company.id, jobId: first.id, role: 'Vendor' },
  { id: 'b', partyId: company.id, jobId: first.id, role: 'Supplier' },
  { id: 'c', partyId: company.id, jobId: second.id, role: 'Vendor' },
  { id: 'd', partyId: person.id, jobId: first.id, role: 'Site Contact' },
];
const sample: TaskRef = {
  id: 'late',
  name: 'Verify permits',
  jobId: first.id,
  due: '2026-12-29',
  done: false,
  type: 'Inspection',
  assignees: ['other', 'me'],
  href: '/tasks?id=late',
};
const tasks = [
  sample,
  { ...sample, id: 'private', privateFor: 'other' },
  { ...sample, id: 'done', done: true },
  { ...sample, id: 'today', due: '2026-12-30', privateFor: 'me' },
  { ...sample, id: 'next', due: '2027-01-12', jobId: second.id, assignees: [] },
  { ...sample, id: 'outside', due: '2027-01-13', jobId: second.id, assignees: [] },
  { ...sample, id: 'org', due: '', jobId: undefined, assignees: [] },
];
const input = { db, tasks, today: '2026-12-30', routes: new Set(['/jobs', '/tasks', '/contacts']), viewer: 'me' };
const before = JSON.stringify([db, tasks]);
const { query, jobs } = compositionData(input);
const widget: Widget = { kind: 'table', source: 'tasks', title: 'Tasks' };
const contacts: Widget = { ...widget, source: 'contacts', groupBy: 'job' };
const jobFilter = { jobId: first.id };
assert.equal(jobs.length, db.jobs.length);
assert.deepEqual(
  query({ ...widget, source: 'jobs' }, jobFilter)?.map((r) => r.id),
  [first.id],
);
assert.equal(query(widget, jobFilter)?.length, 3);
assert.equal(query(contacts, jobFilter)?.length, 2);
assert.ok(query(contacts, jobFilter)?.every((r) => r.group === first.name));
const vendors = query({ ...contacts, status: 'supPLIER', kind: 'metric' }, jobFilter);
assert.equal(vendors?.length, 1);
assert.equal(vendors?.[0].name, company.name);
assert.equal(query(contacts, {})?.length, db.accounts.length + db.people.length);
assert.ok(!JSON.stringify(query(contacts, {})).includes('never-display'));
assert.equal(query(contacts, { search: 'never-display' })?.length, 0);
assert.deepEqual(
  query({ ...widget, due: 'overdue' }, {})?.map((r) => r.id),
  ['late'],
);
assert.deepEqual(query({ ...widget, due: 'overdue' }, { due: 'today' }), []);
assert.deepEqual(
  query({ ...widget, sort: 'date', descending: true }, { due: 'lookahead' })?.map((r) => r.id),
  ['next', 'today'],
);
assert.deepEqual(
  query({ ...widget, status: 'OPEN', sort: 'date' }, { assignee: 'me' })?.map((r) => r.id),
  ['late', 'today'],
);
assert.equal(query({ ...widget, search: 'inspection' }, { search: 'PERMIT' })?.length, 6);
assert.deepEqual(query({ ...widget, search: 'inspection' }, { search: 'mismatch' }), []);
assert.deepEqual(
  query({ ...widget, groupBy: 'status', sort: 'date' }, {})?.map((r) => r.group),
  ['Done', 'Open', 'Open', 'Open', 'Open', 'Open'],
);
assert.equal(compositionData({ ...input, viewer: undefined }).query(widget, {})?.length, 5);
assert.deepEqual(compositionData({ ...input, viewer: undefined }).query(widget, { assignee: 'me' }), []);
const limited = compositionData({ ...input, routes: new Set(['/tasks']) });
assert.equal(limited.query(contacts, {}), undefined);
assert.deepEqual(limited.jobs, []);
assert.deepEqual(limited.query(widget, jobFilter), []);
assert.ok(!JSON.stringify(limited.query(widget, {})).includes(first.name));
assert.deepEqual(compositionData({ ...input, tasks: [] }).query(widget, {}), []);
assert.equal(JSON.stringify([db, tasks]), before);
console.log('PASS composition relationships, filtering, grouping, order, privacy and module availability');

const copy = composedViewSchema.parse(
  composeList({ source: 'tasks', title: 'Late', assignedTo: 'me', jobId: first.id, status: 'Open', due: 'overdue' }),
);
assert.equal(copy.composition.filters?.assignee, 'me');
assert.equal(copy.composition.filters?.jobId, first.id);
assert.equal(copy.composition.rows[0][0].due, 'overdue');
assert.equal(composeList({ source: 'procurement', title: 'Purchases' }), undefined);

const parseRows = (rows: unknown) => composedViewSchema.parse({ title: 'Wizzy Woo', composition: { rows } });
assert.deepEqual(parseRows([]).composition.rows, []);
const note = { kind: 'text', text: 'Hello world' };
const chart = { ...widget, kind: 'bar', groupBy: 'status' } as const;
assert.deepEqual(parseRows([[note], [chart]]).composition.rows, [[note], [chart]]);
for (const bad of [
  { ...note, source: 'tasks' },
  { ...note, text: ' ' },
  { ...note, text: 'a'.repeat(2001) },
  { ...chart, groupBy: undefined },
  { ...chart, sort: 'date' },
  { ...chart, groupBy: 'job', source: 'jobs' },
])
  assert.throws(() => parseRows([[bad]]));
assert.deepEqual(barCounts(query(chart, {})!), [
  ['Open', 5],
  ['Done', 1],
]);
assert.deepEqual(barCounts(query({ ...chart, groupBy: 'job' }, { assignee: 'me', due: 'overdue' })!), [
  [first.name, 1],
]);
assert.deepEqual(barCounts(query(chart, { search: 'missing text' })!), []);
console.log('PASS blank views, text, grouped bar counts, filters and private task exclusion');
