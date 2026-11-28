// buildtrack: run BuildTrack's agent tools from a terminal, as a signed-in person.
// Commands and their options are one table (COMMANDS); each command prints for people, or JSON
// with --json. Exit codes: 0 ok, 1 tool or server error, 2 usage, 3 not signed in.
import { hostname } from 'node:os';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { CliError, UsageError } from './errors';
import { credentialsPath, deleteCredentials, freshCredentials, readCredentials, writeCredentials, type Credentials } from './credentials';
import { appAddress, login } from './login';
import { connect, type Connection } from './mcp';
import pkg from '../package.json';

const USAGE = `buildtrack ${pkg.version}: run BuildTrack's agent tools from a terminal.

  buildtrack login [--url <address>] [--name <connection name>] [--no-browser]
  buildtrack whoami
  buildtrack tools
  buildtrack call <tool> [--json '{"key": "value"}'] [--yes] [--label <text>]
  buildtrack logout

Every command takes --json for machine output. For call, --json carries the tool's
arguments, and its result is always printed as JSON.
--label (or BUILDTRACK_LABEL) names the run in BuildTrack's history.
--yes answers yes to changes that ask first; without a terminal, nothing that asks is changed.

Exit codes: 0 ok, 1 tool or server error, 2 usage, 3 not signed in.
Sign-in is kept in ${credentialsPath()}.`;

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
type Values = Record<string, string | boolean | undefined>;
interface Command {
  options: Record<string, { type: 'string' | 'boolean' }>;
  /** How many positional arguments it takes. */
  args: number;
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

const COMMANDS: Record<string, Command> = {
  login: {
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
    options: { json: { type: 'boolean' } },
    args: 0,
    run: (v) => session(v, async (conn, creds) => {
      const w = await whoami(conn, creds);
      v.json ? out(asJson(w)) : printWho(w);
    }),
  },
  tools: {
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
  logout: {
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

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    (name ? out : say)(USAGE);
    return name ? 0 : 2;
  }
  if (name === '--version' || name === '-v') return out(pkg.version), 0;
  const command = COMMANDS[name];
  if (!command) throw new UsageError(`Unknown command "${name}".`);
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({ args: rest, options: command.options, allowPositionals: true, strict: true }) as typeof parsed;
  } catch (e) {
    throw new UsageError((e as Error).message.split('\n')[0]);
  }
  if (parsed.positionals.length !== command.args) throw new UsageError(command.args ? `${name} needs ${command.args === 1 ? 'one argument' : `${command.args} arguments`}.` : `${name} takes no arguments.`);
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
