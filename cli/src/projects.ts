// Projects from the command line: list projects, inspect one (overview + brief), create a project,
// and link a contact to a project. Each subcommand calls the Tasks/Notes plugins' tools.
import { CliError, UsageError } from './errors';
import type { Connection } from './mcp';
import { asJson, need, out, say, session, type Command, type Values } from './shell';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const PROJECT_STATUSES = ['Planned', 'Active', 'Waiting', 'Blocked', 'Done', 'Archived'] as const;

interface WaitingOn {
  side: 'us' | 'party';
  partyId?: string;
  since: string;
  note?: string;
}

interface ProjectRow {
  id: string;
  name: string;
  jobId: string;
  status: string;
  ownerId: string;
  waitingOn?: WaitingOn;
  targetDate: string;
  created: string;
  updated: string;
}

interface JobRow {
  id: string;
  name: string;
  address?: string;
  status?: string;
}

interface TeamRow {
  id: string;
  name: string;
  email?: string;
}

interface PersonRow {
  id: string;
  firstName: string;
  lastName: string;
  email?: string;
}

interface AccountRow {
  id: string;
  name: string;
  email?: string;
}

interface ProjectOverviewReply {
  project: ProjectRow & { ownerName?: string; waitingOnPartyName?: string };
  job: { id: string; name: string; address: string; status: string } | null;
  links: { id: string; partyId: string; kind: string; name: string; email: string; phone: string; role: string }[];
  openTasks: { id: string; name: string; due: string; party?: string; waitingOnParty?: boolean; assigneeNames?: string[] }[];
  completedTasks: { id: string; name: string; due: string }[];
  about: { body: string; version: number; updated: string; updatedBy: string } | null;
  notesCount: number;
  latestNoteDate: string | null;
}

interface BriefReply {
  record?: Record<string, unknown>;
  about?: { body: string; version: number };
  log?: { type: string; kind?: string; date?: string; at?: string; by?: string; body?: string; event?: string }[];
  openDecisions?: { id: string; date: string; body: string }[];
}

/** Reads every record of a collection, paging 200 at a time. */
async function listAll<T>(conn: Connection, collection: string): Promise<T[]> {
  const all: T[] = [];
  for (;;) {
    const page = (await conn.call('list_records', { collection, limit: 200, offset: all.length })) as { total: number; records: T[] };
    all.push(...page.records);
    if (!page.records.length || all.length >= page.total) return all;
  }
}

/** Picks one item by exact id, else exact name (case-insensitive), else unique substring match. */
function pickOne<T extends { id: string }>(
  items: T[],
  given: string,
  what: string,
  label: (x: T) => string,
  haystack: (x: T) => string = label,
): T {
  const exactId = items.find((x) => x.id === given);
  if (exactId) return exactId;
  const q = given.trim().toLowerCase();
  if (!q) throw new UsageError(`Give a ${what} id or name.`);
  const exactName = items.filter((x) => label(x).trim().toLowerCase() === q);
  if (exactName.length === 1) return exactName[0];
  const matches = items.filter((x) => haystack(x).toLowerCase().includes(q));
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new CliError(`No ${what} matches "${given}".`);
  const list = matches.map((x) => `  ${x.id}  ${label(x)}`).join('\n');
  throw new UsageError(`More than one ${what} matches "${given}":\n${list}\nGive the ${what} id or more of its name.`);
}

async function resolveJob(conn: Connection, given: string): Promise<JobRow> {
  const jobs = await listAll<JobRow>(conn, 'jobs');
  return pickOne(jobs, given, 'job', (j) => j.name, (j) => `${j.name} ${j.address ?? ''}`);
}

async function resolveProject(conn: Connection, given: string): Promise<ProjectRow> {
  const projects = await listAll<ProjectRow>(conn, 'projects');
  return pickOne(projects, given, 'project', (p) => p.name);
}

async function resolveOwner(conn: Connection, given: string): Promise<TeamRow> {
  const team = await listAll<TeamRow>(conn, 'team');
  return pickOne(team, given, 'team member', (m) => m.name, (m) => `${m.name} ${m.email ?? ''}`);
}

async function resolveParty(conn: Connection, given: string): Promise<{ id: string; name: string }> {
  const [people, accounts] = await Promise.all([
    listAll<PersonRow>(conn, 'people'),
    listAll<AccountRow>(conn, 'accounts'),
  ]);
  const parties = [
    ...people.map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), email: p.email ?? '' })),
    ...accounts.map((a) => ({ id: a.id, name: a.name, email: a.email ?? '' })),
  ];
  return pickOne(parties, given, 'person or company', (p) => p.name, (p) => `${p.name} ${p.email}`);
}

