// Tasks & Projects plugin domain rules, schedule contract (projectRefs), legacy readyDb loading,
// and MCP tools end-to-end.
// Run with `node scripts/agent-test.mjs scripts/tasks.test.ts`.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Db } from '../src/data';
import { isVisibleToMe } from '../src/model';
import { diffRecords, type AnyDb } from '../src/records';
import { isHistoryEntryVisible } from '../src/core/history/source';
import { ALL_LISTS, readyDb, RETIRED_LISTS, seed } from '../src/seed';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { registerPlugins, setChoices } from '../src/plugins/registry';
import { scheduledProjectItems, scheduledTaskItems } from '../src/plugins/schedule/items';
import { mcpHandlerFor } from '../src/agent/http';
import type { AgentContext } from '../src/agent/sdk';
import tasksBase from '../src/plugins/tasks/base';
import {
  buildProject,
  deleteProject,
  linkProjectParty,
  projectEndDate,
  projectLinksFor,
  projectProgress,
  putProject,
  removeTasksParty,
  unlinkProjectParty,
  whyNotProject,
  whyNotProjectLink,
} from '../src/plugins/tasks/projects';
import { editTaskCell, buildTask, canChangeTaskPrivacy, deleteTask, putTask, setTaskDone, visibleTasks, whyNotTask } from '../src/plugins/tasks/tasks';
import type { Project, TasksDb } from '../src/plugins/tasks/types';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as TasksDb;

{
  const db = seedDb();
  const task = buildTask({ name: 'Surface' });
  db.tasks = [task];
  const edit = (field: 'name' | 'jobId' | 'due', value: string) => editTaskCell(db, task.id, field, task[field], value);
  check('Base refuses blank titles', edit('name', '  ').db === db);
  check('Base refuses invalid dates', edit('due', '2027-02-29').db === db);
  check('Base rejects unavailable jobs', edit('jobId', 'missing').db === db);
  check('Base assigns an available job', edit('jobId', db.jobs[0].id).db.tasks[0].jobId === db.jobs[0].id);
  const completed = setTaskDone(db, task.id, true);
  const renamed = editTaskCell(completed, task.id, 'name', task.name, ' New ').db;
  check('Base preserves concurrent Surface completion', renamed.tasks[0].done && renamed.tasks[0].name === 'New');
  const changed = putTask(db, { ...task, name: 'Surface changed' });
  check('Base refuses stale titles', editTaskCell(changed, task.id, 'name', task.name, 'New').db === changed);
  const dated = edit('due', '2028-02-29').db;
  check('Base can clear a due date', editTaskCell(dated, task.id, 'due', '2028-02-29', '').db.tasks[0].due === '');
  task.projectId = db.projects[0].id;
  check('Base leaves project jobs alone', edit('jobId', db.jobs[0].id).db === db);
  delete task.projectId;
  task.privateFor = db.team[0].id;
  check('Base respects private tasks', edit('name', 'New').db === db);
  db.tasks = [];
  check('Base never recreates deleted tasks', edit('name', 'New').db === db);
}

// ── 1. Collections, sample data, and readyDb isolation ───────────────────────────────────────
{
  check('ALL_LISTS includes projects, projectLinks, and tasks',
    ALL_LISTS.includes('projects') && ALL_LISTS.includes('projectLinks') && ALL_LISTS.includes('tasks'));
  check('RETIRED_LISTS no longer retires projects, projectLinks, or tasks',
    !RETIRED_LISTS.includes('projects') && !RETIRED_LISTS.includes('projectLinks') && !RETIRED_LISTS.includes('tasks'));

  const db = seedDb();
  check('seed() populates sample projects, projectLinks, and tasks',
    db.projects.length >= 2 && db.projectLinks.length >= 4 && db.tasks.length >= 5);
  check('every sample project passes whyNotProject',
    db.projects.every((p) => !whyNotProject(db, p)));
  check('every sample task passes whyNotTask',
    db.tasks.every((t) => !whyNotTask(db, t)));

  const own = readyDb({ companyName: 'Custom Builder LLC' }) as TasksDb;
  check('a company without sample jobs gets empty projects, projectLinks, and tasks lists',
    Array.isArray(own.projects) && own.projects.length === 0 &&
    Array.isArray(own.projectLinks) && own.projectLinks.length === 0 &&
    Array.isArray(own.tasks) && own.tasks.length === 0);

  // Legacy data with old targetDate and legacy "Waiting" status loads cleanly without mutation
  const legacySaved = {
    ...seedDb(),
    projects: [
      {
        id: 'p-legacy',
        name: 'Legacy Permit Closeout',
        jobId: 'j6',
        status: 'Waiting',
        ownerId: 'u1',
        targetDate: '2026-12-20',
        created: '2026-11-01T09:00:00',
        updated: '2026-11-10T09:00:00',
      },
    ],
    tasks: [
      {
        id: 't-legacy',
        name: 'Call inspector',
        partyId: 'c2',
        jobId: 'j6',
        projectId: 'p-legacy',
        due: '2026-12-05',
        type: 'Inspection',
        assignees: ['u1'],
        done: false,
      },
    ],
  };
  const loadedLegacy = readyDb(structuredClone(legacySaved)) as TasksDb;
  check('readyDb loads legacy projects and tasks cleanly',
    loadedLegacy.projects.length === 1 &&
    loadedLegacy.projects[0].id === 'p-legacy' &&
    projectEndDate(loadedLegacy.projects[0]) === '2026-12-20' &&
    loadedLegacy.tasks.length === 1 &&
    loadedLegacy.tasks[0].id === 't-legacy');

  const refs = tasksBase.projectRefs?.(loadedLegacy) ?? [];
  check('projectRefs exposes legacy targetDate as endDate and includes href & progress',
    refs.length === 1 &&
    refs[0].endDate === '2026-12-20' &&
    refs[0].href === '/projects/p-legacy' &&
    refs[0].progress === 0);
}

