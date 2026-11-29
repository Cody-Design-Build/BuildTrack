// buildtrack: run BuildTrack's agent tools from a terminal, as a signed-in person.
// Commands and their options are one table (COMMANDS); each command prints for people, or JSON
// with --json. Exit codes: 0 ok, 1 tool or server error, 2 usage, 3 not signed in.
// get, export, history and undo are thin clients over the server's own tools (list_records,
// company_overview, the job facts tools, record_history, recent_changes, undo_change, undo_run).
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { CliError, UsageError } from './errors';
import { credentialsPath, deleteCredentials, freshCredentials, readCredentials, writeCredentials, type Credentials } from './credentials';
import { checkTarget, EXPORTED_BY, fileName, startExport } from './export';
import { appAddress, login } from './login';
import { connect, type Connection } from './mcp';
import pkg from '../package.json';

// ---------- Output: never a token ----------
const secrets = new Set<string>();
const remember = (c: Credentials) => (secrets.add(c.accessToken), secrets.add(c.refreshToken), c);
const scrub = (s: string) => [...secrets].reduce((t, x) => (x ? t.split(x).join('[token]') : t), s);
const out = (s: string) => void process.stdout.write(`${scrub(s)}\n`);
const say = (s: string) => void process.stderr.write(`${scrub(s)}\n`);
const asJson = (v: unknown) => JSON.stringify(v, null, 2);

const terminal = () => !!(process.stdin.isTTY && process.stderr.isTTY);

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: terminal() });
  try {
    return await new Promise<string>((ok, fail) => {
      rl.once('close', () => fail(new CliError('No answer was given.')));
      rl.question(question).then(ok, fail);
    });
  } finally {
    rl.close();
  }
}

// ---------- Commands ----------
type Values = Record<string, string | boolean | string[] | undefined>;
interface Command {
  /** After "buildtrack ": the command and its options. */
  usage: string;
  about: string;
  /** After "buildtrack ": one real use. */
  example: string;
  options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>;
  /** How many positional arguments it takes: exactly, or [at least, at most]. */
  args: number | [number, number];
  run(v: Values, args: string[]): Promise<void>;
}

/** A connection to the signed-in BuildTrack for one command. */
async function session(v: Values, run: (c: Connection, creds: Credentials) => Promise<void>) {
  const creds = remember(await freshCredentials());
  const yes = v.yes === true;
  const label = (typeof v.label === 'string' ? v.label : process.env.BUILDTRACK_LABEL)?.trim() || undefined;
  const conn = await connect(creds, {
    label,
    yes,
    confirm: async (message) => {
      if (yes) return true;
      if (!terminal()) return false;
      return /^y(es)?$/i.test((await ask(`${message} [y/N] `)).trim());
    },
  });
  try {
    await run(conn, creds);
  } finally {
    await conn.close();
  }
}

/** The tools of `names` this server offers; throws (exit 1) for the first that isn't. */
async function need(conn: Connection, ...names: string[]) {
  const offered = new Set((await conn.tools()).map((t) => t.name));
  const missing = names.find((n) => !offered.has(n));
  if (missing) throw new CliError(`This BuildTrack doesn't offer the ${missing} tool: the plugin it belongs to is off, or the server is older than this CLI.`);
  return offered;
}

/** Who this connection acts for, from company_overview and list_members. */
async function whoami(conn: Connection, creds: Credentials) {
  const overview = (await conn.call('company_overview', {})) as { company?: string; actingFor?: { name?: string; email?: string } };
  const person = overview.actingFor ?? {};
  let role: string | null = null;
  if ((await conn.tools()).some((t) => t.name === 'list_members')) {
    const { team } = (await conn.call('list_members', {})) as { team?: { email?: string; role?: string }[] };
    role = team?.find((m) => m.email?.toLowerCase() === person.email?.toLowerCase())?.role ?? null;
  }
  return { person: { name: person.name ?? '', email: person.email ?? '' }, company: overview.company ?? '', role, connection: creds.name, url: creds.url };
}

