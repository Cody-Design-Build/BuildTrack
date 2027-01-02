import { viewCatalog } from '../src/viewCatalog';
import { Wrench } from 'lucide-react';
import assert from 'node:assert/strict';
import { sidebarProposal } from '../src/sidebarProposal';
import { parseSurface, readLibrary, revise, viewLinks, type Surface } from '../src/surface';

const id = crypto.randomUUID();
const page = { id: 'first', title: 'First', blocks: [] };
const value: Surface = { name: 'Personal', pages: [page] };
const parse = (input: unknown) => parseSurface(JSON.stringify(input));
assert.deepEqual(parse(value), value);
const reference = {title:'Inventory',source:'custom',collection:crypto.randomUUID()};
const customPage = {...page,view:reference};
assert.deepEqual(parse({...value,pages:[customPage]}).pages[0].view,reference);
for (const extra of [{rows:['hidden']},{collection:'unknown'},{search:'private'}])
  assert.throws(() => parse({...value,pages:[{...customPage,view:{...reference,...extra}}]}));

const mixed = parse({ name: 'Surface 2', pages: [
  page, { ...page, id: 'work', title: 'My jobs', to: '/jobs' }, { ...page, id: 'library', to: '/files' },
] });
assert.equal(mixed.pages[1].to, '/jobs');
assert.deepEqual(viewLinks(mixed, []).map(link => link.page.id), ['first']);
assert.deepEqual(viewLinks(mixed, [
  { to: '/jobs', label: 'Jobs', group: 'operations', order: 10, icon: Wrench },
]).map(link => link.page.id), ['first', 'work']);
for (const to of ['https://example.org', '/surface/new', '/settings', 'javascript:void(0)', '/jobs?tab=1'])
  assert.throws(() => parse({ ...value, pages: [{ ...page, to }] }));
assert.throws(() => parse({ ...value, pages: [{ ...page, to: '/jobs', blocks: [{ kind: 'text', text: 'Hidden' }] }] }));
for (const pages of [[], [page, page], [{ ...page, id: '../jobs' }],
  [{ ...page, blocks: [{ kind: 'link', title: 'Bad', to: 'javascript:alert(1)' }] }],
  [{ ...page, blocks: [{ kind: 'card', title: 'Bad', source: 'payroll' }] }],
  [{ ...page, blocks: [{ kind: 'text', text: 'Hello', html: true }] }],
]) assert.throws(() => parse({ name: 'Invalid', pages }));
assert.throws(() => readLibrary('broken'));
let items = revise([], id, value);
const second = crypto.randomUUID();
items = revise(items, second, value);
for (let n = 1; n <= 12; n++) items = revise(items, id, { ...value, name: String(n) });
assert.equal(items[0].versions.length, 10);
assert.equal(items[1].versions.length, 1);
const restored = revise(readLibrary(JSON.stringify(items)), id, items[0].versions[1]);
assert.equal(restored[0].versions[0].name, '11');
assert.equal(restored[0].versions[1].name, '12');

const legacy = [{ id, versions: [value] }];
const target = { id, revision: id };
const update = sidebarProposal(legacy, 'sidebar_update', { ...target, definition: { ...value, name: 'New' } });
assert.equal(update.saveId, id);
assert.ok(update.preview);
const changed = revise(legacy, id, update.preview);
assert.throws(() => sidebarProposal(changed, 'sidebar_update', { ...target, definition: value }));
assert.throws(() => sidebarProposal(legacy, 'sidebar_undo', target));
assert.throws(() => sidebarProposal(legacy, 'sidebar_create', { definition: {} }));
const latest = { id, revision: changed[0].revision };
assert.deepEqual(sidebarProposal(changed, 'sidebar_undo', latest).preview, value);
const copy = sidebarProposal(changed, 'sidebar_duplicate', { ...latest, name: 'Copy' });
assert.notEqual(copy.saveId, id);
assert.equal(copy.preview?.name, 'Copy');
assert.deepEqual(sidebarProposal(changed, 'sidebar_read', { id }).reply, { ...latest, definition: update.preview });
assert.deepEqual(sidebarProposal(changed, 'sidebar_list', {}).reply, { sidebars: [{ ...latest, name: 'New', canUndo: true }] });

