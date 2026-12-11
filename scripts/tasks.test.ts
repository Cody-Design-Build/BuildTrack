// Tasks & Projects plugin domain rules, schedule contract (projectRefs), legacy readyDb loading,
// and MCP tools end-to-end.
// Run with `node scripts/agent-test.mjs scripts/tasks.test.ts`.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Db } from '../src/data';
import { ALL_LISTS, readyDb, RETIRED_LISTS, seed } from '../src/seed';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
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
import { buildTask, deleteTask, putTask, setTaskDone, whyNotTask } from '../src/plugins/tasks/tasks';
import type { Project, TasksDb } from '../src/plugins/tasks/types';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as TasksDb;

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
  check('whyNotProject refuses malformed endDate',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: '', endDate: '2026-12' }).includes('End date'));
  check('whyNotProject refuses endDate < startDate',
    whyNotProject(db, { name: 'Roofing', jobId: '', status: 'Active', ownerId: '', startDate: '2026-12-10', endDate: '2026-12-05' }).includes('before start date'));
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

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll tasks & projects tests passed');
