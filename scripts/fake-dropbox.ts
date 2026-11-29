// A stand-in for Dropbox, as a `fetch` the Files service (src/files-server/) is given in tests.
// It follows Dropbox's documented requests, answers and errors for the routes BuildTrack uses,
// so the real server code runs against it unchanged:
//
//   https://www.dropbox.com/oauth2/authorize      authorize(): the person allows the app; checks client_id, the exact
//                                                 redirect_uri, response_type=code and token_access_type=offline
//   https://api.dropboxapi.com/oauth2/token       authorization_code (a code works once, with the same redirect_uri)
//                                                 and refresh_token (no new refresh token: they don't rotate); the
//                                                 app's key and secret in the form or as Basic auth
//   /2/auth/token/revoke                          revokes the refresh token and every access token from it
//   /2/users/get_current_account                  the account, its root_info and team
//   /2/files/get_metadata, list_folder, list_folder/continue
//                                                 by path or `id:`; paths are relative to the root the request uses
//   /2/files/list_folder (recursive), list_folder/get_latest_cursor, list_folder/continue
//                                                 the change feed: a recursive cursor remembers the folder as it was,
//                                                 and continue returns what changed since, applied as Dropbox says to
//                                                 apply them (a file entry for each new or changed file or folder, a
//                                                 deleted entry, with no id, for each path gone, its children folded
//                                                 into it), paged by pageSize with has_more; a change of case only is
//                                                 not returned; an expired cursor (expireCursors) is 409 `reset`, and
//                                                 a cursor whose folder is gone is 409 `path/not_found`
//   /2/files/search_v2, search/continue_v2         names containing the query, under options.path, paged by max_results
//   content.dropboxapi.com/2/files/get_thumbnail_batch
//                                                 up to 25 entries, each a success (untagged FileMetadata and a base64
//                                                 JPEG) or a failure (path, unsupported_extension, unsupported_image)
//   /2/files/get_temporary_link                   untagged FileMetadata and a link, which `content()` serves
//   /2/files/get_temporary_upload_link            a one-use link (uploadBase, Dropbox's content.dropboxapi.com/apitul/1/<id>)
//                                                 for a CommitInfo fixed now and evaluated when the link is used; the
//                                                 link answers as Dropbox documents (see `upload()` below)
//   content.dropboxapi.com/2/files/upload_session/start, append_v2, finish
//                                                 content-upload routes: arguments in Dropbox-API-Arg (non-ASCII must be
//                                                 \u-escaped), bytes in an application/octet-stream body, at most 150 MiB a
//                                                 call; cursors and offsets checked (incorrect_offset carries
//                                                 correct_offset), each call's content_hash checked, sessions sequential
//                                                 or concurrent (4 MiB multiples), a session gone after 7 days
//   /2/files/create_folder_v2                     by path (not id), creating missing parents; path/conflict/folder or
//                                                 /file without autorename
//
// Writes follow files.WriteMode `add` (the only mode BuildTrack uses; overwrite and update are
// refused as not part of this fake): a path that holds a folder, or a file with other contents, is
// a conflict, which autorename turns into "name (1).ext", "name (2).ext"…; a file with identical
// contents is left as it is and returned. Uploaded files keep their size and real content hash
// (Dropbox's: SHA-256 of each 4 MiB block's SHA-256), not their bytes.
//
// Each route is served on its own host only (get_thumbnail_batch on content.dropboxapi.com, the rest
// on api.dropboxapi.com), and its arguments are checked against the route's documented argument
// struct: an unknown field, a missing required one, a wrong type or a value out of range is
// Dropbox's 400. A few documented arguments are accepted and then refused as not part of this fake
// (shared links, png and webp thumbnails), saying so. Whether a recursive listing includes the
// folder itself isn't in Dropbox's reference; this fake includes it, and BuildTrack ignores folders.
// Every image gets one of three small stand-in pictures, whatever size is asked for.
//
// Errors are Dropbox's: 400 for a malformed call (as text), 401 `invalid_access_token` and
// `expired_access_token`, 409 with `error_summary` (`path/not_found/..`, `reset/..`), 422
// `invalid_root` carrying the account's root_info, and 429 `too_many_requests` with Retry-After.
//
// Namespaces as Dropbox documents them (https://docs.dropboxapi.com/dropbox-api/docs/team-files):
// a personal account and an older-model team member have one namespace (root = home). A team-space
// member's home is their member folder inside the team space: without the Dropbox-API-Path-Root
// header they see only that folder; with `{".tag":"root","root":<root ns>}` they see the team space,
// their member folder as one folder in it. Ids stay the same whichever root is used.
//
// It refuses (and records) any route that deletes, so a test notices one at once.
import { createHash, randomBytes } from 'node:crypto';

/** `path` is from the account's root namespace, e.g. '/Jobs/2243 Lincoln'. A file has a size (1024 unless given), a modified time, optional real `bytes` (returned by `files/download` and temporary links) and a content hash (a stand-in unless it was uploaded); `unmounted` gives it a null path, as Dropbox does for an item that isn't mounted. */
export interface FakeItem { tag: 'folder' | 'file'; id: string; path: string; size?: number; modified?: string; unmounted?: boolean; hash?: string; bytes?: Uint8Array }

export interface FakeAccount {
  account_id: string;
  name: string;
  email: string;
  team?: { id: string; name: string };
  rootNs: string;
  homeNs: string;
  /** Where the home namespace sits, seen from the root: '' when root = home, '/Dana Cole' in a team space. */
  homePath: string;
  items: FakeItem[];
}

/** One request the fake was sent. A binary body is described in `body` ("<4194304 bytes>") and measured in `bytes`. */
export interface FakeCall { url: string; route: string; headers: Record<string, string>; body: string; bytes: number }

/** What a recursive cursor remembers of one item under its folder, by path_lower. */
interface Snap { id: string; tag: 'file' | 'folder'; display: string; version: string }
/** A recursive cursor: its folder (an item id, or '' for the root), the folder as it was, and the entries still to page out before that. */
interface Feed { account: string; root: string | null; folder: string; snapshot: Map<string, Snap>; pending: unknown[]; expired: boolean }

const API = 'https://api.dropboxapi.com';
const CONTENT = 'https://content.dropboxapi.com';
/** The routes BuildTrack calls on the content host; every other route is on the API host. */
const ON_CONTENT = new Set(['files/download', 'files/get_thumbnail_batch', 'files/upload_session/start', 'files/upload_session/append_v2', 'files/upload_session/finish']);
/** Of those, the content-upload routes: arguments in Dropbox-API-Arg, bytes in the body. */
const CONTENT_UPLOAD = new Set(['files/upload_session/start', 'files/upload_session/append_v2', 'files/upload_session/finish']);
/** Content-download routes: arguments in Dropbox-API-Arg, bytes in the response body, metadata in Dropbox-API-Result. */
const CONTENT_DOWNLOAD = new Set(['files/download']);
const headerJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** "A single request should not upload more than 150 MiB" (upload_session/start, append_v2, finish); inferred for a temporary upload link. */
const CALL_MAX = 150 * 1024 * 1024;
const BLOCK = 4 * 1024 * 1024;
const WEEK = 7 * 24 * 3600 * 1000;
/** CORS on a temporary upload link, as Dropbox answered a preflight on 2026-11-28 (buildtrack-notes, dropbox-api RESULT.md, question 7). */
const LINK_CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'HEAD, GET, POST, OPTIONS, PUT', 'access-control-allow-headers': 'Content-Type' };
const AUTHORIZE = 'https://www.dropbox.com/oauth2/authorize';
const HOUR4 = 14_400;