const dataPage = { ...page, view: { title: 'Late', source: 'tasks', due: 'overdue' } };
const conversation = { name: 'Planning', layout: 'conversation', pages: [dataPage] };
assert.deepEqual(parse(conversation), conversation);
assert.deepEqual(sidebarProposal([], 'sidebar_create', { definition: conversation }).preview, conversation);
assert.throws(() => parse({ ...conversation, layout: 'unknown' }));
assert.throws(() => parse({ ...conversation, pages: [{ ...dataPage, to: '/jobs' }] }));
assert.throws(() => parse({ ...conversation, pages: [{ ...dataPage, blocks: [{ kind:'text', text:'hidden' }] }] }));
assert.throws(() => parse({ ...conversation, pages: [{ ...dataPage, view: { ...dataPage.view, rows: [] } }] }));

const metric = { title: 'Open work', kind: 'metric', source: 'tasks', status: 'Open' };
const compose = (rows: unknown) => parse({ ...value, pages: [{...page, composition: { rows }}] });
assert.deepEqual(compose([[metric]]).pages[0].composition, { rows: [[metric]] });
for (const rows of [[[]], [Array(4).fill(metric)], Array(9).fill([metric]),
  [[{...metric, records: []}]], [[{...metric, source: 'payroll'}]], [[{...metric, groupBy:'status'}]],
  [[{...metric, source:'jobs', due:'today'}]]]) assert.throws(() => compose(rows));
assert.throws(() => parse({...value, pages:[{...dataPage, composition:{rows:[[metric]]}}]}));

const preset = sidebarProposal([], 'sidebar_create', { preset: 'project-manager', name: 'My PM' }).preview!;
assert.equal(preset.name, 'My PM');
assert.deepEqual(preset.pages.map(page => page.title), ['Morning Briefing','Jobs','Outstanding Tasks','Contacts']);
assert.equal(preset.pages[0].composition?.filters?.assignee, 'me');
assert.equal(preset.pages[0].composition?.rows[0][0].due, 'overdue');
assert.equal(preset.pages[2].view?.groupBy, 'job');
assert.equal(preset.pages[3].composition?.rows[0][0].sort, 'name');
assert.throws(() => sidebarProposal([], 'sidebar_create', { preset:'project-manager', name:'PM', definition: value }));
assert.throws(() => sidebarProposal([], 'sidebar_create', { preset:'unknown', name:'PM' }));

const owned = revise([],id,preset);
const pageId = preset.pages[2].id;
const pageRead = sidebarProposal(owned,'sidebar_read',{id,pageId});
const revision = owned[0].revision;
assert.deepEqual(pageRead.reply,{id,revision,page:preset.pages[2]});
const patch = {id,revision,pageId,page:{...preset.pages[2],title:'Private tasks'}};
const proposed = sidebarProposal(owned,'sidebar_update',patch).preview!;
assert.equal(proposed.pages[2].title,'Private tasks');
assert.deepEqual(proposed.pages.filter(p=>p.id!==pageId),preset.pages.filter(p=>p.id!==pageId));
assert.throws(()=>sidebarProposal(owned,'sidebar_update',{...patch,definition:preset}));
assert.throws(()=>sidebarProposal(owned,'sidebar_update',{...patch,page:preset.pages[0]}));
assert.throws(()=>sidebarProposal(owned,'sidebar_read',{id,pageId:'absent'}));
const modified=revise(owned,id,proposed);
assert.deepEqual(modified[0].originals,preset.pages);
assert.throws(()=>sidebarProposal(modified,'sidebar_update',patch));

const accounting = { name: 'Accounting', pages: [{ id: 'banking', title: 'Banking', blocks: [], to: '/banking' }] };
const proposal = sidebarProposal([], 'sidebar_create', { definition: accounting });
assert.deepEqual(proposal.preview, accounting);
const savedAccounting = revise([], id, proposal.preview!)[0].versions[0];
assert.deepEqual(viewLinks(savedAccounting, []), []);
assert.equal(viewLinks(savedAccounting, [
  { to: '/banking', label: 'Banking', group: 'operations', order: 10, icon: Wrench },
])[0].page.to, '/banking');
console.log('PASS Surface definitions, storage, rollback and Accounting proposal');

const limited = viewCatalog([{to:'/tasks',label:'Tasks'}, {to:'/settings',label:'Settings'}], true, false, true);
assert.deepEqual(limited.screens, [{to:'/tasks',label:'Tasks'}]);
assert.deepEqual(limited.sources.tasks.links, []);
assert.deepEqual(limited.operations, []);
assert.equal(limited.sources.tasks.widgets, true);
assert.ok(limited.widgets.includes('bar'));