// ── 2. Project validation, building, schedule dates, progress, cascade & delete ──────────────
{
  const db = seedDb();
  const jobA = db.jobs[0].id;
  const jobB = db.jobs[1].id;

  check('whyNotProject refuses blank name',
    whyNotProject(db, { name: '   ', jobId: '', status: 'Active', ownerId: '' }).includes('name'));
  check('whyNotProject refuses invalid status (including legacy Waiting on write)',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Waiting' as Project['status'], ownerId: '' }).includes('status'));
  check('whyNotProject refuses unknown jobId',
    whyNotProject(db, { name: 'Roofing', jobId: 'no-job', status: 'Active', ownerId: '' }).includes('no job'));
  check('whyNotProject refuses unknown ownerId',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: 'no-user' }).includes('no team member'));
  check('whyNotProject refuses malformed startDate',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: '', startDate: '12/01/2026' }).includes('Start date'));
  check('whyNotProject refuses malformed endDate with Finish date message',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: '', endDate: '2026-12' }) === 'Finish date must be yyyy-mm-dd.');
  check('whyNotProject refuses endDate < startDate with Finish date message',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: '', startDate: '2026-12-10', endDate: '2026-12-05' }) === 'Finish date cannot be before start date.');
  check('whyNotProject allows equal startDate and endDate',
    whyNotProject(db, { name: 'Roofing', jobId: jobA, status: 'Active', ownerId: 'u1', startDate: '2026-12-10', endDate: '2026-12-10' }) === '');

  const legacyProj: Project = {
    id: 'p-old',
    name: 'Old',
    jobId: jobA,
    status: 'Active',
    ownerId: 'u1',
    targetDate: '2026-12-30',
    created: '2026-11-01T00:00:00',
    updated: '2026-11-01T00:00:00',
  };
  const migrated = buildProject({ name: 'Migrated', startDate: '2026-12-01' }, legacyProj);
  check('buildProject carries legacy targetDate into endDate and drops targetDate',
    migrated.endDate === '2026-12-30' && !('targetDate' in migrated) && migrated.startDate === '2026-12-01');
  const clearedEnd = buildProject({ name: 'Cleared', endDate: '' }, legacyProj);
  check('buildProject clears both endDate and legacy targetDate when endDate is set empty',
    !clearedEnd.endDate && !('targetDate' in clearedEnd));

  // putProject cascades jobId to child tasks
  const proj = buildProject({ name: 'Exterior Trim', jobId: jobA, status: 'Active', ownerId: 'u1', startDate: '2026-12-01', endDate: '2026-12-12' });
  let d = putProject(db, proj);
  const t1 = buildTask({ name: 'Order cedar trim', projectId: proj.id, jobId: jobB });
  const t2 = buildTask({ name: 'Install fascia', projectId: proj.id });
  d = putTask(d, t1);
  d = putTask(d, t2);
  check('putTask syncs jobId from linked project even if another jobId was passed',
    d.tasks.find((t) => t.id === t1.id)?.jobId === jobA &&
    d.tasks.find((t) => t.id === t2.id)?.jobId === jobA);

  check('projectProgress is 0 with 0/2 tasks done', projectProgress(d, proj) === 0);
  d = setTaskDone(d, t1.id, true);
  check('projectProgress is 50 with 1/2 tasks done', projectProgress(d, proj) === 50);
  check('projectProgress is 100 when project status is Done',
    projectProgress(d, { ...proj, status: 'Done' }) === 100);

  const moved = buildProject({ name: proj.name, jobId: jobB }, proj);
  d = putProject(d, moved);
  check('putProject cascades changed jobId to all child tasks',
    d.tasks.find((t) => t.id === t1.id)?.jobId === jobB &&
    d.tasks.find((t) => t.id === t2.id)?.jobId === jobB);

  const refs = tasksBase.projectRefs?.(d) ?? [];
  const ref = refs.find((r) => r.id === proj.id);
  check('projectRefs returns startDate, endDate, ownerId, progress, and href for scheduled project',
    ref?.startDate === '2026-12-01' &&
    ref?.endDate === '2026-12-12' &&
    ref?.ownerId === 'u1' &&
    ref?.progress === 50 &&
    ref?.href === `/projects/${proj.id}`);

  // linkProjectParty / unlinkProjectParty
  check('whyNotProjectLink refuses empty role',
    whyNotProjectLink(d, proj.id, 'c2', '  ').includes('role'));
  d = linkProjectParty(d, proj.id, 'c2', 'Customer');
  check('linkProjectParty adds link',
    projectLinksFor(d, proj.id).length === 1);
  check('whyNotProjectLink refuses case-insensitive duplicate link',
    whyNotProjectLink(d, proj.id, 'c2', 'customer').includes('already linked'));
  const linkId = projectLinksFor(d, proj.id)[0].id;
  d = unlinkProjectParty(d, linkId);
  check('unlinkProjectParty removes link', projectLinksFor(d, proj.id).length === 0);

  // deleteProject removes project + links and detaches tasks
  d = linkProjectParty(d, proj.id, 'c2', 'Customer');
  d = deleteProject(d, proj.id);
  check('deleteProject removes project and its projectLinks',
    !d.projects.some((p) => p.id === proj.id) &&
    projectLinksFor(d, proj.id).length === 0);
  check('deleteProject detaches projectId from child tasks without deleting them',
    d.tasks.some((t) => t.id === t1.id && !t.projectId) &&
    d.tasks.some((t) => t.id === t2.id && !t.projectId));

  // deleteTask & setTaskDone idempotency
  check('setTaskDone is idempotent when already in target state',
    setTaskDone(d, t1.id, true) === d);
  d = deleteTask(d, t1.id);
  check('deleteTask removes task and is idempotent on missing id',
    !d.tasks.some((t) => t.id === t1.id) && deleteTask(d, t1.id) === d);
}

