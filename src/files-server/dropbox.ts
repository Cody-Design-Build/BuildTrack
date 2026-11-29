// Talking to Dropbox for one company: one `call()` for every API route, which adds the
// path-root header for a team space, refreshes the short-lived access token, waits out a
// Retry-After once, and turns Dropbox's errors into sentences people can act on. Dropbox's own
// text reaches people only as a JSON error's `user_message`; anything else it says is logged here,
// with tokens removed, and people get BuildTrack's own sentence.
//
// Dropbox's API: https://docs.dropboxapi.com/dropbox-api/docs/error-handling (errors),
// .../team-files (the path-root header), .../performance (Retry-After). Never add a route that
// deletes: scripts/files.test.ts and scripts/build-agent.mjs fail if the bundle names one.
import { createHash } from 'node:crypto';
import type { Folder } from './api';
import { refresh } from './oauth';

export const API = 'https://api.dropboxapi.com';
/** The host of routes that move file content, such as files/get_thumbnail_batch. */
export const CONTENT = 'https://content.dropboxapi.com';

/** The Dropbox app, and how to reach Dropbox (tests pass a fake `fetch`). */
export interface DropboxApp {
  key: string;
  secret: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Why a call failed. `auth`: Dropbox no longer accepts the connection (a refresh got
 * `invalid_grant`, or a fresh access token still got `invalid_access_token`): only connecting
 * again helps. `not_found`: the path or id isn't there for this account. The rest pass.
 */
export type DropboxErrorKind = 'auth' | 'not_found' | 'busy' | 'unavailable' | 'refused';
export class DropboxError extends Error {
  /** `summary`: a refused route's error_summary (`reset/..`), for the callers that act on one. */
  constructor(public kind: DropboxErrorKind, message: string, public summary = '') {
    super(message);
  }
}

export const NOT_CONNECTED = 'Dropbox no longer accepts BuildTrack\'s connection (it was revoked, or the account lost access). An owner or admin can connect again in Settings → Files.';
export const UNREACHABLE = 'Dropbox can\'t be reached right now. Try again in a minute.';
export const UNREADABLE = 'Dropbox sent an answer BuildTrack couldn\'t read. Try again in a minute.';

/** Removes anything that looks like a token from text Dropbox sent, before it is logged or shown. */
const redact = (text: string) => text.replace(/\b(bearer|basic)\s+[^\s"',]+/gi, '$1 [removed]').replace(/[\w.~+=-]{24,}/g, '[removed]');
/** Logs what Dropbox said that people won't see. */
export const logDropbox = (where: string, status: number, text: string) => console.error(`[files] Dropbox ${where} answered ${status}: ${redact(text.slice(0, 500))}`);

/** Seconds Dropbox asks to wait: Retry-After as seconds or as an HTTP date, and 1 when it says neither. */
export function retryAfter(res: Response): number {
  const raw = res.headers.get('retry-after')?.trim() ?? '';
  const seconds = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
}
export function busy(seconds: number) {
  const n = Math.max(1, Math.ceil(seconds));
  return new DropboxError('busy', `Dropbox is limiting requests for this account. Try again in ${n} second${n === 1 ? '' : 's'}.`);
}

/** One company's connection, for one request. `root` is the team space's namespace, sent as Dropbox-API-Path-Root; null for a personal Dropbox. */
export interface Session { app: DropboxApp; cacheKey: string; refreshToken: string; root: string | null }

// Access tokens last about 4 hours. Each function instance keeps the ones it got, by company and
// stored token, and refreshes with 5 minutes left. Never stored anywhere else.
const tokens = new Map<string, { token: string; expiresAt: number }>();
const MARGIN = 5 * 60_000;
// A team space's new root, from a 422 `invalid_root`, by the same key. Only this instance keeps
// it: connect_files would also rewrite who connected and when, so storing it needs a migration.
const roots = new Map<string, string>();
/** The root to use: the one Dropbox last named to this instance, or the stored one. */
export const rootFor = (cacheKey: string, stored: string | null) => roots.get(cacheKey) ?? stored;

export const sessionKey = (company: string, provider: string, sealed: string) => `${company}:${provider}:${createHash('sha256').update(sealed).digest('hex').slice(0, 16)}`;

/** Keeps an access token this instance was just given (on connect), so the first call needn't refresh. */
export function remember(cacheKey: string, token: string, expiresIn: number) {
  tokens.set(cacheKey, { token, expiresAt: Date.now() + expiresIn * 1000 });
}
export const forget = (cacheKey: string) => tokens.delete(cacheKey);

export async function accessToken(s: Session): Promise<string> {
  const held = tokens.get(s.cacheKey);
  if (held && held.expiresAt - Date.now() > MARGIN) return held.token;
  const fresh = await refresh(s.app, s.refreshToken);
  remember(s.cacheKey, fresh.access_token, fresh.expires_in);
  return fresh.access_token;
}

interface DropboxErrorBody { error_summary?: string; error?: { '.tag'?: string; invalid_root?: { root_namespace_id?: string } }; user_message?: { text?: string } }

/** An error answer: its JSON (empty when it isn't JSON, as Dropbox's 400s are) and its text, for the log. */
const readError = async (res: Response): Promise<{ body: DropboxErrorBody; text: string }> => {
  const text = await res.text();
  try {
    const body = JSON.parse(text) as unknown;
    return { body: body && typeof body === 'object' ? (body as DropboxErrorBody) : {}, text };
  } catch {
    return { body: {}, text };
  }
};

/** Dropbox's words for people: a JSON error's user_message, with tokens removed and at most 300 characters, and nothing else it says. */
const userMessage = (b: DropboxErrorBody) => (typeof b.user_message?.text === 'string' ? redact(b.user_message.text).slice(0, 300) : '');

/** A 200 answer's JSON. One that isn't JSON is logged, with tokens removed, and people get BuildTrack's own sentence. */
export function readJson<T>(where: string, text: string): T {
  try {
    return (text ? JSON.parse(text) : null) as T;
  } catch {
    logDropbox(where, 200, text);
    throw new DropboxError('unavailable', UNREADABLE);
  }
}

/**
 * Calls an RPC route (`files/list_folder`) with JSON arguments and returns its JSON result.
 * `args` undefined sends no body, as Dropbox's examples do for routes that take none. `host` is
 * CONTENT for the RPC routes Dropbox serves there (files/get_thumbnail_batch).
 */
export async function call<T>(s: Session, route: string, args?: unknown, host = API): Promise<T> {
  let refreshed = false;
  let waited = false;
  let rerooted = false;
  for (;;) {
    const token = await accessToken(s);
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (args !== undefined) headers['content-type'] = 'application/json';
    if (s.root) headers['dropbox-api-path-root'] = JSON.stringify({ '.tag': 'root', root: s.root });
    let res: Response;
    try {
      res = await s.app.fetch(`${host}/2/${route}`, { method: 'POST', headers, ...(args !== undefined ? { body: JSON.stringify(args) } : {}) });
    } catch {
      throw new DropboxError('unavailable', UNREACHABLE);
    }
    if (res.ok) return readJson<T>(route, await res.text());
    const { body, text } = await readError(res);
    const tag = body.error?.['.tag'] ?? '';
    if (res.status === 401 && (tag === 'expired_access_token' || tag === 'invalid_access_token')) {
      // a held token Dropbox no longer takes: refresh once. If the refresh token is revoked, the
      // refresh says invalid_grant (auth); a fresh token Dropbox still refuses means the same.
      if (refreshed) throw new DropboxError('auth', NOT_CONNECTED);
      refreshed = true;
      forget(s.cacheKey);
      continue;
    }
    if (res.status === 422 && tag === 'invalid_root' && body.error?.invalid_root?.root_namespace_id && !rerooted) {
      // the account's team space changed (it joined a team, or the team moved to a team space):
      // Dropbox says the new root, and folder ids still work under it
      rerooted = true;
      s.root = body.error.invalid_root.root_namespace_id;
      roots.set(s.cacheKey, s.root);
      continue;
    }
    if (res.status === 429) {
      const seconds = retryAfter(res);
      if (!waited && seconds <= 10) {
        waited = true;
        await s.app.sleep(seconds * 1000);
        continue;
      }
      throw busy(seconds);
    }
    logDropbox(route, res.status, text);
    if (res.status === 409 && /^(path|path_lookup)\/not_found/.test(body.error_summary ?? '')) {
      throw new DropboxError('not_found', userMessage(body) || 'That folder isn\'t in this Dropbox any more, or this account can\'t see it.');
    }
    if (res.status >= 500) throw new DropboxError('unavailable', UNREACHABLE);
    throw new DropboxError('refused', userMessage(body) || `Dropbox refused BuildTrack's request (${res.status}). The details are in the server's log.`, body.error_summary ?? '');
  }
}

/**
 * Revokes the connection's grant at Dropbox: its refresh token and every access token from it.
 * A held access token that has expired is refreshed first. A grant Dropbox already refuses
 * (revoked, or the app was removed from the account) counts as revoked.
 */
export async function revoke(s: Session): Promise<void> {
  try {
    await call({ ...s, root: null }, 'auth/token/revoke');
  } catch (e) {
    if (!(e instanceof DropboxError && e.kind === 'auth')) throw e;
  } finally {
    forget(s.cacheKey);
  }
}

// ---------- What Dropbox returns (only the fields BuildTrack reads) ----------

export interface Account {
  account_id: string;
  name: { display_name: string };
  email: string;
  root_info: { '.tag': 'user' | 'team'; root_namespace_id: string; home_namespace_id: string };
  team?: { id: string; name: string };
}

interface Entry { '.tag': 'file' | 'folder' | 'deleted'; id?: string; name: string; path_display?: string; path_lower?: string }
interface ListPage { entries: Entry[]; cursor: string; has_more: boolean }

/** The account this connection acts as. */
export const currentAccount = (s: Session) => call<Account>(s, 'users/get_current_account');

const asFolder = (e: Entry): Folder => ({ id: e.id ?? '', name: e.name, path: e.path_display ?? '' });

/** A folder by its id (`id:…`), with its current name and path. Refuses a file. */
export async function folderById(s: Session, id: string): Promise<Folder> {
  const e = await call<Entry>(s, 'files/get_metadata', { path: id });
  if (e['.tag'] !== 'folder') throw new DropboxError('refused', `${e.name} is a file, not a folder.`);
  return asFolder(e);
}

/** A folder's subfolders by name, every page of them. `folder` '' is the top of the Dropbox (the team space, for a team). */
export async function subfolders(s: Session, folder: string): Promise<Folder[]> {
  const found: Folder[] = [];
  let page = await call<ListPage>(s, 'files/list_folder', { path: folder, recursive: false, include_mounted_folders: true, limit: 2000 });
  for (;;) {
    for (const e of page.entries) if (e['.tag'] === 'folder' && e.id) found.push(asFolder(e));
    if (!page.has_more) break;
    page = await call<ListPage>(s, 'files/list_folder/continue', { cursor: page.cursor });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}
