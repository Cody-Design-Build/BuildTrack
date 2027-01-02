import assert from 'node:assert/strict';
import { parseAgentSuggestion } from '../src/components/AgentViewSuggestion';

const view = { source: 'tasks', title: 'Overdue tasks', due: 'overdue' };
const suggestion = (value: unknown) => 'Review these.\n\n```agent-view\n' + JSON.stringify(value) + '\n```';
assert.deepEqual(parseAgentSuggestion(suggestion(view)), { text: 'Review these.', view });
for (const invalid of [
  { ...view, source: 'payroll' },
  { ...view, rows: ['private'] },
  { ...view, command: 'update' },
  { ...view, source: 'jobs' },
  { ...view, title: ' '.repeat(5000) + 'T' },
])
  assert.equal(parseAgentSuggestion(suggestion(invalid)), undefined);
assert.equal(parseAgentSuggestion(suggestion(view).slice(0, -1)), undefined);
assert.equal(parseAgentSuggestion(suggestion(view) + '\nSome additional instructions'), undefined);
assert.equal(parseAgentSuggestion('```agent-view\n{bad json}\n```'), undefined);

import { seed } from '../src/seed';
import { quickView, agentViewRows } from '../src/agent-view';
import { PLUGIN_BASES } from '../src/plugins/bases';

const db = seed();
const before = JSON.stringify(db);
const selections = PLUGIN_BASES.find((p) => p.id === 'buildtrack.procurement')?.explorerRows?.(db).selections;
const routes = new Set(['/tasks', '/jobs', '/contacts', '/procurement']);
const task = {
  id: 't',
  name: 'Inspect',
  due: '2026-12-29',
  jobId: db.jobs[0].id,
  done: false,
  assignees: [],
  href: '/tasks',
};
const input = {
  db,
  routes,
  selections,
  viewer: 'me',
  today: '2026-12-30',
  tasks: [
    task,
    { ...task, id: 'secret', privateFor: 'other' },
    { ...task, id: 'done', done: true },
    { ...task, id: 'today', due: '2026-12-30' },
    { ...task, id: 'outside', due: '2027-01-13' },
  ],
};
assert.deepEqual(
  agentViewRows({ ...input, view: { source: 'tasks', title: 'Late', due: 'overdue' } })?.map((r) => r.id),
  ['t'],
);
assert.deepEqual(
  agentViewRows({ ...input, view: { source: 'tasks', title: 'Next', due: 'lookahead' } })?.map((r) => r.id),
  ['today'],
);
assert.equal(agentViewRows({ ...input, view: { source: 'tasks', title: 'Hidden' }, routes: new Set() }), undefined);
assert.equal(agentViewRows({ ...input, view: { source: 'procurement', title: 'Items' } })?.length, selections?.length);
assert.equal(
  agentViewRows({ ...input, view: { source: 'contacts', title: 'Contacts' } })?.length,
  db.accounts.length + db.people.length,
);
assert.equal(agentViewRows({ ...input, view: { source: 'jobs', title: 'Jobs' } })?.length, db.jobs.length);
assert.equal(JSON.stringify(db), before);

const scoped = { source: 'tasks', title: 'Sample', jobId: 'j', status: 'Done', search: 'permit' } as const;
assert.deepEqual(quickView(scoped, 'Show overdue tasks'), {source:'tasks', title:'Overdue tasks', jobId:'j', search:'permit', due:'overdue'});
assert.equal(quickView(scoped, 'Show overdue tasks and email them'), undefined);
assert.equal(quickView({source:'contacts', title:'People'}, 'Show overdue tasks'), undefined);
assert.equal(quickView(scoped, 'Mark tasks done'), undefined);
assert.equal(quickView(scoped, 'group by job')?.groupBy, 'job');
assert.equal(quickView(scoped, 'clear search')?.search, undefined);

const member = db.team[0];
const assigned = { ...task, type: 'Inspection', assignees: ['other', member.id] };
const personal = {
  ...input, viewer: member.id,
  tasks: [assigned, { ...task, id: "unassigned" }, { ...assigned, id: 'hidden', privateFor: 'other' }, { ...assigned, id: 'closed', done: true }],
  view: {source:'tasks', title:'Assigned to me', assignedTo:'me', status:'Open'} as const,
};
const mine = agentViewRows(personal);
assert.deepEqual(mine?.map(r => r.id), ['t']);
for (const field of [db.jobs[0].name, 'Inspection', member.name]) assert.ok(mine?.[0].detail.includes(field));
assert.deepEqual(agentViewRows({...personal, viewer:undefined}), []);
assert.equal(agentViewRows({...personal, view:{...personal.view, search:member.name}})?.length, 1);
assert.equal(parseAgentSuggestion(suggestion(personal.view))?.view.title, 'Assigned to me');

const composed = {title:'Snapshot', composition:{rows:[[{source:'contacts', title:'People', kind:'list'}]]}};
assert.deepEqual(parseAgentSuggestion(suggestion(composed))?.view, composed);
assert.equal(parseAgentSuggestion(suggestion({...composed, records:['untrusted']})), undefined);

const custom = {source:'custom', title:'Inventory', collection:crypto.randomUUID()} as const;
assert.deepEqual(parseAgentSuggestion(suggestion(custom))?.view, custom);
assert.equal(quickView(custom, 'group by status'), undefined);
assert.equal(quickView(custom, '/filter private'), undefined);
assert.equal(agentViewRows({...input,view:custom}), undefined);
for (const extra of [{collection:'jobs'}, {rows:['hidden']}, {search:'confidential'}, {groupBy:'status'}])
  assert.equal(parseAgentSuggestion(suggestion({...custom,...extra})), undefined);
