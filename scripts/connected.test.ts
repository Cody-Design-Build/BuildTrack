import assert from 'node:assert/strict';
import {
  connectedGroups,
  checkedConnectedWidget,
  rangeSchema,
  type ConnectedRow,
  type ConnectedWidget,
} from '../src/connected';
import { composedViewSchema } from '../src/composition';
const tasks: ConnectedRow[] = [
  {
    id: 'a',
    name: 'A',
    status: 'Open',
    jobIds: ['j'],
    date: '2026-12-31',
    overdue: true,
    assignees: ['Alex', 'Sam'],
  },
  { id: 'b', name: 'B', status: 'Done', jobIds: [], date: '2027-01-03' },
  { id: 'c', name: 'C', status: 'Done', jobIds: ['j'], date: '2027-01-04' },
];
const week: ConnectedWidget = { title: 'Tasks', kind: 'bar', source: 'tasks', measure: 'count', groupBy: 'week' };
assert.ok(composedViewSchema.safeParse({ title: 'Weekly', composition: { rows: [], connected: [week] } }).success);
for (const invalid of [{ source: 'custom' }, { measure: 'sum' }, { kind: 'metric' }, { sql: 'select' }])
  assert.ok(!checkedConnectedWidget.safeParse({ ...week, ...invalid }).success);
assert.ok(!rangeSchema.safeParse({ from: '2027-01-04', to: '2027-01-03' }).success);
assert.deepEqual(
  connectedGroups(week, tasks, {}, []).map((g) => [g.key, g.value]),
  [
    ['2026-12-28', 2],
    ['2027-01-04', 1],
  ],
);
assert.deepEqual(
  connectedGroups({ ...week, groupBy: 'month' }, tasks, {}, []).map((g) => g.value),
  [1, 2],
);
assert.deepEqual(
  connectedGroups({ ...week, groupBy: 'assignee' }, tasks, { jobId: 'j', to: '2026-12-31' }, []).map((g) => g.key),
  ['Alex', 'Sam'],
);
function metric(source: ConnectedWidget['source'], measure: ConnectedWidget['measure'], rows = tasks) {
  return connectedGroups({ title: 'Test', kind: 'metric', source, measure }, rows, {}, [])[0];
}
assert.equal(metric('tasks', 'overdue').value, 1);
assert.equal(metric('tasks', 'unassigned').value, 2);
assert.equal(metric('tasks', 'completion').value, (100 * 2) / 3);
assert.equal(metric('tasks', 'completion', []).value, null);
const register = tasks.map((row, i) => ({
  ...row,
  currency: 'USD',
  amount: [0.1, 0.2, 100][i],
  status: i === 2 ? 'Pending' : 'Posted',
}));
assert.equal(metric('banking', 'sum', register).value, 0.3);
assert.equal(metric('banking', 'average', register).rows.length, 2);
assert.equal(metric('banking', 'unassigned', register).value, 1);
assert.equal(metric('jobs', 'remaining', [{ ...register[0], budget: 100, actual: 112 }]).value, -12);
register[1].currency = 'CAD';
assert.equal(metric('banking', 'sum', register).value, null);
console.log('PASS connected calculations, filters, dates, currency and definitions');
const namesakes = connectedGroups(
  { ...week, groupBy: 'assignee' },
  [{ ...tasks[0], assignees: ['Sam', 'Sam'], assigneeIds: ['a', 'b'] }],
  {},
  [],
);
assert.deepEqual(
  namesakes.map((g) => [g.label, g.value]),
  [
    ['Sam', 1],
    ['Sam', 1],
  ],
);

const actionable = { ...week, actions: ['complete', 'assign', 'edit', 'agent', 'create'] };
assert.deepEqual(checkedConnectedWidget.parse(actionable), actionable);
for (const patch of [
  { actions: ['delete'] },
  { actions: ['edit', 'edit'] },
  { actions: [] },
  { source: 'jobs', groupBy: 'job' },
  { source: 'banking', groupBy: 'month' },
  { actions: [{ kind: 'agent', prompt: 'untrusted' }] },
  { taskId: 'a' },
])
  assert.equal(checkedConnectedWidget.safeParse({ ...actionable, ...patch }).success, false);

const equipment = {
  title: 'Equipment',
  source: 'custom',
  collection: '76f2e564-8b4d-40e8-866b-bbf9a4f90994',
  kind: 'table',
  measure: 'count',
  actions: ['create', 'edit'],
};
assert.deepEqual(checkedConnectedWidget.parse(equipment), equipment);
assert.ok(checkedConnectedWidget.safeParse({ ...equipment, kind: 'bar', groupBy: 'job' }).success);
for (const patch of [
  { actions: ['complete'] },
  { actions: ['agent'] },
  { actions: ['assign'] },
  { kind: 'bar', groupBy: 'vendor' },
  { values: ['private'] },
])
  assert.equal(checkedConnectedWidget.safeParse({ ...equipment, ...patch }).success, false);