const printWho = (w: Awaited<ReturnType<typeof whoami>>) =>
  out(`${w.person.name} (${w.person.email})\nCompany     ${w.company}\nRole        ${w.role ?? 'unknown'}\nConnection  ${w.connection} on ${w.url}`);

// ---------- Records ----------
type Rec = Record<string, unknown>;
interface Overview {
  company: string;
  records: Record<string, number>;
  jobs: { id: string }[];
}

/** Records per list_records call: 200, the server's most (BUILDTRACK_PAGE_SIZE lowers it, for tests). */
const pageSize = () => Math.min(200, Math.max(1, Number(process.env.BUILDTRACK_PAGE_SIZE) || 200));

/** Every record of a collection matching `where`, a page at a time, up to `limit`. */
async function listAll(conn: Connection, collection: string, where?: Rec, limit = Infinity): Promise<Rec[]> {
  const all: Rec[] = [];
  for (;;) {
    const page = (await conn.call('list_records', { collection, ...(where ? { where } : {}), limit: Math.min(pageSize(), limit - all.length), offset: all.length })) as { total: number; records: Rec[] };
    all.push(...page.records);
    if (!page.records.length || all.length >= page.total || all.length >= limit) return all;
  }
}

/** A short name for a record, as BuildTrack's history names it: "Proposal 135-4", a name, a person, a title… */
function labelOf(r: Rec): string {
  const s = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '');
  return [s('kind'), s('number')].filter(Boolean).join(' ') || s('name') || [s('firstName'), s('lastName')].filter(Boolean).join(' ') || s('title') || s('description') || '';
}

/** --where status=Sent: a number or true/false when it looks like one; "quoted" keeps it text. */
function parseWhere(pairs: string[]): Rec | undefined {
  if (!pairs.length) return undefined;
  return Object.fromEntries(pairs.map((p) => {
    const at = p.indexOf('=');
    if (at < 1) throw new UsageError(`--where takes field=value, e.g. --where status=Sent (got "${p}").`);
    const raw = p.slice(at + 1);
    const value = /^".*"$/.test(raw) ? raw.slice(1, -1) : raw === 'true' ? true : raw === 'false' ? false : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
    return [p.slice(0, at), value];
  }));
}

/** --limit: a whole number of at least 1. */
function parseLimit(v: Values): number | undefined {
  if (v.limit === undefined) return undefined;
  const n = Number(v.limit);
  if (!Number.isInteger(n) || n < 1) throw new UsageError('--limit takes a whole number, 1 or more.');
  return n;
}

/** Runs `fn` over `items`, a few at a time: the server answers each call on its own. */
async function eachAtOnce<T>(items: T[], fn: (item: T) => Promise<void>, atOnce = 4) {
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    try {
      while (!failed && next < items.length) await fn(items[next++]);
    } catch (e) {
      failed = true;
      throw e;
    }
  }));
}

/** The job facts in an export, from whichever of these tools are on. */
const FACTS = ['job_costs', 'job_billing', 'job_budgets'];

// ---------- History ----------
interface Change {
  id: string;
  at: string;
  who: string;
  via: 'person' | 'agent' | 'cli';
  agent?: string;
  connection?: string;
  run?: string;
  label?: string;
  description: string;
}
type Changes = { changes: Change[]; before?: number };

/** --since 7d, 24h, 30m, or a date or time the server reads (yyyy-mm-dd). */
function parseSince(s: string): string {
  const m = s.trim().match(/^(\d+)\s*([dhm])$/);
  if (m) return new Date(Date.now() - Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2] as 'd' | 'h' | 'm']).toISOString();
  if (Number.isNaN(Date.parse(s))) throw new UsageError(`--since takes 7d, 24h, 30m or a date like 2026-11-01 (got "${s}").`);
  return s;
}

/**
 * A history tool's changes, paging back with `before` past the server's 100 a call. A change too
 * big for one page comes back on the next page too: it is listed once.
 */