// ── 3. removeTasksParty ──────────────────────────────────────────────────────────────────────
{
  let d = seedDb();
  const hasLinksBefore = d.projectLinks.some((l) => l.partyId === 'c2');
  const hasTasksBefore = d.tasks.some((t) => t.partyId === 'c2');
  d = removeTasksParty(d, 'c2');
  check('removeTasksParty strips projectLinks and clears task partyId for deleted party',
    hasLinksBefore && hasTasksBefore &&
    !d.projectLinks.some((l) => l.partyId === 'c2') &&
    !d.tasks.some((t) => t.partyId === 'c2'));
  check('removeTasksParty is a no-op when party is unused',
    removeTasksParty(d, 'c2') === d);
}

// ── 4. MCP tools end-to-end & plugin toggle-off ──────────────────────────────────────────────
{
  const store: { db: Db } = { db: seed() };
  const connect = async () => {
    const fetch = async (url: string | URL, init?: RequestInit) => {
      const ctx: AgentContext = {
        db: store.db,
        plugins: activeOf(PLUGIN_BASES, normalizeChoices(store.db.plugins)),
        company: { id: 'c1', name: store.db.companyName },
        user: { email: 'dana@example.com', name: 'Dana Cole' },
        save: async (next) => void (store.db = next),
        rpc: async () => null as never,
        history: async () => [],
        hasPdf: false,
        pdf: async () => { throw new Error('no pdf'); },
        templates: async () => { throw new Error('no pdf'); },
      };
      return mcpHandlerFor(ctx).fetch(new Request(url, init));
    };
    const client = new Client({ name: 'tasks-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch }));
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]?.text ?? '';
    return { error: r.isError ? text : '', data: r.isError ? null : JSON.parse(text) };
  };

  const c = await connect();
  const created = await call(c, 'create_project', {
    name: 'Deck Framing Phase',
    jobId: 'j6',
    status: 'Active',
    ownerId: 'u1',
    startDate: '2026-12-01',
    endDate: '2026-12-10',
  });
  check('MCP create_project creates project with startDate and endDate',
    !created.error && created.data?.startDate === '2026-12-01' && created.data?.endDate === '2026-12-10');

  const badDates = await call(c, 'create_project', {
    name: 'Backwards',
    startDate: '2026-12-15',
    endDate: '2026-12-01',
  });
  check('MCP create_project refuses endDate < startDate', badDates.error.includes('before start date'));

  const linked = await call(c, 'link_to_project', {
    projectId: created.data.id,
    partyId: 'v1',
    role: 'Supplier',
  });
  check('MCP link_to_project links contact with role', !linked.error && linked.data?.role === 'Supplier');

  const task = await call(c, 'create_task', {
    name: 'Verify ledger flashing',
    projectId: created.data.id,
    due: '2026-12-03',
    assigneeIds: ['u1'],
  });
  check('MCP create_task inherits jobId from project',
    !task.error && task.data?.jobId === 'j6' && task.data?.projectId === created.data.id);

  const completed = await call(c, 'complete_task', { taskId: task.data.id, done: true });
  check('MCP complete_task marks task done', !completed.error && completed.data?.done === true);

  const overview = await call(c, 'project_overview', { projectId: created.data.id });
  check('MCP project_overview returns dates, links, progress, and completedTasks',
    !overview.error &&
    overview.data?.project?.startDate === '2026-12-01' &&
    overview.data?.project?.endDate === '2026-12-10' &&
    overview.data?.project?.progress === 100 &&
    overview.data?.links?.length === 1 &&
    overview.data?.completedTasks?.length === 1);

  const updated = await call(c, 'update_project', {
    projectId: created.data.id,
    jobId: '',
    endDate: '2026-12-14',
  });
  check('MCP update_project cascades jobId="" to tasks and updates endDate',
    !updated.error && updated.data?.endDate === '2026-12-14' && updated.data?.cascadedTasks === 1);

  const unlinked = await call(c, 'unlink_from_project', { linkId: linked.data.id });
  check('MCP unlink_from_project removes link', !unlinked.error && unlinked.data?.removed === linked.data.id);

  // Turning Tasks off hides its tools
  store.db = { ...store.db, plugins: { off: ['buildtrack.tasks'], roles: {} } };
  const offClient = await connect();
  const offTools = (await offClient.listTools()).tools.map((t) => t.name);
  check('Tasks off: project and task tools are hidden',
    !offTools.includes('project_overview') && !offTools.includes('create_task'));
}

// ── 5. Private tasks: domain rules, history visibility, data safety, and MCP User A vs User B ──
{
  const db = seedDb();

  // buildTask & whyNotTask with privateFor
  const priv = buildTask({ name: 'Personal review', privateFor: 'u1', assignees: ['u1', 'u2'] });
  check('buildTask sets privateFor and constrains assignees to owner only',
    priv.privateFor === 'u1' && priv.assignees.length === 1 && priv.assignees[0] === 'u1');
  check('whyNotTask accepts privateFor for existing team member', !whyNotTask(db, priv));
  check('whyNotTask rejects privateFor for unknown team member',
    whyNotTask(db, { name: 'Ghost', partyId: '', jobId: '', privateFor: 'u999' }).includes('no team member'));

  const renamedPriv = buildTask({ name: 'Personal review updated' }, priv);
  check('buildTask preserves privateFor when omitted on edit',
    renamedPriv.privateFor === 'u1' && renamedPriv.assignees.length === 1 && renamedPriv.assignees[0] === 'u1');

  const unprivated = buildTask({ name: 'Now shared', privateFor: '', assignees: ['u1', 'u2'] }, priv);
  check('buildTask clears privateFor when set to empty string and allows multiple assignees',
    !('privateFor' in unprivated) && unprivated.assignees.length === 2);

  // isVisibleToMe & visibleTasks
  const shared = buildTask({ name: 'Team walkthrough', assignees: ['u1', 'u2'] });
  check('isVisibleToMe shows shared task to everyone and private task only to owner',
    isVisibleToMe(shared, 'u1') &&
    isVisibleToMe(shared, 'u2') &&
    isVisibleToMe(shared, undefined) &&
    isVisibleToMe(priv, 'u1') &&
    !isVisibleToMe(priv, 'u2') &&
    !isVisibleToMe(priv, undefined));
  check('visibleTasks filters out other users private tasks',
    visibleTasks([shared, priv], 'u1').length === 2 &&
    visibleTasks([shared, priv], 'u2').length === 1 &&
    visibleTasks([shared, priv], 'u2')[0].id === shared.id);

  // projectProgress ignores private tasks; deleteProject detaches private tasks without deleting
  const proj = buildProject({ name: 'Kitchen Cabinets', jobId: db.jobs[0].id, status: 'Active', ownerId: 'u1' });
  let d = putProject(db, proj);
  const s1 = buildTask({ name: 'Order boxes', projectId: proj.id, done: true });
  const s2 = buildTask({ name: 'Install uppers', projectId: proj.id, done: false });
  const p1 = buildTask({ name: 'Private margin check', projectId: proj.id, privateFor: 'u1', done: false });
  const p2 = buildTask({ name: 'Private vendor note', projectId: proj.id, privateFor: 'u2', done: true });
  d = putTask(putTask(putTask(putTask(d, s1), s2), p1), p2);
  check('projectProgress ignores private tasks so shared schedule % is unchanged',
    projectProgress(d, proj) === 50);
  const afterDelProj = deleteProject(d, proj.id);
  check('deleteProject detaches projectId from private child tasks without deleting them',
    afterDelProj.tasks.some((t) => t.id === p1.id && !t.projectId && t.privateFor === 'u1') &&
    afterDelProj.tasks.some((t) => t.id === p2.id && !t.projectId && t.privateFor === 'u2'));

  // isHistoryEntryVisible
  check('isHistoryEntryVisible hides private task rows from teammates across before/after states',
    isHistoryEntryVisible({ collection: 'tasks', before: null, after: priv }, 'u1') &&
    !isHistoryEntryVisible({ collection: 'tasks', before: null, after: priv }, 'u2') &&
    !isHistoryEntryVisible({ collection: 'tasks', before: priv, after: shared }, 'u2') &&
    !isHistoryEntryVisible({ collection: 'tasks', before: shared, after: priv }, 'u2') &&
    isHistoryEntryVisible({ collection: 'tasks', before: null, after: shared }, 'u2') &&
    isHistoryEntryVisible({ collection: 'jobs', before: null, after: { id: 'j1' } }, 'u2'));

  // Data-safety invariant: User B saving a shared task never deletes User A's private task
  const storedBefore = putTask(db, priv);
  const userBShared = buildTask({ name: 'User B shared task', assignees: ['u2'] });
  const afterUserBSave = putTask(storedBefore, userBShared);
  const diffs = diffRecords(storedBefore as unknown as AnyDb, afterUserBSave as unknown as AnyDb, new Map(), 'test');
  check('User B saving a shared task keeps User A private task intact with zero deletes',
    afterUserBSave.tasks.some((t) => t.id === priv.id && t.privateFor === 'u1') &&
    diffs.deletes.length === 0 &&
    diffs.upserts.some((r) => r.collection === 'tasks' && r.id === userBShared.id));

  // MCP end-to-end: User A vs User B
  const seeded = seed();
  seeded.team = seeded.team.map((m) =>
    m.id === 'u1'
      ? { ...m, email: 'dana@example.com' }
      : m.id === 'u2'
        ? { ...m, email: 'jordan@example.com' }
        : m,
  );
  const store: { db: Db } = { db: seeded };
  const connectAs = async (user: { email: string; name: string }) => {
    const fetch = async (url: string | URL, init?: RequestInit) => {
      const ctx: AgentContext = {
        db: store.db,
        plugins: activeOf(PLUGIN_BASES, normalizeChoices(store.db.plugins)),
        company: { id: 'c1', name: store.db.companyName },
        user,
        save: async (next) => void (store.db = next),
        rpc: async () => null as never,
        history: async () => [],
        hasPdf: false,
        pdf: async () => { throw new Error('no pdf'); },
        templates: async () => { throw new Error('no pdf'); },
      };
      return mcpHandlerFor(ctx).fetch(new Request(url, init));
    };
    const client = new Client({ name: 'tasks-privacy-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch }));
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]?.text ?? '';
    return { error: r.isError ? text : '', data: r.isError ? null : JSON.parse(text) };
  };

  const userA = await connectAs({ email: 'dana@example.com', name: 'Dana Cole' });
  const userB = await connectAs({ email: 'jordan@example.com', name: 'Jordan Ellis' });
  const outsider = await connectAs({ email: 'ghost@example.com', name: 'Ghost User' });

  const projRes = await call(userA, 'create_project', { name: 'Privacy Test Project', jobId: 'j6', status: 'Active', ownerId: 'u1' });
  const sharedTaskRes = await call(userA, 'create_task', { name: 'Shared Framing Check', projectId: projRes.data.id, assigneeIds: ['u1', 'u2'] });
  check('MCP create_task stamps createdBy and returns createdByName',
    !sharedTaskRes.error &&
    sharedTaskRes.data?.createdBy === 'u1' &&
    sharedTaskRes.data?.createdByName === 'Dana Cole');
  const baseCountB = (await call(userB, 'company_overview')).data.records.tasks as number;

  const privRes = await call(userA, 'create_task', {
    name: 'Secret Bonus Review XYZ987',
    description: '  First line\nPrivateDetail874  ',
    projectId: projRes.data.id,
    assigneeIds: ['u2'],
    private: true,
  });
  check('MCP create_task with private=true sets createdBy, privateFor, createdByName, and assigns only to owner',
    !privRes.error &&
    privRes.data?.createdBy === 'u1' &&
    privRes.data?.createdByName === 'Dana Cole' &&
    privRes.data?.privateFor === 'u1' &&
    Array.isArray(privRes.data?.assignees) &&
    privRes.data.assignees.length === 1 &&
    privRes.data.assignees[0] === 'u1');

  const outsiderPriv = await call(outsider, 'create_task', { name: 'No profile private', private: true });
  check('MCP create_task with private=true refuses user with no matching team profile',
    outsiderPriv.error.includes('team member'));

  const privId = privRes.data.id as string;
  const listA = await call(userA, 'list_records', { collection: 'tasks' });
  const getA = await call(userA, 'get_record', { collection: 'tasks', id: privId });
  const searchA = await call(userA, 'search_records', { text: 'XYZ987' });
  const projOverA = await call(userA, 'project_overview', { projectId: projRes.data.id });
  check('MCP User A sees own private task in list_records, get_record, search_records, and project_overview',
    listA.data.records.some((t: { id: string }) => t.id === privId) &&
    !getA.error && getA.data?.id === privId &&
    searchA.data.results.some((h: { id: string }) => h.id === privId) &&
    projOverA.data.openTasks.some((t: { id: string }) => t.id === privId));

  const overviewB = await call(userB, 'company_overview');
  const listB = await call(userB, 'list_records', { collection: 'tasks' });
  const getB = await call(userB, 'get_record', { collection: 'tasks', id: privId });
  const searchB = await call(userB, 'search_records', { text: 'XYZ987' });
  const projOverB = await call(userB, 'project_overview', { projectId: projRes.data.id });
  const updateB = await call(userB, 'update_task', { taskId: privId, name: 'Hacked' });
  const completeB = await call(userB, 'complete_task', { taskId: privId, done: true });
  check('MCP User B cannot see private task in company_overview, list_records, search_records, or project_overview',
    overviewB.data.records.tasks === baseCountB &&
    !listB.data.records.some((t: { id: string }) => t.id === privId) &&
    searchB.data.results.length === 0 &&
    !projOverB.data.openTasks.some((t: { id: string }) => t.id === privId) &&
    projOverB.data.openTasks.some((t: { id: string }) => t.id === sharedTaskRes.data.id));
  check('MCP User B gets standard not-found error on get_record, update_task, and complete_task',
    getB.error.includes(`No tasks record with id "${privId}"`) &&
    updateB.error.includes(`No task with id "${privId}"`) &&
    completeB.error.includes(`No task with id "${privId}"`));

  // User B creates a shared task; User A's private task must remain intact in store.db
  const taskByB = await call(userB, 'create_task', { name: 'Jordan Shared Task', jobId: 'j6', assigneeIds: ['u2'] });
  check('MCP User B write preserves User A private task in underlying db.tasks',
    !taskByB.error &&
    (store.db as TasksDb).tasks.some((t) => t.id === privId && t.privateFor === 'u1'));

  // User A can update, complete, and un-private their own private task
  const updA = await call(userA, 'update_task', { taskId: privId, name: 'Secret Bonus Review Updated XYZ987' });
  const compA = await call(userA, 'complete_task', { taskId: privId, done: true });
  check('MCP User A can update and complete own private task while keeping it private',
    !updA.error && updA.data?.privateFor === 'u1' && !compA.error && compA.data?.done === true);

  check('Multiline task descriptions survive unrelated updates', updA.data?.description === 'First line\nPrivateDetail874');
  const hidden = await call(userB, 'search_records', { text: 'PrivateDetail874' });
  check('Private descriptions stay out of team search and project overview',
    hidden.data.results.length === 0 && !JSON.stringify(projOverB).includes('PrivateDetail874'));
  const revised = await call(userA, 'update_task', { taskId: privId, description: 'Updated details' });
  check('Edit a description without renaming the task', revised.data?.description === 'Updated details' && revised.data?.name === updA.data.name);
  const cleared = await call(userA, 'update_task', { taskId: privId, description: '' });
  check('Clear a description', !cleared.error && !('description' in cleared.data));

  const shareA = await call(userA, 'update_task', { taskId: privId, private: false, assigneeIds: ['u1', 'u2'] });
  const getBAfterShare = await call(userB, 'get_record', { collection: 'tasks', id: privId });
  check('MCP User A toggling private=false makes task visible to User B',
    !shareA.error && !shareA.data?.privateFor && shareA.data?.createdByName === 'Dana Cole' && !getBAfterShare.error && getBAfterShare.data?.id === privId);

  // Creator-only privacy & createdBy immutability (unit + MCP)
  const createdByA = buildTask({ name: 'Creator test', createdBy: 'u1', assignees: ['u1', 'u2'] });
  const editedByBAttempt = buildTask({ name: 'Creator test edited', createdBy: 'u2' }, createdByA);
  check('buildTask keeps createdBy immutable once set',
    createdByA.createdBy === 'u1' && editedByBAttempt.createdBy === 'u1');

  check('canChangeTaskPrivacy enforces creator-only and safe legacy rules',
    !canChangeTaskPrivacy(undefined, undefined) &&
    canChangeTaskPrivacy(undefined, 'u1') &&
    canChangeTaskPrivacy(createdByA, 'u1') &&
    !canChangeTaskPrivacy(createdByA, 'u2') &&
    !canChangeTaskPrivacy({ createdBy: undefined, privateFor: undefined }, 'u1') &&
    canChangeTaskPrivacy({ createdBy: undefined, privateFor: 'u1' }, 'u1') &&
    !canChangeTaskPrivacy({ createdBy: undefined, privateFor: 'u1' }, 'u2'));

  check('whyNotTask rejects unknown createdBy',
    whyNotTask(db, { name: 'Bad creator', partyId: '', jobId: '', createdBy: 'u999' }).includes('no team member'));
  check('whyNotTask rejects privateFor !== createdBy when createdBy is set',
    whyNotTask(db, { name: 'Hijack privacy', partyId: '', jobId: '', createdBy: 'u1', privateFor: 'u2' }).includes("Only the task's creator"));
  check('whyNotTask allows privateFor === createdBy',
    whyNotTask(db, { name: 'Owner private', partyId: '', jobId: '', createdBy: 'u1', privateFor: 'u1' }) === '');

  // MCP User B cannot privatize User A's shared task, but can still update normal fields
  const sharedId = sharedTaskRes.data.id as string;
  const hijackB = await call(userB, 'update_task', { taskId: sharedId, private: true });
  check('MCP update_task as User B refuses private=true on User A shared task',
    hijackB.error.includes("Only the task's creator can change its privacy setting."));

  const normalUpdateB = await call(userB, 'update_task', { taskId: sharedId, due: '2026-12-20', done: true });
  check('MCP update_task as User B still updates normal fields and preserves createdBy/createdByName',
    !normalUpdateB.error &&
    normalUpdateB.data?.due === '2026-12-20' &&
    normalUpdateB.data?.done === true &&
    normalUpdateB.data?.createdBy === 'u1' &&
    normalUpdateB.data?.createdByName === 'Dana Cole');

  const projOverAfter = await call(userA, 'project_overview', { projectId: projRes.data.id });
  const shapedShared = projOverAfter.data.completedTasks.find((t: { id: string }) => t.id === sharedId);
  check('MCP project_overview includes createdByName on shaped tasks',
    shapedShared?.createdBy === 'u1' && shapedShared?.createdByName === 'Dana Cole');
}

// ── 6. taskRefs contract & Schedule project/task item projections ────────────────────────────
{
  registerPlugins(PLUGIN_BASES);
  setChoices(undefined);

  let d = seedDb();
  const finishOnlyProj = buildProject({ name: 'Finish-Only Milestone', jobId: 'j6', status: 'Active', ownerId: 'u2', endDate: '2026-12-22' });
  const startOnlyProj = buildProject({ name: 'Start-Only Kickoff', jobId: '', status: 'Planned', startDate: '2026-12-08' });
  const undatedProj = buildProject({ name: 'Undated Idea', jobId: 'j6', status: 'Planned' });
  d = putProject(putProject(putProject(d, finishOnlyProj), startOnlyProj), undatedProj);

  const privDatedTask = buildTask({ name: 'Private Bonus Deadline', type: 'Reminder', jobId: 'j6', due: '2026-12-11', privateFor: 'u1', done: false });
  const doneTask = buildTask({ name: 'Permit Approved', jobId: 'j6', due: '2026-12-01', assignees: ['u1', 'u2'], done: true });
  const standaloneDatedTask = buildTask({ name: 'Renew Contractor License', jobId: '', due: '2026-12-19', assignees: ['u1'], done: false });
  d = putTask(putTask(putTask(d, privDatedTask), doneTask), standaloneDatedTask);

  // taskRefs contract on tasks/base.ts
  const tRefs = tasksBase.taskRefs?.(d) ?? [];
  const privRef = tRefs.find((r) => r.id === privDatedTask.id);
  const doneRef = tRefs.find((r) => r.id === doneTask.id);
  check('taskRefs exposes due, done, assignees, privateFor, and /tasks?id= href',
    privRef?.type === 'Reminder' && privRef.due === '2026-12-11' &&
    privRef?.privateFor === 'u1' &&
    privRef?.jobId === 'j6' &&
    privRef?.href === `/tasks?id=${encodeURIComponent(privDatedTask.id)}` &&
    doneRef?.done === true &&
    doneRef?.assignees.length === 2);

  // scheduledProjectItems: span, finish-only, start-only, standalone, undated skipped, jobId filter
  const allProjItems = scheduledProjectItems(d);
  const p1Item = allProjItems.find((i) => i.id === 'project:p1');
  const p2Item = allProjItems.find((i) => i.id === 'project:p2');
  const finishOnlyItem = allProjItems.find((i) => i.id === `project:${finishOnlyProj.id}`);
  const startOnlyItem = allProjItems.find((i) => i.id === `project:${startOnlyProj.id}`);
  check('scheduledProjectItems maps ranged job-linked and standalone projects with itemKind=project',
    p1Item?.jobId === 'j6' &&
    p1Item?.start === '2026-11-23' &&
    p1Item?.end === '2026-12-18' &&
    p1Item?.itemKind === 'project' &&
    p1Item?.href === '/projects/p1' &&
    p2Item?.jobId === '' &&
    p2Item?.start === '2026-11-26' &&
    p2Item?.end === '2026-12-15');
  check('scheduledProjectItems supports finish-only and start-only projects and skips undated ones',
    finishOnlyItem?.start === '2026-12-22' &&
    finishOnlyItem?.end === '2026-12-22' &&
    startOnlyItem?.start === '2026-12-08' &&
    startOnlyItem?.end === '2026-12-08' &&
    startOnlyItem?.jobId === '' &&
    !allProjItems.some((i) => i.id === `project:${undatedProj.id}`));
  const j6ProjItems = scheduledProjectItems(d, 'j6');
  check('scheduledProjectItems(db, jobId) filters strictly to that job',
    j6ProjItems.every((i) => i.jobId === 'j6') &&
    j6ProjItems.some((i) => i.id === 'project:p1') &&
    j6ProjItems.some((i) => i.id === `project:${finishOnlyProj.id}`) &&
    !j6ProjItems.some((i) => i.id === 'project:p2'));

  // scheduledTaskItems: dated included, undated skipped, done=100%, privacy enforced, standalone & jobId filter
  const tasksForOwner = scheduledTaskItems(d, 'u1');
  const tasksForOther = scheduledTaskItems(d, 'u2');
  const tasksForAnon = scheduledTaskItems(d, undefined);
  const doneItem = tasksForOwner.find((i) => i.id === `task:${doneTask.id}`);
  const ownerPrivItem = tasksForOwner.find((i) => i.id === `task:${privDatedTask.id}`);
  const standaloneItem = tasksForOwner.find((i) => i.id === `task:${standaloneDatedTask.id}`);
  check('scheduledTaskItems maps dated tasks (open=0%, done=100%, standalone included) and skips undated tasks',
    doneItem?.progress === 100 &&
    doneItem?.start === '2026-12-01' &&
    doneItem?.end === '2026-12-01' &&
    doneItem?.itemKind === 'task' &&
    doneItem?.href === `/tasks?id=${encodeURIComponent(doneTask.id)}` &&
    standaloneItem?.jobId === '' &&
    standaloneItem?.progress === 0 &&
    tasksForOwner.some((i) => i.id === 'task:t2') &&
    !tasksForOwner.some((i) => i.id === 'task:t1') &&
    !tasksForOwner.some((i) => i.id === 'task:t5'));
  check('scheduledTaskItems includes owner private task and strictly excludes it from other users and undefined meId',
    ownerPrivItem?.privateFor === 'u1' &&
    !tasksForOther.some((i) => i.id === `task:${privDatedTask.id}`) &&
    !tasksForAnon.some((i) => i.id === `task:${privDatedTask.id}`));
  const j6TasksOwner = scheduledTaskItems(d, 'u1', 'j6');
  const j6TasksOther = scheduledTaskItems(d, 'u2', 'j6');
  check('scheduledTaskItems(db, meId, jobId) filters by jobId and still enforces privacy',
    j6TasksOwner.every((i) => i.jobId === 'j6') &&
    j6TasksOwner.some((i) => i.id === `task:${doneTask.id}`) &&
    j6TasksOwner.some((i) => i.id === `task:${privDatedTask.id}`) &&
    !j6TasksOther.some((i) => i.id === `task:${privDatedTask.id}`) &&
    j6TasksOther.some((i) => i.id === `task:${doneTask.id}`));

  // Turning Tasks plugin off makes scheduledProjectItems & scheduledTaskItems return empty
  setChoices({ off: ['buildtrack.tasks'], roles: {} });
  check('scheduledProjectItems and scheduledTaskItems return empty when Tasks plugin is off',
    scheduledProjectItems(d).length === 0 && scheduledTaskItems(d, 'u1').length === 0);
  setChoices(undefined);
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll tasks & projects tests passed');
