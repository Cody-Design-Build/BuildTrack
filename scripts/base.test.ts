import { evaluate, initial, restore } from '../src/plugins/base/view';
import assert from 'node:assert/strict';
import policy from '../supabase/tests/agent-policy.json';
import { ALL_LISTS, seed } from '../src/seed';
import { setSignedInAccount } from '../src/session';
import { catalog, matches, targets } from '../src/plugins/base/rows';
import { PLUGIN_BASES } from '../src/plugins/bases';

assert.deepEqual([...ALL_LISTS].sort(), [...policy.editDetails, ...policy.specialized, ...policy.protected].sort(),
  'Classify new built-in collections for Agent access and register business permissions');
const db = seed();
const before = JSON.stringify(db);
const tasks = {
  ...PLUGIN_BASES.find((p) => p.id === 'buildtrack.tasks')!,
  explorerRows: () => ({
    tasks: [
      { id: 'a', name: 'Shared', jobId: db.jobs[0].id, secret: 'omit', type: { token: 'omit' } },
      { id: 'b', privateFor: db.team[0].id },
      { id: 'c', privateFor: 'other' },
    ],
  }),
};
const plugins = [...PLUGIN_BASES.filter((p) => p.id !== tasks.id), tasks];
const tables = catalog(db, plugins);
const visible = tables.get('tasks')!;
assert.ok(matches(tables, visible, visible.rows[0], db.jobs[0].name));
assert.ok(!matches(tables, visible, visible.rows[0], 'omit'));
assert.deepEqual(
  tables.get('jobs')?.rows.map((r) => r.id),
  db.jobs.map((j) => j.id),
);
assert.deepEqual(
  tables.get('tasks')?.rows.map((t) => t.id),
  ['a', 'b'],
);
assert.ok(!JSON.stringify(tables.get('tasks')?.rows).includes('omit'));
assert.ok(!tables.has('preferences') && !tables.has('backupCheckpoints'));
assert.deepEqual(targets('bids', 'packageId'), ['bidPackages']);
assert.deepEqual(targets('packageParts', 'packageId'), ['packages']);
assert.equal(JSON.stringify(db), before);
setSignedInAccount({ email: 'unmapped@example.test', name: 'Unmapped' });
assert.deepEqual(
  catalog(db, plugins)
    .get('tasks')
    ?.rows.map((t) => t.id),
  ['a'],
);
assert.ok(!catalog(db, []).has('tasks'));
assert.deepEqual(catalog({ ...db, jobs: [] }, plugins).get('jobs')?.rows, []);
console.log('Base visibility, projections, empty and disabled tables passed');

const dated = {
  ...visible,
  rows: ['2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04', '', '2027-01-01'].map((due, i) => ({
    id: String(i),
    due,
    done: i === 5,
    jobId: db.jobs[0].id,
  })),
};
const draft = initial(dated);
draft.filters = [
  { field: 'done', op: 'is', value: 'Open' },
  { field: 'due', op: 'this week', value: '' },
];
draft.group = 'jobId';
draft.sorts = [{ field: 'due', descending: true }];
const week = evaluate(tables, dated, draft, '', '2027-01-01');
assert.deepEqual(
  week.rows.map((r) => r.id),
  ['2', '1'],
);
assert.equal(week.groups[0].name, db.jobs[0].name);
assert.equal(week.groups[0].rows.length, 2);
assert.deepEqual(
  evaluate(tables, dated, draft, '', '2027-01-04').rows.map((r) => r.id),
  ['3'],
);
assert.deepEqual(restore(dated, JSON.stringify(draft)), draft);
assert.deepEqual(restore(dated, JSON.stringify({ ...draft, columns: ['secret'] })), initial(dated));
const numeric = {
  ...visible,
  rows: [
    { id: 'b', amount: 2.5 },
    { id: 'a', amount: 2.5 },
    { id: 'c', amount: -10 },
    { id: 'd', amount: null },
  ],
};
assert.deepEqual(
  evaluate(
    tables,
    numeric,
    { ...initial(numeric), sorts: [{ field: 'amount', descending: false }] },
    '',
    '2027-01-01',
  ).rows.map((r) => r.id),
  ['c', 'a', 'b', 'd'],
);
console.log('Base view drafts, weekly filters, linked grouping, numeric sorting and blank placement passed');

