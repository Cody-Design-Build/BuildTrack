// Talking to Dropbox for one company: one `call()` for every API route, which adds the
// path-root header for a team space, refreshes the short-lived access token, waits out a
// Retry-After once, and turns Dropbox's errors into sentences people can act on.
//
// Dropbox's API: https://docs.dropboxapi.com/dropbox-api/docs/error-handling (errors),
// .../team-files (the path-root header), .../performance (Retry-After). Never add a route that
// deletes: scripts/files.test.ts and scripts/build-agent.mjs fail if the bundle names one.
import { createHash } from 'node:crypto';
import type { Folder } from './api';
import { refresh } from './oauth';

export const API = 'https://api.dropboxapi.com';

/** The Dropbox app, and how to reach Dropbox (tests pass a fake `fetch`). */
export interface DropboxApp {
  key: string;
  secret: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Why a call failed. `auth`: Dropbox no longer accepts the connection (revoked, unlinked, or the
 * account is gone): only connecting again helps. `not_found`: the path or id isn't there for this
 * account. The rest pass.
 */
export type DropboxErrorKind = 'auth' | 'not_found' | 'busy' | 'unavailable' | 'refused';
export class DropboxError extends Error {
  constructor(public kind: DropboxErrorKind, message: string) {
    super(message);
  }
}

export const NOT_CONNECTED = 'Dropbox no longer accepts BuildTrack\'s connection (it was revoked, or the account lost access). An owner or admin can connect again in Settings → Files.';

/** One company's connection, for one request. `root` is the team space's namespace, sent as Dropbox-API-Path-Root; null for a personal Dropbox. */
export interface Session { app: DropboxApp; cacheKey: string; refreshToken: string; root: string | null }

// Access tokens last about 4 hours. Each function instance keeps the ones it got, by company and
// stored token, and refreshes with 5 minutes left. Never stored anywhere else.
const tokens = new Map<string, { token: string; expiresAt: number }>();
const MARGIN = 5 * 60_000;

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

const readBody = async (res: Response): Promise<DropboxErrorBody> => {
  const text = await res.text();
  try {
    return JSON.parse(text) as DropboxErrorBody;
  } catch {
    return { error_summary: text.slice(0, 200) };
  }
};

/** Dropbox's error summary as words: `path/not_found/..` → "path not found". Dropbox appends dots, so match by prefix. */
const summary = (b: DropboxErrorBody) => (b.error_summary ?? '').replace(/\/+\.*$/, '').replace(/[/_]+/g, ' ').trim();

/**
 * Calls an RPC route (`files/list_folder`) with JSON arguments and returns its JSON result.
 * `args` undefined sends no body, as Dropbox's examples do for routes that take none.
 */
export async function call<T>(s: Session, route: string, args?: unknown): Promise<T> {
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
      res = await s.app.fetch(`${API}/2/${route}`, { method: 'POST', headers, ...(args !== undefined ? { body: JSON.stringify(args) } : {}) });
    } catch {
      throw new DropboxError('unavailable', 'Dropbox can\'t be reached from BuildTrack right now. Try again in a minute.');
    }
    if (res.ok) return (await res.json()) as T;
    const body = await readBody(res);
    const tag = body.error?.['.tag'] ?? '';
    if (res.status === 401) {
      if (tag === 'expired_access_token' && !refreshed) {
        refreshed = true;
        forget(s.cacheKey);
        continue;
      }
      throw new DropboxError('auth', NOT_CONNECTED);
    }
    if (res.status === 422 && tag === 'invalid_root' && body.error?.invalid_root?.root_namespace_id && !rerooted) {
      // the account's team space changed (it joined a team, or the team moved to a team space):
      // Dropbox says the new root, and folder ids still work under it
      rerooted = true;
      s.root = body.error.invalid_root.root_namespace_id;
      continue;
    }
    if (res.status === 429) {
      const seconds = Number(res.headers.get('retry-after') ?? '1');
      if (!waited && seconds <= 10) {
        waited = true;
        await s.app.sleep(seconds * 1000);
        continue;
      }
      throw new DropboxError('busy', `Dropbox is limiting requests for this account. Try again in ${Math.max(1, Math.ceil(seconds))} seconds.`);
    }
    if (res.status === 409) {
      const text = body.user_message?.text;
      if ((body.error_summary ?? '').startsWith('path/not_found') || (body.error_summary ?? '').startsWith('path_lookup/not_found')) {
        throw new DropboxError('not_found', text || 'That folder isn\'t in this Dropbox any more, or this account can\'t see it.');
      }
      throw new DropboxError('refused', text || `Dropbox refused: ${summary(body)}.`);
    }
    if (res.status >= 500) throw new DropboxError('unavailable', `Dropbox isn't answering right now (${res.status}). Try again in a minute.`);
    throw new DropboxError('refused', `Dropbox refused the request (${res.status}${summary(body) ? `: ${summary(body)}` : ''}).`);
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