const text = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A 409 route error, shaped as Dropbox sends it (the summary ends in dots, which clients must not match exactly). */
const routeError = (summary: string, error: unknown) => json(409, { error_summary: `${summary}/..`, error });
const notFound = () => routeError('path/not_found', { '.tag': 'path', path: { '.tag': 'not_found' } });

/** Dropbox's content hash, fed block by block as bytes arrive. */
class BlockHasher {
  private digests: Buffer[] = [];
  private carry = Buffer.alloc(0);
  size = 0;
  add(bytes: Uint8Array) {
    this.size += bytes.length;
    let data = Buffer.concat([this.carry, bytes]);
    while (data.length >= BLOCK) {
      this.digests.push(createHash('sha256').update(data.subarray(0, BLOCK)).digest());
      data = data.subarray(BLOCK);
    }
    this.carry = Buffer.from(data);
  }
  hex() {
    const all = this.carry.length ? [...this.digests, createHash('sha256').update(this.carry).digest()] : this.digests;
    return createHash('sha256').update(Buffer.concat(all)).digest('hex');
  }
}
export const fakeContentHash = (bytes: Uint8Array) => {
  const h = new BlockHasher();
  h.add(bytes);
  return h.hex();
};

const token = (prefix: string) => `${prefix}.${randomBytes(24).toString('base64url')}`;
/** A union value's tag, from either form: "jpeg" or {".tag": "jpeg"}. */
const tagOf = (v: unknown) => (typeof v === 'object' && v !== null ? String((v as { '.tag'?: unknown })['.tag']) : String(v));

// files.ThumbnailArg's enumerations (get_thumbnail_batch in Dropbox's API reference), and the
// extensions it converts
const THUMBNAIL_FORMATS = ['jpeg', 'png', 'webp'] as const;
const THUMBNAIL_SIZES = ['w32h32', 'w64h64', 'w128h128', 'w256h256', 'w480h320', 'w640h480', 'w960h640', 'w1024h768', 'w2048h1536'] as const;
const THUMBNAIL_MODES = ['strict', 'bestfit', 'fitone_bestfit', 'original'] as const;
const THUMBNAIL_TYPES = /\.(jpe?g|png|tiff?|gif|webp|ppm|bmp)$/i;

// Three small JPEGs (128×85, made with ImageMagick's plasma:fractal), one per image by its id
const PICTURES = [
  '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',
];
const picture = (id: string) => PICTURES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % PICTURES.length];