import { readyDb, retainedCollections } from '../src/seed';
import { relate, related } from '../src/relations';
const off = { ...db, plugins: { off: ['buildtrack.procurement'], roles: {} }, oldStyles: [{ id: 'shirt' }] };
assert.ok(retainedCollections(off).some(r => r.key === 'oldStyles' && r.count === 1));
assert.deepEqual(readyDb(off).orders, db.orders);
assert.deepEqual(readyDb({...off,orders:undefined,selections:undefined}).orders, []);
const a = {collection:'jobs',id:db.jobs[0].id};
const b = {collection:'tasks',id:'a'};
const linked = relate(db,tables,a,b);
assert.equal(relate(linked,tables,b,a),linked);
assert.deepEqual(related(linked,tables,b),[a]);
assert.throws(()=>relate(db,tables,a,{...b,id:'c'}));
assert.deepEqual(related(linked,new Map(),a),[]);
assert.deepEqual(related(relate(linked,tables,b,a,true),tables,a),[]);

import { removeDeletedLinks } from '../src/relations';
assert.deepEqual(removeDeletedLinks(linked,{...linked,jobs:[]}).links,[]);
assert.deepEqual(removeDeletedLinks(linked,{...linked,plugins:off.plugins}).links,linked.links);
const apparel = {
  id:'example.apparel',name:'Apparel',description:'Apparel fixture',
  collections:['styles','runs','suppliers'],
  explorerFields: ['styles','runs','suppliers'].map(k=>['Apparel',k,'name'] as [string,string,string]),
  explorerRows:()=>({styles:[{id:'tee',name:'T-shirt'}],runs:[{id:'batch',name:'Blue run'}],suppliers:[{id:'mill',name:'Mill'}]}),
};
const apparelTables = catalog(db,[apparel]);
assert.ok(!apparelTables.has('jobs'));
const run = {collection:'runs',id:'batch'};
const style = {collection:'styles',id:'tee'};
const garment = relate(db,apparelTables,run,style);
assert.deepEqual(related(garment,catalog(garment,[]),style),[]);
assert.deepEqual(related(garment,catalog(garment,[apparel]),style),[run]);

import { storageChanges, domainRow, domainKey } from '../src/link-storage';
for(const collection of ['jobLinks','projectLinks','memberships']){
  for(const data of Reflect.get(db,collection)){
    const row={collection,id:data.id,data,sort:42};
    const saved=storageChanges({upserts:[row],deletes:[row]},{...db});
    assert.equal(saved.upserts[0].collection,'links');
    assert.deepEqual(domainRow(saved.upserts[0]),row);
    assert.deepEqual(domainKey(saved.deletes[0]),{collection,id:data.id});
  }
}

const unified = catalog(linked, PLUGIN_BASES);
const links = unified.get('links')!;
for (const key of ['jobLinks', 'projectLinks', 'memberships']) assert.ok(!unified.has(key));
const full = catalog(db, PLUGIN_BASES).get('links')!;
assert.equal(full.rows.length, db.jobLinks.length + db.memberships.length + Reflect.get(db, 'projectLinks').length);
assert.equal(full.index.get('jobLinks:' + db.jobLinks[0].id)?.relationship, db.jobLinks[0].role);
assert.equal(full.index.get('memberships:' + db.memberships[0].id)?.relationship, 'Member of');
assert.ok(!links.index.has(linked.links[0].id));
const informal = catalog(linked, plugins).get('links')!;
assert.equal(informal.index.get(linked.links[0].id)?.relationship, 'Related to');
assert.ok(!catalog(linked, []).get('links')!.rows.length);
const membershipView = {
  ...initial(full),
  filters: [
    { field: 'relationship', op: 'is', value: 'Member of' },
    { field: 'fromCollection', op: 'is', value: 'people' },
    { field: 'toCollection', op: 'is', value: 'accounts' },
  ],
};
assert.equal(evaluate(unified, full, membershipView, '', '2026-12-28').rows.length, db.memberships.length);
const privateLink = { ...linked.links[0], to: { collection: 'tasks', id: 'c' }, from: a };
assert.ok(!catalog({ ...db, links: [privateLink] }, plugins).get('links')!.index.has(privateLink.id));

assert.ok(full.fields.includes('id'));
assert.ok(!initial(full).columns.includes('id'));
assert.deepEqual(restore(full, JSON.stringify({ ...initial(full), columns: ['id'] })).columns, ['id']);
assert.deepEqual(initial({ ...full, fields: ['id'] }).columns, ['id']);
