// The one connection this machine has: where BuildTrack is, the OAuth client this login registered,
// and its tokens. Kept in $XDG_CONFIG_HOME/buildtrack/credentials.json (~/.config/...), readable by
// this user only. Written to a temporary file and renamed into place, so a reader never sees half a
// file; refreshed under a lock, because Supabase revokes every token of a login whose refresh token
// is used twice.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, chmodSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CliError, NotSignedIn } from './errors';

export interface Credentials {
  version: 1;
  /** The app's address, e.g. https://app.buildtrack.run (its MCP server is at /mcp). */
  url: string;
  /** The connection's name, as registered: "BuildTrack CLI · <name>". */
  name: string;
  clientId: string;
  tokenEndpoint: string;
  accessToken: string;
  refreshToken: string;
  /** When the access token expires (ISO). */
  expiresAt: string;
}

/** What the token endpoint answers. */
export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

const REFRESH_BEFORE_MS = 60_000;
const STALE_LOCK_MS = 30_000;

export const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'buildtrack');
export const credentialsPath = () => join(configDir(), 'credentials.json');
const lockPath = () => `${credentialsPath()}.lock`;

export function readCredentials(): Credentials | null {
  let text: string;
  try {
    text = readFileSync(credentialsPath(), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const c = JSON.parse(text) as Credentials;
  if (c.version !== 1 || !c.url || !c.clientId || !c.refreshToken) throw new CliError(`${credentialsPath()} isn't a BuildTrack sign-in this CLI understands. Run buildtrack login again.`, 3);
  return c;
}

export function writeCredentials(c: Credentials) {
  const dir = configDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = join(dir, `.credentials.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, `${JSON.stringify(c, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, credentialsPath());
}

/** Forgets the sign-in. True when there was one. */
export function deleteCredentials(): boolean {
  try {
    unlinkSync(credentialsPath());
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

export const fromTokens = (base: Omit<Credentials, 'accessToken' | 'refreshToken' | 'expiresAt'>, t: TokenResponse): Credentials => ({
  ...base,
  accessToken: t.access_token,
  refreshToken: t.refresh_token,
  expiresAt: new Date(Date.now() + t.expires_in * 1000).toISOString(),
});

const expiring = (c: Credentials) => Date.parse(c.expiresAt) - Date.now() < REFRESH_BEFORE_MS;

/** Signed-in credentials whose access token is good for at least another minute, refreshing them if needed. */
export async function freshCredentials(): Promise<Credentials> {
  const c = readCredentials();
  if (!c) throw new NotSignedIn();
  if (!expiring(c)) return c;
  return withLock(async () => {
    const now = readCredentials(); // another command may have refreshed while this one waited
    if (!now) throw new NotSignedIn();
    if (!expiring(now)) return now;
    const next = fromTokens(now, await refresh(now));
    writeCredentials(next);
    return next;
  });
}

async function refresh(c: Credentials): Promise<TokenResponse> {
  const res = await fetch(c.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: c.clientId }),
  }).catch((e: Error) => {
    throw new CliError(`Couldn't reach ${new URL(c.tokenEndpoint).origin} to renew the sign-in: ${e.message}`);
  });
  const body = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string };
  if (res.status === 400 || res.status === 401) throw new NotSignedIn('The sign-in has ended (it was disconnected, or not used for too long).');
  if (!res.ok || !body.access_token || !body.refresh_token) throw new CliError(`Renewing the sign-in failed (HTTP ${res.status}${body.error ? `, ${body.error}` : ''}).`);
  return body as TokenResponse;
}

/**
 * Runs `fn` holding the credentials lock: a file made with O_EXCL. A lock older than 30 seconds
 * belongs to a command that died; one waiter moves it aside (rename succeeds for only one) and
 * takes over.
 */
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const mine = `${process.pid}.${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + STALE_LOCK_MS + 10_000;
  for (;;) {
    try {
      const fd = openSync(lockPath(), 'wx', 0o600);
      writeSync(fd, mine);
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    try {
      if (Date.now() - statSync(lockPath()).mtimeMs > STALE_LOCK_MS) {
        const aside = `${lockPath()}.${mine}.stale`;
        renameSync(lockPath(), aside);
        unlinkSync(aside);
        continue;
      }
    } catch {
      continue; // released or taken over meanwhile
    }
    if (Date.now() > deadline) throw new CliError(`Another buildtrack command has held ${lockPath()} too long. If none is running, delete that file.`);
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
  }
  try {
    return await fn();
  } finally {
    try {
      if (readFileSync(lockPath(), 'utf8') === mine) unlinkSync(lockPath());
    } catch {
      // already gone
    }
  }
}