/** A one-page PDF that says its name, for temporary links to PDFs. */
function pdf(name: string): string {
  const safe = name.replace(/[()\\]/g, '').replace(/[^\x20-\x7e]/g, '?'); // ASCII, so the offsets below count bytes
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 24 Tf 72 700 Td (${safe}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** A files.CommitInfo as the fake keeps it (mode is always `add`). */
interface Commit { path: string; autorename: boolean }

export class FakeDropbox {
  readonly key = 'fake-app-key';
  readonly secret = 'fake-app-secret';
  redirectUris = ['https://app.buildtrack.run/api/dropbox/callback', 'http://localhost:5173/api/dropbox/callback'];
  accounts = new Map<string, FakeAccount>();
  calls: FakeCall[] = [];
  /** Routes that delete, if anything asked for one (it never should). */
  deleteCalls: string[] = [];
  /** Entries per list_folder page (Dropbox's `limit` is approximate); small, so paging is exercised. */
  pageSize = 2;
  /** Matches per search page, at most the request's max_results; small, so search paging is exercised. */
  searchPageSize = 3;
  /** Where temporary links point; the development harness serves them itself. */
  linkBase = 'https://ucfake.dl.dropboxusercontent.com/cd/0/get/';
  /** Where temporary upload links point (Dropbox's own host); the development harness serves them on another port, so the browser's upload is cross-origin as with Dropbox. */
  uploadBase = 'https://content.dropboxapi.com/apitul/1/';
  /** The next file written keeps (and answers with) a content hash that isn't its bytes': damaged in transit. */
  damageNext = false;
  /** Answers leave out content_hash, which Dropbox's reference marks optional. */
  omitContentHash = false;
  /** Seconds the next calls are told to wait (429 with Retry-After), one call each. */
  rateLimits: number[] = [];
  now = () => Date.now();
  /** Answers instead of Dropbox while it returns a Response: a failure a test stages (a 5xx, a plain-text 400, a token-endpoint error). */
  intercept?: (call: FakeCall, bytes: Uint8Array) => Response | undefined;

  private codes = new Map<string, { account: string; redirectUri: string; used: boolean }>();
  private refreshTokens = new Map<string, { account: string; revoked: boolean }>();
  private accessTokens = new Map<string, { refresh: string; expiresAt: number }>();
  private cursors = new Map<string, { account: string; root: string | null; parent: string; offset: number; limit: number }>();
  private searches = new Map<string, { account: string; root: string | null; matches: FakeItem[]; offset: number; size: number }>();
  private links = new Map<string, { account: string; id: string; expiresAt: number }>();
  private feeds = new Map<string, Feed>();
  /** Items removed in Dropbox, which restore() brings back with their ids. */
  private trash = new Map<string, FakeItem[]>();
  private uploadLinks = new Map<string, { account: string; root: string | null; commit: Commit; expiresAt: number; used: boolean }>();
  /** Sessions committed: a later append or finish names them as closed. */
  private finished = new Set<string>();
  private sessions = new Map<string, { account: string; offset: number; closed: boolean; concurrent: boolean; hasher: BlockHasher; expiresAt: number }>();

  add(account: FakeAccount) {
    this.accounts.set(account.account_id, account);
    return account;
  }

  // ---------- What people do in Dropbox, for tests and the development harness ----------

  private at(a: FakeAccount, path: string) {
    const item = a.items.find((i) => i.path.toLowerCase() === path.toLowerCase());
    if (!item) throw new Error(`fake Dropbox: nothing at ${path}`);
    return item;
  }
  /** Moves (or renames) the item at `from`, and everything in it, to `to` (a full path). Its id stays. */
  move(a: FakeAccount, from: string, to: string) {
    const top = this.at(a, from).path;
    for (const i of a.items) if (i.path === top || i.path.toLowerCase().startsWith(`${top.toLowerCase()}/`)) i.path = `${to}${i.path.slice(top.length)}`;
  }
  /** Renames the item at `path` in its folder. */
  rename(a: FakeAccount, path: string, name: string) {
    this.move(a, path, `${path.slice(0, path.lastIndexOf('/'))}/${name}`);
  }
  /** Removes the item at `path` and everything in it, as deleting in Dropbox does; restore() brings it back. */
  remove(a: FakeAccount, path: string) {
    const top = this.at(a, path);
    const gone = a.items.filter((i) => i === top || i.path.toLowerCase().startsWith(`${top.path.toLowerCase()}/`));
    a.items = a.items.filter((i) => !gone.includes(i));
    this.trash.set(top.id, gone);
  }
  /** Restores a removed item (by id) and what was in it, where it was, with the same ids. */
  restore(a: FakeAccount, id: string) {
    a.items.push(...(this.trash.get(id) ?? []));
    this.trash.delete(id);
  }
  /** Saves a new file over the one at `path`, as an app that writes a new file and swaps it in does: same name and folder, a new id. */
  replace(a: FakeAccount, path: string, id: string, changes: Partial<FakeItem> = {}) {
    const old = this.at(a, path);
    this.remove(a, path);
    a.items.push({ ...old, ...changes, id });
  }
  /** Every change-feed cursor expires: continuing one is 409 `reset`. */
  expireCursors() {
    for (const f of this.feeds.values()) f.expired = true;
  }

  /** The person signs in to Dropbox and allows the app: the address Dropbox sends them back to, or Dropbox's own error page. */
  authorize(url: string, accountId: string): { redirect: string } | { error: string } {
    const u = new URL(url);
    if (`${u.origin}${u.pathname}` !== AUTHORIZE) return { error: `not Dropbox's authorize address: ${u.origin}${u.pathname}` };
    const q = u.searchParams;
    if (q.get('client_id') !== this.key) return { error: 'invalid client_id' };
    if (q.get('response_type') !== 'code') return { error: 'response_type must be code' };
    const redirectUri = q.get('redirect_uri') ?? '';
    if (!this.redirectUris.includes(redirectUri)) return { error: `Invalid redirect_uri. It must exactly match one of the redirect URIs you've pre-configured for your app (including the path): ${redirectUri}` };
    if ((q.get('state') ?? '').length > 2000) return { error: 'state is longer than 2000 bytes' };
    const code = token('code');
    this.codes.set(code, { account: accountId, redirectUri: `${redirectUri}|${q.get('token_access_type') ?? 'online'}`, used: false });
    const back = new URL(redirectUri);
    back.searchParams.set('code', code);
    if (q.get('state')) back.searchParams.set('state', q.get('state')!);
    return { redirect: back.toString() };
  }

  /** The person clicks Cancel on Dropbox's page instead. */
  deny(url: string): string {
    const q = new URL(url).searchParams;
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('error', 'access_denied');
    back.searchParams.set('error_description', 'The user chose not to give your app access to their Dropbox account.');
    if (q.get('state')) back.searchParams.set('state', q.get('state')!);
    return back.toString();
  }

  /** Every access token expires now (refresh tokens keep working). */
  expireAccessTokens() {
    for (const t of this.accessTokens.values()) t.expiresAt = 0;
  }
  /** The person unlinks the app in Dropbox's settings: every token for the account stops working. */
  unlink(accountId: string) {
    for (const r of this.refreshTokens.values()) if (r.account === accountId) r.revoked = true;
  }
  /** Whether the app still has a live refresh token for this account (Dropbox's "connected apps" list). */
  linked(accountId: string) {
    return [...this.refreshTokens.values()].some((r) => r.account === accountId && !r.revoked);
  }
  /** How many grants (refresh tokens) are still live, for one account or all: Dropbox's "connected apps", counted. */
  liveGrants(accountId?: string) {
    return [...this.refreshTokens.values()].filter((r) => !r.revoked && (!accountId || r.account === accountId)).length;
  }
  /** Access tokens Dropbox has handed out, to check none ever reaches a reply. */
  issued() {
    return [...this.refreshTokens.keys(), ...this.accessTokens.keys()];
  }
  /** Temporary upload links handed out, to check none reaches a log line. */
  issuedUploadLinks() {
    return [...this.uploadLinks.keys()].map((id) => `${this.uploadBase}${id}`);
  }
  /** Upload sessions started and never finished: what Dropbox would let go after 7 days. */
  openSessions() {
    return this.sessions.size;
  }

  /** The `fetch` to give the server. */
  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const raw = init.body == null ? '' : typeof init.body === 'string' ? init.body : new Uint8Array(init.body instanceof ArrayBuffer ? init.body : await new Response(init.body).arrayBuffer());
    const body = typeof raw === 'string' ? raw : `<${raw.length} bytes>`;
    const bytes = typeof raw === 'string' ? new Uint8Array(Buffer.from(raw)) : raw;
    if (url.startsWith(this.uploadBase)) {
      this.calls.push({ url: `${this.uploadBase}<link>`, route: 'temporary upload link', headers, body, bytes: bytes.length });
      return this.upload(url, init.method ?? 'GET', headers, bytes);
    }
    const host = url.startsWith(`${CONTENT}/2/`) ? CONTENT : API;
    const route = url.startsWith(`${host}/2/`) ? url.slice(`${host}/2/`.length) : url.replace(API, '');
    const call = { url, route, headers, body, bytes: bytes.length };
    this.calls.push(call);
    const staged = this.intercept?.(call, bytes);
    if (staged) return staged;
    if (/delete/.test(route)) {
      this.deleteCalls.push(route);
      return text(400, `Error in call to API function "${route}": BuildTrack's fake Dropbox refuses deletes.`);
    }
    if (init.method !== 'POST') return text(405, 'Dropbox API calls are POST.');
    if (url === `${API}/oauth2/token`) return this.tokenEndpoint(headers, body);
    if (!url.startsWith(`${host}/2/`)) return text(404, 'Not found');
    if (ON_CONTENT.has(route) !== (host === CONTENT)) return text(400, `Unknown API function: "${route}"`);

    // RPC routes: JSON in, JSON out. No arguments: no body (or `null`) and no Content-Type.
    // Content-upload routes: JSON in Dropbox-API-Arg, bytes in the body.
    // Content-download routes: JSON in Dropbox-API-Arg, bytes in the response, metadata in Dropbox-API-Result.
    let args: Record<string, unknown> | null = null;
    if (CONTENT_UPLOAD.has(route) || CONTENT_DOWNLOAD.has(route)) {
      if (CONTENT_UPLOAD.has(route) && !/^(application\/octet-stream|text\/plain; charset=dropbox-cors-hack)/.test(headers['content-type'] ?? '')) {
        return text(400, `Error in call to API function "${route}": Bad HTTP "Content-Type" header: "${headers['content-type'] ?? ''}".  Expecting one of "application/octet-stream", "text/plain; charset=dropbox-cors-hack".`);
      }
      const arg = headers['dropbox-api-arg'];
      if (arg === undefined) return text(400, `Error in call to API function "${route}": Must provide HTTP header "Dropbox-API-Arg" or URL parameter "arg".`);
      if (/[^\x20-\x7e]/.test(arg)) return text(400, `Error in call to API function "${route}": HTTP header "Dropbox-API-Arg": could not decode input as JSON`);
      try {
        args = JSON.parse(arg) as Record<string, unknown> | null;
      } catch {
        return text(400, `Error in call to API function "${route}": HTTP header "Dropbox-API-Arg": could not decode input as JSON`);
      }
    } else if (body) {
      if (!(headers['content-type'] ?? '').startsWith('application/json')) {
        return text(400, `Error in call to API function "${route}": Bad HTTP "Content-Type" header: "${headers['content-type'] ?? ''}".  Expecting one of "application/json", "application/json; charset=utf-8", "text/plain; charset=dropbox-cors-hack".`);
      }
      try {
        args = JSON.parse(body) as Record<string, unknown> | null;
      } catch {
        return text(400, `Error in call to API function "${route}": request body: could not decode input as JSON`);
      }
    }

    const auth = this.bearer(headers);
    if ('error' in auth) return auth.error;
    if (route === 'auth/token/revoke') {
      this.refreshTokens.get(auth.refresh)!.revoked = true;
      return json(200, null);
    }
    const limited = this.rateLimits.shift();
    if (limited !== undefined) return json(429, { error_summary: 'too_many_requests/..', error: { reason: { '.tag': 'too_many_requests' }, retry_after: limited } }, { 'retry-after': String(limited) });

    const account = this.accounts.get(auth.account)!;
    const root = this.pathRoot(headers, account);
    if (root instanceof Response) return root;

    switch (route) {
      case 'users/get_current_account':
        return json(200, this.fullAccount(account));
      case 'files/get_metadata': {
        const bad = this.badArgs(route, args, { path: 'string', include_media_info: 'boolean', include_deleted: 'boolean', include_has_explicit_shared_members: 'boolean', include_property_groups: 'object' }, ['path']);
        if (bad) return bad;
        const path = String(args?.path ?? '');
        if (path === '') return text(400, 'Error in call to API function "files/get_metadata": request body: path: The root folder is unsupported.');
        const item = this.find(account, root, path);
        return item ? json(200, this.metadata(account, root, item)) : notFound();
      }
      case 'files/list_folder': {
        const bad = this.badArgs(route, args, { path: 'string', recursive: 'boolean', include_media_info: 'boolean', include_deleted: 'boolean', include_has_explicit_shared_members: 'boolean', include_mounted_folders: 'boolean', include_non_downloadable_files: 'boolean', include_restorable_info: 'boolean', include_property_groups: 'object', shared_link: 'object', limit: 'number' }, ['path']);
        if (bad) return bad;
        const limit = args?.limit === undefined ? 2000 : Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 2000) return text(400, `Error in call to API function "${route}": request body: limit: ${args?.limit} is not within range [1, 2000]`);
        const path = String(args?.path ?? '');
        if (args?.shared_link) return text(400, 'shared links are valid at Dropbox, and not part of this fake');
        if (args?.recursive) {
          const feed = this.startFeed(account, root, path);
          if (feed instanceof Response) return feed;
          feed.pending = this.listing(account, root, feed);
          return json(200, this.feedPage(feed, limit));
        }
        let parent = '';
        if (path !== '') {
          const item = this.find(account, root, path);
          if (!item) return notFound();
          if (item.tag !== 'folder') return routeError('path/not_folder', { '.tag': 'path', path: { '.tag': 'not_folder' } });
          parent = item.path;
        } else parent = root ? '' : account.homePath;
        return json(200, this.page(account, root, parent, 0, limit));
      }
      case 'files/list_folder/get_latest_cursor': {
        const bad = this.badArgs(route, args, { path: 'string', recursive: 'boolean', include_media_info: 'boolean', include_deleted: 'boolean', include_has_explicit_shared_members: 'boolean', include_mounted_folders: 'boolean', include_non_downloadable_files: 'boolean', include_restorable_info: 'boolean', include_property_groups: 'object', shared_link: 'object', limit: 'number' }, ['path']);
        if (bad) return bad;
        if (!args?.recursive || args?.shared_link) return text(400, 'BuildTrack asks for recursive cursors only; other cursors are valid at Dropbox, and not part of this fake');
        const feed = this.startFeed(account, root, String(args.path));
        if (feed instanceof Response) return feed;
        return json(200, { cursor: this.keepFeed(feed) });
      }
      case 'files/list_folder/continue': {
        const bad = this.badArgs(route, args, { cursor: 'string' }, ['cursor']);
        if (bad) return bad;
        const held = this.feeds.get(String(args?.cursor ?? ''));
        if (held) {
          if (held.account !== account.account_id || held.expired) return routeError('reset', { '.tag': 'reset' });
          const feed = { ...held, pending: [...held.pending] }; // a cursor answers the same each time it is used
          if (!feed.pending.length) {
            const now = this.state(account, feed.root, feed.folder);
            if (!now) return notFound();
            feed.pending = this.changes(feed.snapshot, now, account, feed.root);
            feed.snapshot = now;
          }
          return json(200, this.feedPage(feed, 2000));
        }
        const c = this.cursors.get(String(args?.cursor ?? ''));
        if (!c || c.account !== account.account_id) return routeError('reset', { '.tag': 'reset' });
        return json(200, this.page(account, c.root, c.parent, c.offset, c.limit));
      }
      case 'files/search_v2': {
        const bad = this.badArgs(route, args, { query: 'string', options: 'object', match_field_options: 'object', include_highlights: 'boolean' }, ['query']);
        if (bad) return bad;
        const options = (args?.options ?? {}) as Record<string, unknown>;
        const badOptions = this.badArgs(`${route} options`, options, { path: 'string', max_results: 'number', order_by: 'union', file_status: 'union', filename_only: 'boolean', file_extensions: 'object', file_categories: 'object', account_id: 'string' }, []);
        if (badOptions) return badOptions;
        const query = String(args!.query);
        if (query.length > 1000) return text(400, `Error in call to API function "${route}": request body: query: '${query.slice(0, 20)}…' must be at most 1000 characters`);
        const max = options.max_results === undefined ? 100 : Number(options.max_results);
        if (!Number.isInteger(max) || max < 1 || max > 1000) return text(400, `Error in call to API function "${route}": request body: options.max_results: ${options.max_results} is not within range [1, 1000]`);
        let under = '';
        if (options.path !== undefined && options.path !== '') {
          const scope = this.find(account, root, String(options.path));
          if (!scope) return notFound();
          under = scope.path;
        } else if (!root) under = account.homePath;
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const matches = account.items.filter((i) => {
          const seenPath = this.seen(account, root, i);
          const name = i.path.split('/').pop()!.toLowerCase();
          return seenPath !== undefined && !i.unmounted && i.path.toLowerCase().startsWith(`${under.toLowerCase()}/`) && words.every((w) => name.includes(w));
        });
        return json(200, this.searchPage(account, root, matches, 0, Math.min(max, this.searchPageSize)));
      }
      case 'files/search/continue_v2': {
        const bad = this.badArgs(route, args, { cursor: 'string' }, ['cursor']);
        if (bad) return bad;
        const c = this.searches.get(String(args?.cursor ?? ''));
        if (!c || c.account !== account.account_id) return routeError('invalid_argument', { '.tag': 'invalid_argument', invalid_argument: 'cursor is not valid' });
        return json(200, this.searchPage(account, c.root, c.matches, c.offset, c.size));
      }
      case 'files/get_thumbnail_batch': {
        const bad = this.badArgs(route, args, { entries: 'object' }, ['entries']);
        if (bad) return bad;
        const entries = args!.entries;
        if (!Array.isArray(entries)) return text(400, `Error in call to API function "${route}": request body: entries: expected list, got ${typeof entries}`);
        if (entries.length > 25) return routeError('too_many_files', { '.tag': 'too_many_files' });
        const results = [];
        for (const [n, raw] of entries.entries()) {
          const e = (raw ?? {}) as Record<string, unknown>;
          const badEntry = this.badArgs(`${route} entries[${n}]`, e, { path: 'string', format: 'union', size: 'union', mode: 'union', exclude_media_info: 'boolean' }, ['path']);
          if (badEntry) return badEntry;
          for (const [field, allowed] of [['format', THUMBNAIL_FORMATS], ['size', THUMBNAIL_SIZES], ['mode', THUMBNAIL_MODES]] as const) {
            if (e[field] !== undefined && !(allowed as readonly string[]).includes(tagOf(e[field]))) return text(400, `Error in call to API function "${route}": request body: entries[${n}].${field}: unknown tag '${tagOf(e[field])}'`);
          }
          if (e.format !== undefined && tagOf(e.format) !== 'jpeg') return text(400, `Error in call to API function "${route}": png and webp are valid at Dropbox; this fake makes only jpeg thumbnails`);
          const item = this.find(account, root, String(e.path));
          if (!item) results.push({ '.tag': 'failure', failure: { '.tag': 'path', path: { '.tag': 'not_found' } } });
          else if (item.tag !== 'file') results.push({ '.tag': 'failure', failure: { '.tag': 'path', path: { '.tag': 'not_file' } } });
          else if (!THUMBNAIL_TYPES.test(item.path)) results.push({ '.tag': 'failure', failure: { '.tag': 'unsupported_extension' } });
          else if ((item.size ?? 1024) >= 20 * 1024 * 1024) results.push({ '.tag': 'failure', failure: { '.tag': 'unsupported_image' } });
          else results.push({ '.tag': 'success', metadata: this.fileMetadata(account, root, item), thumbnail: picture(item.id) });
        }
        return json(200, { entries: results });
      }
      case 'files/download': {
        const bad = this.badArgs(route, args, { path: 'string' }, ['path']);
        if (bad) return bad;
        const item = this.find(account, root, String(args!.path));
        if (!item) return notFound();
        if (item.tag !== 'file') return routeError('path/not_file', { '.tag': 'path', path: { '.tag': 'not_file' } });
        const meta = this.fileMetadata(account, root, item);
        return new Response(this.itemBytes(item), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream', 'dropbox-api-result': headerJson(meta) },
        });
      }
      case 'files/get_temporary_link': {
        const bad = this.badArgs(route, args, { path: 'string' }, ['path']);
        if (bad) return bad;
        const item = this.find(account, root, String(args!.path));
        if (!item) return notFound();
        if (item.tag !== 'file') return routeError('path/not_file', { '.tag': 'path', path: { '.tag': 'not_file' } });
        const id = randomBytes(18).toString('base64url');
        this.links.set(id, { account: account.account_id, id: item.id, expiresAt: this.now() + HOUR4 * 1000 });
        return json(200, { metadata: this.fileMetadata(account, root, item), link: `${this.linkBase}${id}/file` });
      }
      case 'files/get_temporary_upload_link': {
        const bad = this.badArgs(route, args, { commit_info: 'object', duration: 'number' }, ['commit_info']);
        if (bad) return bad;
        const commit = this.commitArg(route, args!.commit_info);
        if (commit instanceof Response) return commit;
        const duration = args!.duration === undefined ? HOUR4 : Number(args!.duration);
        if (!(duration >= 60 && duration <= HOUR4)) return text(400, `Error in call to API function "${route}": request body: duration: ${args!.duration} is not within range [60.0, 14400.0]`);
        const id = randomBytes(12).toString('base64url');
        this.uploadLinks.set(id, { account: account.account_id, root, commit, expiresAt: this.now() + duration * 1000, used: false });
        return json(200, { link: `${this.uploadBase}${id}` });
      }
      case 'files/upload_session/start': {
        const bad = this.badArgs(route, args, { close: 'boolean', content_hash: 'string', session_type: 'union' }, []);
        if (bad) return bad;
        const concurrent = args?.session_type !== undefined && tagOf(args.session_type) === 'concurrent';
        if (concurrent && bytes.length) return routeError('concurrent_session_data_not_allowed', { '.tag': 'concurrent_session_data_not_allowed' });
        if (concurrent && args?.close) return routeError('concurrent_session_close_not_allowed', { '.tag': 'concurrent_session_close_not_allowed' });
        if (bytes.length > CALL_MAX) return routeError('payload_too_large', { '.tag': 'payload_too_large' });
        if (typeof args?.content_hash === 'string' && args.content_hash !== fakeContentHash(bytes)) return routeError('content_hash_mismatch', { '.tag': 'content_hash_mismatch' });
        const hasher = new BlockHasher();
        hasher.add(bytes);
        const id = `pid_upload_session:${randomBytes(24).toString('base64url')}`;
        this.sessions.set(id, { account: account.account_id, offset: bytes.length, closed: !!args?.close, concurrent, hasher, expiresAt: this.now() + WEEK });
        return json(200, { session_id: id });
      }
      case 'files/upload_session/append_v2': {
        const bad = this.badArgs(route, args, { cursor: 'object', close: 'boolean', content_hash: 'string' }, ['cursor']);
        if (bad) return bad;
        const found = this.sessionAt(route, account, args!.cursor);
        if (found instanceof Response) return found;
        const { session, offset } = found;
        if (session.closed) return routeError('closed', { '.tag': 'closed' });
        if (bytes.length > CALL_MAX) return routeError('payload_too_large', { '.tag': 'payload_too_large' });
        if (offset !== session.offset) return routeError('incorrect_offset', { '.tag': 'incorrect_offset', correct_offset: session.offset });
        if (session.concurrent && !args!.close && bytes.length % BLOCK) return routeError('concurrent_session_invalid_data_size', { '.tag': 'concurrent_session_invalid_data_size' });
        if (typeof args!.content_hash === 'string' && args!.content_hash !== fakeContentHash(bytes)) return routeError('content_hash_mismatch', { '.tag': 'content_hash_mismatch' });
        session.hasher.add(bytes);
        session.offset += bytes.length;
        session.closed = !!args!.close;
        return json(200, null);
      }
      case 'files/upload_session/finish': {
        const bad = this.badArgs(route, args, { cursor: 'object', commit: 'object', content_hash: 'string' }, ['cursor', 'commit']);
        if (bad) return bad;
        const commit = this.commitArg(route, args!.commit);
        if (commit instanceof Response) return commit;
        const found = this.sessionAt(route, account, args!.cursor, 'lookup_failed');
        if (found instanceof Response) return found;
        const { session, offset } = found;
        if (session.concurrent && bytes.length) return routeError('concurrent_session_data_not_allowed', { '.tag': 'concurrent_session_data_not_allowed' });
        if (offset !== session.offset) return routeError('lookup_failed/incorrect_offset', { '.tag': 'lookup_failed', lookup_failed: { '.tag': 'incorrect_offset', correct_offset: session.offset } });
        if (bytes.length > CALL_MAX) return routeError('payload_too_large', { '.tag': 'payload_too_large' });
        if (typeof args!.content_hash === 'string' && args!.content_hash !== fakeContentHash(bytes)) return routeError('content_hash_mismatch', { '.tag': 'content_hash_mismatch' });
        session.hasher.add(bytes);
        const written = this.write(account, root, commit, session.hasher.size, session.hasher.hex());
        if (written instanceof Response) return written;
        const id = String((args!.cursor as Record<string, unknown>).session_id);
        this.sessions.delete(id);
        this.finished.add(id);
        return json(200, this.fileMetadata(account, root, written));
      }
      case 'files/create_folder_v2': {
        const bad = this.badArgs(route, args, { path: 'string', autorename: 'boolean' }, ['path']);
        if (bad) return bad;
        const path = String(args!.path);
        if (!path.startsWith('/') && !/^ns:\d+/.test(path)) return text(400, `Error in call to API function "${route}": request body: path: '${path}' did not match pattern '(/(.|[\\r\\n])*)|(ns:[0-9]+(/.*)?)'`);
        const made = this.place(account, root, path, !!args!.autorename, (taken) => (taken ? 'conflict' : 'free'));
        if (made instanceof Response) return made;
        const item: FakeItem = { tag: 'folder', id: `id:${randomBytes(9).toString('base64url')}`, path: made };
        account.items.push(item);
        const seen = this.seen(account, root, item)!;
        return json(200, { metadata: { name: seen.split('/').pop()!, id: item.id, path_lower: seen.toLowerCase(), path_display: seen } });
      }
      default:
        return text(400, `Unknown API function: "${route}"`);
    }
  };

  /**
   * A temporary upload link, used (get_temporary_upload_link in Dropbox's reference): POST with
   * Content-Type application/octet-stream or text/plain; 409 "Temporary upload link is invalid."
   * for a link it never made, or a commit that fails; 410 once consumed or expired; 200 with
   * {"content-hash": …}. The preflight and every answer allow any origin. Larger than 150 MiB is a
   * 409 here: that the link shares files/upload's limit is the plan's inference, not documented.
   */
  private upload(url: string, method: string, headers: Record<string, string>, bytes: Uint8Array): Response {
    const answer = (status: number, body: string, type = 'text/plain; charset=utf-8') => new Response(body, { status, headers: { 'content-type': type, ...LINK_CORS } });
    if (method === 'OPTIONS') return new Response(null, { status: 200, headers: LINK_CORS });
    if (method !== 'POST') return answer(405, 'Method Not Allowed');
    if (!/^(application\/octet-stream|text\/plain)/.test(headers['content-type'] ?? '')) return answer(400, 'Content-Type must be application/octet-stream or text/plain.');
    const held = this.uploadLinks.get(url.slice(this.uploadBase.length).split(/[/?#]/)[0]);
    if (!held) return answer(409, 'Temporary upload link is invalid.');
    if (held.used) return answer(410, 'Temporary upload link has been recently consumed.');
    if (held.expiresAt <= this.now()) return answer(410, 'Temporary upload link has expired.');
    held.used = true;
    if (bytes.length > CALL_MAX) return answer(409, 'Temporary upload link failed.');
    const account = this.accounts.get(held.account)!;
    const hash = fakeContentHash(bytes);
    const written = this.write(account, held.root, held.commit, bytes.length, hash);
    if (written instanceof Response) return answer(409, 'Temporary upload link failed.');
    return answer(200, JSON.stringify({ 'content-hash': written.hash ?? hash }), 'application/json');
  }

  /** A files.CommitInfo argument, checked: path (required), mode `add` (others valid at Dropbox, not here), autorename and the rest. */
  private commitArg(route: string, raw: unknown): Commit | Response {
    const c = (raw ?? {}) as Record<string, unknown>;
    const bad = this.badArgs(`${route} commit`, c, { path: 'string', mode: 'union', autorename: 'boolean', client_modified: 'string', mute: 'boolean', property_groups: 'object', strict_conflict: 'boolean' }, ['path']);
    if (bad) return bad;
    const mode = c.mode === undefined || c.mode === null ? 'add' : tagOf(c.mode);
    if (!['add', 'overwrite', 'update'].includes(mode)) return text(400, `Error in call to API function "${route}": commit.mode: unknown tag '${mode}'`);
    if (mode !== 'add') return text(400, `Error in call to API function "${route}": mode ${mode} is valid at Dropbox, and not part of this fake (BuildTrack only adds)`);
    return { path: String(c.path), autorename: c.autorename === true };
  }

  /** The session an UploadSessionCursor names, or Dropbox's error: not_found when it is unknown, another account's, or over 7 days old. */
  private sessionAt(route: string, a: FakeAccount, raw: unknown, wrap?: 'lookup_failed') {
    const cursor = (raw ?? {}) as Record<string, unknown>;
    const bad = this.badArgs(`${route} cursor`, cursor, { session_id: 'string', offset: 'number' }, ['session_id', 'offset']);
    if (bad) return bad;
    if (this.finished.has(String(cursor.session_id))) {
      // Dropbox doesn't document the answer for a session already committed; UploadSessionLookupError.closed is its nearest ("already been closed (i.e. committed)")
      return wrap ? routeError('lookup_failed/closed', { '.tag': 'lookup_failed', lookup_failed: { '.tag': 'closed' } }) : routeError('closed', { '.tag': 'closed' });
    }
    const session = this.sessions.get(String(cursor.session_id));
    if (!session || session.account !== a.account_id || session.expiresAt <= this.now()) {
      return wrap ? routeError('lookup_failed/not_found', { '.tag': 'lookup_failed', lookup_failed: { '.tag': 'not_found' } }) : routeError('not_found', { '.tag': 'not_found' });
    }
    return { session, offset: Number(cursor.offset) };
  }

  /**
   * Where a new item at `path` goes, as an absolute path from the root namespace, creating missing
   * parent folders: or Dropbox's path error. `taken(existing)` says whether the item already at a
   * candidate path is a conflict ('conflict'), the answer itself ('same'), or nothing ('free').
   */
  private place(a: FakeAccount, root: string | null, path: string, autorename: boolean, taken: (existing: FakeItem | undefined) => 'conflict' | 'same' | 'free'): string | Response {
    const segments = path.split('/').slice(1);
    if (!path.startsWith('/') || /[/\s]$/.test(path) || segments.some((x) => x === '' || x === '.' || x === '..')) return routeError('path/malformed_path', { '.tag': 'path', path: { '.tag': 'malformed_path' } });
    // eslint-disable-next-line no-control-regex
    if (segments.some((x) => /[\\\u0000-\u001f]/.test(x))) return routeError('path/disallowed_name', { '.tag': 'path', path: { '.tag': 'disallowed_name' } });
    const base = root ? '' : a.homePath;
    const at = (p: string) => a.items.find((i) => i.path.toLowerCase() === p.toLowerCase());
    let parent = base;
    for (const seg of segments.slice(0, -1)) {
      parent = `${parent}/${seg}`;
      const there = at(parent);
      if (there?.tag === 'file') return routeError('path/conflict/file_ancestor', { '.tag': 'path', path: { '.tag': 'conflict', conflict: { '.tag': 'file_ancestor' } } });
      if (!there) a.items.push({ tag: 'folder', id: `id:${randomBytes(9).toString('base64url')}`, path: parent });
    }
    const name = segments[segments.length - 1];
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let n = 0; ; n++) {
      const candidate = `${parent}/${n ? `${stem} (${n})${ext}` : name}`;
      const existing = at(candidate);
      const verdict = taken(existing);
      if (verdict === 'free') return candidate;
      if (verdict === 'same') return candidate;
      if (!autorename) {
        const what = existing!.tag === 'folder' ? 'folder' : 'file';
        return routeError(`path/conflict/${what}`, { '.tag': 'path', path: { '.tag': 'conflict', conflict: { '.tag': what } } });
      }
    }
  }

  /** Writes a file of `size` bytes with content hash `hash` by mode `add`: the item now at the path (an identical file already there is left as it is). */
  private write(a: FakeAccount, root: string | null, commit: Commit, size: number, sent: string): FakeItem | Response {
    const hash = this.damageNext ? `dead${sent.slice(4)}` : sent;
    this.damageNext = false;
    const placed = this.place(a, root, commit.path, commit.autorename, (e) => (!e ? 'free' : e.tag === 'file' && e.hash === hash ? 'same' : 'conflict'));
    if (placed instanceof Response) return placed;
    const same = a.items.find((i) => i.path.toLowerCase() === placed.toLowerCase());
    if (same) return same;
    const item: FakeItem = { tag: 'file', id: `id:${randomBytes(9).toString('base64url')}`, path: placed, size, hash, modified: new Date(this.now()).toISOString().replace(/\.\d+Z$/, 'Z') };
    a.items.push(item);
    return item;
  }

  private tokenEndpoint(headers: Record<string, string>, body: string): Response {
    if (!(headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) return json(400, { error: 'invalid_request', error_description: 'expected a form body' });
    const form = new URLSearchParams(body);
    const basic = headers.authorization?.match(/^Basic (.+)$/)?.[1];
    const [id, secret] = basic ? Buffer.from(basic, 'base64').toString().split(':') : [form.get('client_id'), form.get('client_secret')];
    if (id !== this.key || secret !== this.secret) return json(400, { error: 'invalid_client', error_description: 'Invalid client_id or client_secret' });
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const code = this.codes.get(form.get('code') ?? '');
      if (!code || code.used) return json(400, { error: 'invalid_grant', error_description: 'code doesn\'t exist or has expired' });
      const [redirectUri, access] = code.redirectUri.split('|');
      if (form.get('redirect_uri') !== redirectUri) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
      code.used = true;
      const refresh = token('refresh');
      this.refreshTokens.set(refresh, { account: code.account, revoked: false });
      const at = this.mint(refresh);
      return json(200, {
        access_token: at, token_type: 'bearer', expires_in: HOUR4,
        scope: 'account_info.read files.content.read files.content.write files.metadata.read files.metadata.write sharing.read',
        uid: code.account.replace(/\D/g, '') || '1', account_id: code.account,
        ...(access === 'offline' ? { refresh_token: refresh } : {}),
      });
    }
    if (grant === 'refresh_token') {
      const r = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!r || r.revoked) return json(400, { error: 'invalid_grant', error_description: 'refresh token is invalid or revoked' });
      return json(200, { access_token: this.mint(form.get('refresh_token')!), token_type: 'bearer', expires_in: HOUR4 });
    }
    return json(400, { error: 'unsupported_grant_type', error_description: `grant_type ${grant}` });
  }

  private mint(refresh: string) {
    const at = token('sl.access');
    this.accessTokens.set(at, { refresh, expiresAt: this.now() + HOUR4 * 1000 });
    return at;
  }

  private bearer(headers: Record<string, string>): { account: string; refresh: string } | { error: Response } {
    const at = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const held = at ? this.accessTokens.get(at) : undefined;
    const r = held ? this.refreshTokens.get(held.refresh) : undefined;
    if (!held || !r || r.revoked) return { error: json(401, { error_summary: 'invalid_access_token/..', error: { '.tag': 'invalid_access_token' } }) };
    if (held.expiresAt <= this.now()) return { error: json(401, { error_summary: 'expired_access_token/..', error: { '.tag': 'expired_access_token' } }) };
    return { account: r.account, refresh: held.refresh };
  }

  /** The root a call uses: the account's root namespace (with the header), or null for its home. */
  private pathRoot(headers: Record<string, string>, a: FakeAccount): string | null | Response {
    const raw = headers['dropbox-api-path-root'];
    if (!raw) return a.rootNs === a.homeNs ? a.rootNs : null;
    let h: { '.tag'?: string; root?: string; namespace_id?: string };
    try {
      h = JSON.parse(raw);
    } catch {
      return text(400, 'Error in call to API function: Invalid value in HTTP header "Dropbox-API-Path-Root"');
    }
    // the three modes of Dropbox's path-root header: home (as with no header), root, and namespace_id
    if (h['.tag'] === 'home') return a.rootNs === a.homeNs ? a.rootNs : null;
    if (h['.tag'] === 'namespace_id') {
      if (h.namespace_id === a.rootNs) return a.rootNs;
      if (h.namespace_id === a.homeNs) return a.rootNs === a.homeNs ? a.rootNs : null;
      return json(422, { error_summary: 'no_permission/..', error: { '.tag': 'no_permission' } });
    }
    if (h['.tag'] !== 'root' || h.root !== a.rootNs) {
      return json(422, { error_summary: 'invalid_root/..', error: { '.tag': 'invalid_root', invalid_root: this.rootInfo(a) } });
    }
    return a.rootNs;
  }

  private rootInfo(a: FakeAccount) {
    return a.rootNs === a.homeNs
      ? { '.tag': 'user', root_namespace_id: a.rootNs, home_namespace_id: a.homeNs }
      : { '.tag': 'team', root_namespace_id: a.rootNs, home_namespace_id: a.homeNs, home_path: a.homePath };
  }

  private fullAccount(a: FakeAccount) {
    const [given, ...rest] = a.name.split(' ');
    return {
      account_id: a.account_id,
      name: { given_name: given, surname: rest.join(' '), familiar_name: given, display_name: a.name, abbreviated_name: a.name.split(' ').map((w) => w[0]).join('') },
      email: a.email, email_verified: true, disabled: false, locale: 'en', referral_link: 'https://db.tt/fake', is_paired: false,
      account_type: { '.tag': a.team ? 'business' : 'basic' },
      root_info: this.rootInfo(a),
      country: 'US',
      ...(a.team ? { team: { id: a.team.id, name: a.team.name, sharing_policies: {}, office_addin_policy: { '.tag': 'disabled' } }, team_member_id: `dbmid:${a.account_id}` } : {}),
    };
  }

  /** An item's path as this root sees it, or undefined when it's outside what the root shows. */
  private seen(a: FakeAccount, root: string | null, item: FakeItem): string | undefined {
    if (root) return item.path;
    const p = item.path.toLowerCase();
    const home = a.homePath.toLowerCase();
    if (!home) return item.path;
    return p.startsWith(`${home}/`) ? item.path.slice(a.homePath.length) : undefined;
  }

  private find(a: FakeAccount, root: string | null, path: string): FakeItem | undefined {
    if (path.startsWith('id:')) return a.items.find((i) => i.id === path && this.seen(a, root, i) !== undefined);
    return a.items.find((i) => this.seen(a, root, i)?.toLowerCase() === path.toLowerCase());
  }

  /** files.Metadata: tagged, as get_metadata, list_folder and search return it. */
  private metadata(a: FakeAccount, root: string | null, i: FakeItem) {
    if (i.tag === 'file') return { '.tag': 'file', ...this.fileMetadata(a, root, i) };
    const path = this.seen(a, root, i)!;
    return { '.tag': 'folder', name: path.split('/').pop()!, id: i.id, path_lower: i.unmounted ? null : path.toLowerCase(), path_display: i.unmounted ? null : path };
  }

  /** files.FileMetadata: untagged, as get_temporary_link, get_thumbnail_batch and download return it. */
  private fileMetadata(a: FakeAccount, root: string | null, i: FakeItem) {
    const path = this.seen(a, root, i)!;
    const modified = i.modified ?? '2026-11-01T00:00:00Z';
    return {
      name: path.split('/').pop()!, id: i.id, client_modified: modified, server_modified: modified, rev: '0123456789abcdef', size: i.size ?? i.bytes?.length ?? 1024,
      path_lower: i.unmounted ? null : path.toLowerCase(), path_display: i.unmounted ? null : path, is_downloadable: true, ...(this.omitContentHash ? {} : { content_hash: i.hash ?? '0'.repeat(64) }),
    };
  }

  /** A file's bytes: its stored `bytes` when given, else a stand-in JPEG, PDF or text matching its name. */
  private itemBytes(item: FakeItem): Uint8Array<ArrayBuffer> {
    if (item.bytes) return new Uint8Array(item.bytes);
    const name = item.path.split('/').pop()!;
    if (THUMBNAIL_TYPES.test(name)) return new Uint8Array(Buffer.from(picture(item.id), 'base64'));
    if (/\.pdf$/i.test(name)) return new Uint8Array(Buffer.from(pdf(name)));
    return new Uint8Array(Buffer.from(`${name}: a stand-in for the file's bytes.`));
  }

  /** Answers a temporary link (as Dropbox's download host does): the file's bytes, or 410 once it has expired. */
  content(url: string): Response {
    const id = url.startsWith(this.linkBase) ? url.slice(this.linkBase.length).split('/')[0] : '';
    const held = this.links.get(id);
    const item = held && this.accounts.get(held.account)?.items.find((i) => i.id === held.id);
    if (!held || !item) return text(404, 'Not found');
    if (held.expiresAt <= this.now()) return text(410, 'Gone');
    const name = item.path.split('/').pop()!;
    if (item.bytes) return new Response(new Uint8Array(item.bytes), { headers: { 'content-type': 'application/octet-stream' } });
    if (THUMBNAIL_TYPES.test(name)) return new Response(new Uint8Array(Buffer.from(picture(item.id), 'base64')).buffer, { headers: { 'content-type': 'image/jpeg' } });
    if (/\.pdf$/i.test(name)) return new Response(pdf(name), { headers: { 'content-type': 'application/pdf' } });
    return text(200, `${name}: a stand-in for the file's bytes.`);
  }

  /** A 400 when `args` has a field the route doesn't take, lacks a required one, or has one of the wrong JSON type. */
  private badArgs(route: string, args: Record<string, unknown> | null, fields: Record<string, 'string' | 'boolean' | 'number' | 'object' | 'union'>, required: string[]): Response | undefined {
    const given = args ?? {};
    for (const r of required) if (given[r] === undefined) return text(400, `Error in call to API function "${route}": request body: missing required field '${r}'`);
    for (const [k, v] of Object.entries(given)) {
      if (!(k in fields)) return text(400, `Error in call to API function "${route}": request body: unknown field '${k}'`);
      // a union member with no value is sent either as its tag ("jpeg") or as {".tag": "jpeg"} (Dropbox's request and response formats)
      const ok = fields[k] === 'union' ? typeof v === 'string' || (typeof v === 'object' && v !== null && typeof (v as { '.tag'?: unknown })['.tag'] === 'string') : typeof v === fields[k];
      if (v !== null && !ok) return text(400, `Error in call to API function "${route}": request body: ${k}: expected ${fields[k]}, got ${typeof v}`);
    }
    return undefined;
  }

  /** One page of search matches, shaped as files.SearchV2Result. */
  private searchPage(a: FakeAccount, root: string | null, matches: FakeItem[], offset: number, size: number) {
    const page = matches.slice(offset, offset + size);
    const has_more = offset + size < matches.length;
    let cursor: string | null = null;
    if (has_more) {
      cursor = token('search');
      this.searches.set(cursor, { account: a.account_id, root, matches, offset: offset + size, size });
    }
    return { matches: page.map((i) => ({ metadata: { '.tag': 'metadata', metadata: this.metadata(a, root, i) }, match_type: { '.tag': 'filename' } })), has_more, cursor };
  }

  // ---------- The change feed ----------

  /** A recursive cursor on the folder at `path` (by path or id; '' is the root), remembering it as it is now. */
  private startFeed(a: FakeAccount, root: string | null, path: string): Feed | Response {
    let folder = '';
    if (path !== '') {
      const item = this.find(a, root, path);
      if (!item) return notFound();
      if (item.tag !== 'folder') return routeError('path/not_folder', { '.tag': 'path', path: { '.tag': 'not_folder' } });
      folder = item.id;
    }
    return { account: a.account_id, root, folder, snapshot: this.state(a, root, folder)!, pending: [], expired: false };
  }

  private keepFeed(feed: Feed): string {
    const cursor = token('cursor');
    this.feeds.set(cursor, { ...feed, pending: [...feed.pending] });
    return cursor;
  }

  /** The folder (by id, '' for the root) and everything under it as this root sees it, by path_lower; undefined when the folder is gone. */
  private state(a: FakeAccount, root: string | null, folder: string): Map<string, Snap> | undefined {
    let top = root ? '' : a.homePath;
    if (folder) {
      const item = a.items.find((i) => i.id === folder && this.seen(a, root, i) !== undefined);
      if (!item) return undefined;
      top = item.path;
    }
    const out = new Map<string, Snap>();
    for (const i of a.items) {
      const p = i.path.toLowerCase();
      if (i.unmounted || !(p === top.toLowerCase() || p.startsWith(`${top.toLowerCase()}/`))) continue;
      const seenPath = this.seen(a, root, i);
      if (seenPath === undefined || seenPath === '') continue;
      out.set(seenPath.toLowerCase(), { id: i.id, tag: i.tag, display: seenPath, version: `${i.size ?? 1024}|${i.modified ?? ''}` });
    }
    return out;
  }

  private itemBy(a: FakeAccount, id: string) {
    return a.items.find((i) => i.id === id)!;
  }

  /** Every entry of a recursive listing: the folder and everything under it, parents before children. */
  private listing(a: FakeAccount, root: string | null, feed: Feed): unknown[] {
    return [...feed.snapshot.keys()].sort().map((p) => this.metadata(a, root, this.itemBy(a, feed.snapshot.get(p)!.id)));
  }

  /**
   * What changed from `was` to `now`, as list_folder/continue returns it: a deleted entry for each
   * path gone (not for paths under one that is also gone), then a file or folder entry for each
   * path that is new, holds a different item, or holds a changed file, parents before children.
   */
  private changes(was: Map<string, Snap>, now: Map<string, Snap>, a: FakeAccount, root: string | null): unknown[] {
    const gone = [...was.keys()].filter((p) => !now.has(p)).sort();
    const goneSet = new Set(gone);
    const parentGone = (p: string) => {
      for (let q = p.slice(0, p.lastIndexOf('/')); q; q = q.slice(0, q.lastIndexOf('/'))) if (goneSet.has(q)) return true;
      return false;
    };
    const deleted = gone.filter((p) => !parentGone(p)).map((p) => {
      const display = was.get(p)!.display;
      return { '.tag': 'deleted', name: display.split('/').pop()!, path_lower: p, path_display: display };
    });
    const changed = [...now.keys()].filter((p) => {
      const old = was.get(p);
      const cur = now.get(p)!;
      return !old || old.id !== cur.id || (cur.tag === 'file' && old.version !== cur.version);
    }).sort().map((p) => this.metadata(a, root, this.itemBy(a, now.get(p)!.id)));
    return [...deleted, ...changed];
  }

  /** The next page of a feed's pending entries, with a new cursor that remembers the rest. */
  private feedPage(feed: Feed, limit: number) {
    const size = Math.min(this.pageSize, limit);
    const entries = feed.pending.slice(0, size);
    feed.pending = feed.pending.slice(size);
    return { entries, cursor: this.keepFeed(feed), has_more: feed.pending.length > 0 };
  }

  /** One page of a folder's children (by their path from the root namespace). */
  private page(a: FakeAccount, root: string | null, parent: string, offset: number, limit: number) {
    const children = a.items.filter((i) => {
      const p = i.path.toLowerCase();
      return p.startsWith(`${parent.toLowerCase()}/`) && !p.slice(parent.length + 1).includes('/') && this.seen(a, root, i) !== undefined;
    });
    const size = Math.min(this.pageSize, limit);
    const entries = children.slice(offset, offset + size).map((i) => this.metadata(a, root, i));
    const cursor = token('cursor');
    this.cursors.set(cursor, { account: a.account_id, root, parent, offset: offset + size, limit });
    return { entries, cursor, has_more: offset + size < children.length };
  }
}