async function changesOf(conn: Connection, tool: string, args: Rec, limit: number): Promise<Changes> {
  const changes: Change[] = [];
  const seen = new Set<string>();
  let before: number | undefined;
  do {
    const r = (await conn.call(tool, { ...args, limit: Math.min(100, limit - changes.length), ...(before === undefined ? {} : { before }) })) as Changes;
    for (const c of r.changes) if (!seen.has(c.id)) seen.add(c.id), changes.push(c);
    before = r.before;
  } while (before !== undefined && changes.length < limit);
  return before === undefined ? { changes } : { changes, before };
}

const pad = (n: number) => String(n).padStart(2, '0');
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** Who and how, in the app's words: "Dana Cole · in the app", "CLI · laptop for Dana Cole", "Claude for Dana Cole". */
const how = (c: Change) => (c.via === 'cli' ? `CLI · ${c.connection} for ${c.who}` : c.via === 'agent' ? `${c.agent} for ${c.who}` : `${c.who} · in the app`);
const printChange = (c: Change) =>
  out(`${when(c.at)}  ${how(c)}${c.label ? ` · ${c.label}` : ''}\n  ${c.description}\n  change ${c.id}${c.run ? `   run ${c.run}` : ''}\n`);

// ---------- The table ----------
const COMMANDS: Record<string, Command> = {
  login: {
    usage: 'login [--url <address>] [--name <connection name>] [--no-browser]',
    about: 'Signs in to BuildTrack in your browser and keeps the sign-in on this machine. Each login is its own connection, listed in Settings → Agents. --no-browser prints the sign-in address and asks you to paste the code the page shows.',
    example: 'login --url https://app.example.com --name "build server"',
    options: { url: { type: 'string' }, name: { type: 'string' }, 'no-browser': { type: 'boolean' }, json: { type: 'boolean' } },
    args: 0,
    async run(v) {
      const before = readCredentials();
      const raw = (v.url as string | undefined) ?? process.env.BUILDTRACK_URL ?? before?.url;
      if (!raw) throw new UsageError('Give your BuildTrack address: buildtrack login --url https://…');
      const name = ((v.name as string | undefined) ?? hostname()).trim();
      if (!name) throw new UsageError('The connection name is empty.');
      const creds = remember(await login({ app: appAddress(raw), name, browser: v['no-browser'] !== true, say, ask }));
      writeCredentials(creds);
      say(`Signed in. This connection is "${name}".`);
      if (before && before.clientId !== creds.clientId) say(`The earlier connection "${before.name}" still has access: disconnect it in BuildTrack, Settings → Agents, if you don't use it elsewhere.`);
      await session({}, async (conn) => {
        const w = await whoami(conn, creds);
        v.json ? out(asJson(w)) : printWho(w);
      });
    },
  },
  whoami: {
    usage: 'whoami',
    about: 'Who this machine is signed in as: the person, the company, their role and the connection.',
    example: 'whoami --json',
    options: { json: { type: 'boolean' } },
    args: 0,
    run: (v) => session(v, async (conn, creds) => {
      const w = await whoami(conn, creds);
      v.json ? out(asJson(w)) : printWho(w);
    }),
  },
  tools: {
    usage: 'tools',
    about: 'Every tool the server offers you now, and which ones change data or ask first. --json shows each one\'s arguments.',
    example: 'tools --json',
    options: { json: { type: 'boolean' } },
    args: 0,
    run: (v) => session(v, async (conn) => {
      const tools = await conn.tools();
      if (v.json) return out(asJson(tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }))));
      const width = Math.max(...tools.map((t) => t.name.length));
      const kind = (t: (typeof tools)[number]) => (t.annotations?.readOnlyHint ? 'reads' : t.annotations?.destructiveHint ? 'asks first' : 'changes');
      out(tools.map((t) => `${t.name.padEnd(width)}  ${kind(t).padEnd(10)}  ${t.title ?? t.annotations?.title ?? ''}`).join('\n'));
      out(`\n${tools.length} tools. buildtrack tools --json shows each one's arguments.`);
    }),
  },
  call: {
    usage: 'call <tool> [--json \'{"key": "value"}\'] [--yes] [--label <text>]',
    about: 'Runs one tool. --json carries the tool\'s arguments, and its result is always printed as JSON.',
    example: 'call job_costs --json \'{"jobId": "j1"}\'',
    options: { json: { type: 'string' }, yes: { type: 'boolean' }, label: { type: 'string' } },
    args: 1,
    run: (v, [tool]) => {
      let args: unknown = {};
      if (v.json !== undefined) {
        try {
          args = JSON.parse(v.json as string);
        } catch {
          throw new UsageError('--json must be a JSON object, e.g. --json \'{"jobId": "j1"}\'.');
        }
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new UsageError('--json must be a JSON object.');
      return session(v, async (conn) => out(asJson(await conn.call(tool, args as Record<string, unknown>))));
    },
  },
  get: {
    usage: 'get <collection> [--where <field>=<value>]… [--limit <n>]',
    about: 'Lists the records of one kind (tools --json lists the kinds under list_records), every page of them. --where keeps records whose field has that exact value: numbers and true/false are read as such, "quoted" values stay text. --json prints the records themselves.',
    example: 'get invoices --where status=Sent',
    options: { where: { type: 'string', multiple: true }, limit: { type: 'string' }, json: { type: 'boolean' } },
    args: 1,
    run: (v, [collection]) => {
      const where = parseWhere((v.where as string[] | undefined) ?? []);
      const limit = parseLimit(v);
      return session(v, async (conn) => {
        const records = await listAll(conn, collection, where, limit);
        if (v.json) return out(asJson(records));
        const width = Math.max(2, ...records.map((r) => String(r.id).length));
        out(records.map((r) => `${String(r.id).padEnd(width)}  ${labelOf(r)}`).join('\n') || `No ${collection}.`);
        if (records.length) say(`${records.length} ${collection}.`);
      });
    },
  },
  export: {
    usage: 'export <folder>',
    about: 'Writes the company\'s data to a folder: <collection>/<id>.json for every record, facts/<job id>.json with each job\'s costs, billing and budgets (as the tools work them out), and manifest.json. Replaces the folder only when it is new, empty or an earlier export, and only once the export is complete.',
    example: 'export ~/buildtrack-backup',
    options: { json: { type: 'boolean' } },
    args: 1,
    run: (v, [folder]) => {
      const dir = resolve(folder);
      checkTarget(dir);
      return session(v, async (conn, creds) => {
        const started = Date.now();
        const offered = await need(conn, 'company_overview', 'list_records');
        const facts = FACTS.filter((t) => offered.has(t));
        const overview = (await conn.call('company_overview', {})) as Overview;
        const target = startExport(dir);
        try {
          const counts: Record<string, number> = {};
          const collections = Object.keys(overview.records).sort();
          await eachAtOnce(collections, async (c) => {
            const records = await listAll(conn, c);
            for (const r of records) {
              if (typeof r.id !== 'string' || !r.id) throw new CliError(`A ${c} record has no id, so it can't be written to a file.`);
              target.write([fileName(c), `${fileName(r.id)}.json`], r);
            }
            counts[c] = records.length;
            say(`${c}  ${records.length}`);
          });
          await eachAtOnce(overview.jobs, async (j) => {
            const of: Rec = {};
            for (const t of facts) of[t] = await conn.call(t, { jobId: j.id });
            target.write(['facts', `${fileName(j.id)}.json`], of);
          });
          if (facts.length) say(`facts  ${overview.jobs.length} jobs (${facts.join(', ')})`);
          const records = Object.fromEntries(collections.map((c) => [c, counts[c]]));
          const total = Object.values(records).reduce((a, b) => a + b, 0);
          target.write(['manifest.json'], { exportedBy: EXPORTED_BY, cliVersion: pkg.version, url: creds.url, company: overview.company, exportedAt: new Date().toISOString(), records, facts: { jobs: overview.jobs.length, tools: facts } });
          target.commit();
          const seconds = (Date.now() - started) / 1000;
          if (v.json) return out(asJson({ folder: dir, company: overview.company, records: total, collections: collections.length, factsFiles: facts.length ? overview.jobs.length : 0, seconds }));
          out(`Exported ${total} records in ${collections.length} collections${facts.length ? ` and facts for ${overview.jobs.length} jobs` : ''} from ${overview.company} to ${dir} (${seconds.toFixed(1)} s).`);
        } catch (e) {
          target.abort();
          throw e;
        }
      });
    },
  },
  history: {
    usage: 'history [--record <collection>/<id>] [--agent | --cli | --person] [--by <name>] [--since <7d|24h|yyyy-mm-dd>] [--limit <n>]',
    about: 'Changes, newest first: one record\'s with --record, otherwise the company\'s, optionally only those made by agents, the command line or people in the app, by one team member, or since a time. Each shows its change id, and the run id for agent and command-line changes (for undo --run).',
    example: 'history --cli --since 24h',
    options: { record: { type: 'string' }, agent: { type: 'boolean' }, cli: { type: 'boolean' }, person: { type: 'boolean' }, by: { type: 'string' }, since: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' } },
    args: 0,
    run: (v) => {
      const via = (['agent', 'cli', 'person'] as const).filter((k) => v[k] === true);
      if (via.length > 1) throw new UsageError('Pick one of --agent, --cli and --person.');
      const limit = parseLimit(v) ?? 20;
      let tool = 'recent_changes';
      let args: Rec;
      if (typeof v.record === 'string') {
        const at = v.record.indexOf('/');
        if (at < 1 || at === v.record.length - 1) throw new UsageError('--record takes <collection>/<id>, e.g. --record jobs/j1.');
        if (via.length || v.by !== undefined || v.since !== undefined) throw new UsageError('--record shows every change to one record: leave out --agent, --cli, --person, --by and --since.');
        tool = 'record_history';
        args = { collection: v.record.slice(0, at), id: v.record.slice(at + 1) };
      } else {
        args = { ...(via[0] ? { via: via[0] } : {}), ...(v.by !== undefined ? { by: v.by } : {}), ...(typeof v.since === 'string' ? { since: parseSince(v.since) } : {}) };
      }
      return session(v, async (conn) => {
        await need(conn, tool);
        const r = await changesOf(conn, tool, args, limit);
        if (v.json) return out(asJson(r));
        if (!r.changes.length) return say('No changes.');
        r.changes.forEach(printChange);
        if (r.before !== undefined) say(`Older changes: raise --limit (now ${limit}).`);
      });
    },
  },
  undo: {
    usage: 'undo <change id> | undo --run <run id>   [--skip-conflicts] [--yes] [--label <text>]',
    about: 'Undoes one change, or everything one agent or command-line run did, as a new change that can itself be undone. Asks first; without a terminal, only --yes goes ahead. Records changed since are never overwritten: undo refuses and lists them, and --skip-conflicts undoes the rest.',
    example: 'undo --run 3f2a…  (the run id from buildtrack history --cli)',
    options: { run: { type: 'string' }, 'skip-conflicts': { type: 'boolean' }, yes: { type: 'boolean' }, label: { type: 'string' }, json: { type: 'boolean' } },
    args: [0, 1],
    run: (v, [changeId]) => {
      if (!changeId === (typeof v.run !== 'string')) throw new UsageError('Give a change id, or --run <run id>, not both.');
      const [tool, args] = changeId ? ['undo_change', { changeId }] : ['undo_run', { runId: v.run }];
      return session(v, async (conn) => {
        await need(conn, tool);
        const r = (await conn.call(tool, { ...args, skipConflicts: v['skip-conflicts'] === true })) as { description: string; restored: string[]; leftAlone?: string[]; note?: string };
        if (v.json) return out(asJson(r));
        out(`Done: ${r.description}`);
        if (r.restored.length) out(`Restored:\n${r.restored.map((s) => `  ${s}`).join('\n')}`);
        if (r.leftAlone?.length) out(`Left as they are, changed since:\n${r.leftAlone.map((s) => `  ${s}`).join('\n')}`);
        if (r.note) out(r.note);
      });
    },
  },
  logout: {
    usage: 'logout',
    about: 'Removes the sign-in from this machine. The connection keeps access until you disconnect it in BuildTrack, Settings → Agents.',
    example: 'logout',
    options: { json: { type: 'boolean' } },
    args: 0,
    async run(v) {
      const creds = readCredentials();
      const removed = deleteCredentials();
      if (v.json) return out(asJson({ signedOut: removed, connection: creds?.name ?? null, url: creds?.url ?? null }));
      if (!removed) return say('Not signed in on this machine.');
      say(`Signed out on this machine. The connection "${creds?.name}" can still be used until it's disconnected: in BuildTrack (${creds?.url}), open Settings → Agents and disconnect it.`);
    },
  },
};

const USAGE = `buildtrack ${pkg.version}: run BuildTrack's agent tools from a terminal.

${Object.values(COMMANDS).map((c) => `  buildtrack ${c.usage}\n      e.g. buildtrack ${c.example}`).join('\n')}

buildtrack help <command> (or <command> --help) explains one command.
Every command takes --json for machine output. For call, --json carries the tool's
arguments, and its result is always printed as JSON.
--label (or BUILDTRACK_LABEL) names the run in BuildTrack's history.
--yes answers yes to changes that ask first; without a terminal, nothing that asks is changed.

Exit codes: 0 ok, 1 tool or server error, 2 usage, 3 not signed in.
Sign-in is kept in ${credentialsPath()}.`;

const commandHelp = (c: Command) => `buildtrack ${c.usage}\n\n${c.about}\n\nExample: buildtrack ${c.example}\n\nExit codes: 0 ok, 1 tool or server error, 2 usage, 3 not signed in.`;

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    if (name === 'help' && rest[0] && !['help', '--help', '-h'].includes(rest[0])) {
      if (!COMMANDS[rest[0]]) throw new UsageError(`Unknown command "${rest[0]}".`);
      return out(commandHelp(COMMANDS[rest[0]])), 0;
    }
    (name ? out : say)(USAGE);
    return name ? 0 : 2;
  }
  if (name === '--version' || name === '-v') return out(pkg.version), 0;
  const command = COMMANDS[name];
  if (!command) throw new UsageError(`Unknown command "${name}".`);
  if (rest.includes('--help') || rest.includes('-h')) return out(commandHelp(command)), 0;
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({ args: rest, options: command.options, allowPositionals: true, strict: true }) as typeof parsed;
  } catch (e) {
    throw new UsageError((e as Error).message.split('\n')[0]);
  }
  const [least, most] = typeof command.args === 'number' ? [command.args, command.args] : command.args;
  const n = parsed.positionals.length;
  if (n < least || n > most) throw new UsageError(most === 0 ? `${name} takes no arguments.` : least === most ? `${name} needs ${most === 1 ? 'one argument' : `${most} arguments`}.` : `${name} takes at most ${most === 1 ? 'one argument' : `${most} arguments`}.`);
  await command.run(parsed.values, parsed.positionals);
  return 0;
}

const wantsJson = process.argv.slice(2).includes('--json');
let code: number;
try {
  code = await main(process.argv.slice(2));
} catch (e) {
  const err = e instanceof CliError ? e : new CliError(e instanceof Error ? e.message : String(e));
  if (wantsJson) out(JSON.stringify({ error: err.message, exit: err.exit }));
  else say(err.message);
  code = err.exit;
}
// flush, then exit: idle HTTP connections would otherwise keep the process alive for seconds
await new Promise<void>((r) => process.stdout.write('', () => process.stderr.write('', () => r())));
process.exit(code);