const normalizeStatus = (raw: string) =>
  PROJECT_STATUSES.find((s) => s.toLowerCase() === raw.trim().toLowerCase()) ?? raw.trim();

const formatWaiting = (w: WaitingOn | undefined, partyName?: string) => {
  if (!w) return '';
  const who = w.side === 'us' ? 'us' : partyName || w.partyId || 'party';
  return `waiting on ${who} since ${w.since}${w.note ? ` (${w.note})` : ''}`;
};

const PROJECTS: Record<string, { tools: string[]; args: [number, number]; options: string[]; run(conn: Connection, v: Values, args: string[]): Promise<void> }> = {
  ls: {
    tools: ['list_records'],
    args: [0, 0],
    options: ['job', 'status', 'standalone'],
    async run(conn, v) {
      if (v.job !== undefined && v.standalone === true) throw new UsageError('Pick either --job or --standalone, not both.');
      const [projects, jobs, team] = await Promise.all([
        listAll<ProjectRow>(conn, 'projects'),
        listAll<JobRow>(conn, 'jobs'),
        listAll<TeamRow>(conn, 'team'),
      ]);
      const jobFilter = typeof v.job === 'string' ? pickOne(jobs, v.job, 'job', (j) => j.name, (j) => `${j.name} ${j.address ?? ''}`).id : undefined;
      const statusFilter = typeof v.status === 'string' ? v.status.trim().toLowerCase() : undefined;
      const filtered = projects.filter((p) =>
        (!jobFilter || p.jobId === jobFilter)
        && (v.standalone !== true || !p.jobId)
        && (!statusFilter || p.status.toLowerCase() === statusFilter),
      );
      const jobNames = new Map(jobs.map((j) => [j.id, j.name]));
      const teamNames = new Map(team.map((m) => [m.id, m.name]));
      const rows = filtered.map((p) => ({
        ...p,
        job: jobNames.get(p.jobId) ?? '',
        owner: teamNames.get(p.ownerId) ?? '',
      }));
      if (v.json) return out(asJson(rows));
      if (!rows.length) return say('No projects.');
      const idW = Math.max(2, ...rows.map((r) => r.id.length));
      const statusW = Math.max(6, ...rows.map((r) => r.status.length));
      for (const r of rows) {
        const scope = r.job || 'Standalone';
        const meta = [scope, r.owner, r.targetDate ? `target ${r.targetDate}` : ''].filter(Boolean).join(' · ');
        out(`${r.id.padEnd(idW)}  ${r.status.padEnd(statusW)}  ${r.name}  (${meta})`);
      }
      say(`${plural(rows.length, 'project')}.`);
    },
  },
  show: {
    tools: ['list_records', 'project_overview'],
    args: [1, 1],
    options: [],
    async run(conn, v, [target]) {
      const project = await resolveProject(conn, target);
      const overview = (await conn.call('project_overview', { projectId: project.id })) as ProjectOverviewReply;
      const offered = new Set((await conn.tools()).map((t) => t.name));
      const brief = offered.has('brief')
        ? ((await conn.call('brief', { about: { collection: 'projects', id: project.id } })) as BriefReply)
        : undefined;
      if (v.json) return out(asJson({ ...overview, ...(brief ? { brief } : {}) }));
      const p = overview.project;
      out(`${p.name} (${p.id})  [${p.status}]`);
      out(`Job       ${overview.job ? `${overview.job.name} (${overview.job.id})` : 'Standalone'}`);
      if (p.ownerName) out(`Owner     ${p.ownerName}`);
      if (p.targetDate) out(`Target    ${p.targetDate}`);
      if (p.waitingOn) out(`Waiting   ${formatWaiting(p.waitingOn, p.waitingOnPartyName)}`);
      if (overview.about?.body) out(`\nAbout (v${overview.about.version}):\n${overview.about.body}`);
      if (overview.links.length) {
        out('\nContacts:');
        for (const l of overview.links) {
          out(`  ${l.name} — ${l.role}${l.email ? ` <${l.email}>` : ''}  (${l.id})`);
        }
      }
      out(`\nTasks (${overview.openTasks.length} open, ${overview.completedTasks.length} done):`);
      if (!overview.openTasks.length) out('  No open tasks.');
      for (const t of overview.openTasks) {
        const extra = [t.due ? `due ${t.due}` : '', t.waitingOnParty && t.party ? `waiting on ${t.party}` : ''].filter(Boolean).join(', ');
        out(`  [ ] ${t.name}${extra ? ` (${extra})` : ''}  (${t.id})`);
      }
      const log = brief?.log ?? [];
      if (log.length) {
        out(`\nRecent log (${overview.notesCount} ${overview.notesCount === 1 ? 'note' : 'notes'}):`);
        for (const e of log.slice(0, 5)) {
          if (e.type === 'note') {
            const firstLine = (e.body ?? '').split('\n')[0];
            out(`  ${e.date ?? ''} [${e.kind ?? 'note'}] ${firstLine}`);
          } else {
            out(`  ${(e.at ?? '').slice(0, 10)} ${e.event ?? ''}`);
          }
        }
      }
    },
  },
  create: {
    tools: ['create_project'],
    args: [1, 1],
    options: ['job', 'status', 'owner', 'target', 'label'],
    async run(conn, v, [name]) {
      if (typeof v.job === 'string' || typeof v.owner === 'string') await need(conn, 'list_records');
      const jobId = typeof v.job === 'string' ? (await resolveJob(conn, v.job)).id : undefined;
      const ownerId = typeof v.owner === 'string' ? (await resolveOwner(conn, v.owner)).id : undefined;
      const status = typeof v.status === 'string' ? normalizeStatus(v.status) : undefined;
      const targetDate = typeof v.target === 'string' ? v.target : undefined;
      const r = (await conn.call('create_project', {
        name,
        ...(jobId ? { jobId } : {}),
        ...(status ? { status } : {}),
        ...(ownerId ? { ownerId } : {}),
        ...(targetDate ? { targetDate } : {}),
      })) as ProjectRow & { job?: string };
      if (v.json) return out(asJson(r));
      out(`Created project ${r.name} (${r.id})${r.job ? ` on ${r.job}` : ''} [${r.status}].`);
    },
  },
  link: {
    tools: ['link_to_project', 'list_records'],
    args: [3, 3],
    options: ['label'],
    async run(conn, v, [projectArg, partyArg, role]) {
      const project = await resolveProject(conn, projectArg);
      const party = await resolveParty(conn, partyArg);
      const r = (await conn.call('link_to_project', { projectId: project.id, partyId: party.id, role })) as {
        id: string;
        project: string;
        who: string;
        role: string;
      };
      if (v.json) return out(asJson(r));
      out(`Linked ${r.who} to ${r.project} as ${r.role} (${r.id}).`);
    },
  },
};

