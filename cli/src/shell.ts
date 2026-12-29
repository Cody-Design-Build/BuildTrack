// What every command shares: output that never shows a token or a signed link, asking the person,
// the command table's shape, and a connection to the signed-in BuildTrack for one command.
import { createInterface } from 'node:readline/promises';
import { CliError } from './errors';
import { freshCredentials, type Credentials } from './credentials';
import { connect, type Connection } from './mcp';

// ---------- Output: never a token ----------
const secrets = new Set<string>();
export const remember = (c: Credentials) => (secrets.add(c.accessToken), secrets.add(c.refreshToken), c);
/** Keeps a signed link (its token) out of everything printed. */
export const hide = (s: string) => void secrets.add(s);
const scrub = (s: string) => [...secrets].reduce((t, x) => (x ? t.split(x).join('[token]') : t), s);
export const out = (s: string) => void process.stdout.write(`${scrub(s)}\n`);
export const say = (s: string) => void process.stderr.write(`${scrub(s)}\n`);
export const asJson = (v: unknown) => JSON.stringify(v, null, 2);

export const terminal = () => !!(process.stdin.isTTY && process.stderr.isTTY);

export async function ask(question: string): Promise<string> {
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
export type Values = Record<string, string | boolean | string[] | undefined>;
export interface Command {
  /** After "buildtrack ": the command and its options. */
  usage: string;
  about: string;
  /** After "buildtrack ": one real use. */
  example: string;
  options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean; short?: string }>;
  /** How many positional arguments it takes: exactly, or [at least, at most]. */
  args: number | [number, number];
  run(v: Values, args: string[]): Promise<void>;
}

/** A connection to the signed-in BuildTrack for one command. */
export async function session(v: Values, run: (c: Connection, creds: Credentials) => Promise<void>) {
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
export async function need(conn: Connection, ...names: string[]) {
  const offered = new Set((await conn.tools()).map((t) => t.name));
  const missing = names.find((n) => !offered.has(n));
  if (missing) throw new CliError(`This BuildTrack doesn't offer the ${missing} tool: the plugin it belongs to is off, or the server is older than this CLI.`);
  return offered;
}