const PROJECTS_USAGE: Record<string, string> = {
  ls: 'buildtrack projects ls [--job <id|name>] [--status <status>] [--standalone]',
  show: 'buildtrack projects show <id|name>',
  create: 'buildtrack projects create <name> [--job <id|name>] [--status <status>] [--owner <id|name>] [--target <yyyy-mm-dd>]',
  link: 'buildtrack projects link <project> <party> <role>',
};

export const PROJECTS_COMMANDS: Record<string, Command> = {
  projects: {
    usage: 'projects ls [--job <id|name>] [--status <status>] [--standalone] | show <id|name> | create <name> [--job <id|name>] [--status <status>] [--owner <id|name>] [--target <yyyy-mm-dd>] | link <project> <party> <role>',
    about: [
      'List, inspect, create and link projects.',
      'ls lists projects, optionally filtered by job (--job), status (--status) or standalone only (--standalone).',
      'show prints a project\'s overview (job, contacts, tasks, About) and recent log entries from brief.',
      'create adds a job-linked (--job) or standalone project with optional status, owner and target date.',
      'link links a person or company to a project with a role (e.g. Supplier, Customer, Subcontractor).',
    ].join('\n'),
    example: 'projects ls --status Active',
    options: {
      job: { type: 'string' },
      status: { type: 'string' },
      standalone: { type: 'boolean' },
      owner: { type: 'string' },
      target: { type: 'string' },
      label: { type: 'string' },
      json: { type: 'boolean' },
    },
    args: [1, 4],
    run: (v, [sub, ...args]) => {
      const spec = Object.prototype.hasOwnProperty.call(PROJECTS, sub) ? PROJECTS[sub] : undefined;
      if (!spec) throw new UsageError(`projects takes ls, show, create or link, not "${sub}".`);
      const [least, most] = spec.args;
      if (args.length < least || args.length > most) {
        throw new UsageError(
          `projects ${sub} ${least === most ? `needs ${plural(least, 'argument')}` : least > 0 ? `needs at least ${plural(least, 'argument')}` : `takes at most ${plural(most, 'argument')}`}: ${PROJECTS_USAGE[sub]}.`,
        );
      }
      const wrong = Object.keys(v).filter((k) => k !== 'json' && v[k] !== undefined && !spec.options.includes(k));
      if (wrong.length) throw new UsageError(`projects ${sub} doesn't take ${wrong.map((k) => `--${k}`).join(' or ')}.`);
      return session(v, async (conn) => {
        await need(conn, ...spec.tools);
        await spec.run(conn, v, args);
      });
    },
  },
};
