// The Files service, served at /api/files (api/files.js): the company's Dropbox connection.
// Settings → Files and the page Dropbox sends people back to (/files/connected) call it.
//
// Every request carries the person's own Supabase token and is signed in as them (src/agent/
// signin.ts), so the database's rules decide: any member reads the connection row, and only owners
// and admins connect, choose folders and disconnect (supabase/migrations/…_file_connections.sql).
// The server holds no Supabase secret key. It opens the stored refresh token with FILES_TOKEN_KEY
// (./crypto.ts), and no reply ever holds a Dropbox token, the app secret or the stored value.
//
// The request body is parsed into one FilesRequest before anything runs (parseRequest), and only
// an operation's own reply is ever serialised.
//
// finish revokes the new grant if it isn't stored and the one it replaced if it is, and Disconnect
// revokes the current one. A revoke that fails is logged, and the reply's `warning` tells the admin
// to remove BuildTrack in Dropbox. Disconnect removes the row even when this server can't reach
// Dropbox or lacks its settings.
import type { SupabaseClient } from '@supabase/supabase-js';
import { json, signInRequest, supabaseSignIn, type AgentEnv, type SignIn, type SignedIn } from '../agent/signin';
import { CHECK_MAX, ROOT_KINDS, TEMPLATE_FOLDERS_MAX, THUMBNAILS_MAX, UPLOAD_CHUNK, WATCHED_MAX, type Connection, type FilesOp, type FilesReplies, type FilesRequest, type Folder, type Problem, type RootKind, type Roots, type Space, type StatusReply, type WarnedReply } from './api';
import { keyring, KeyProblem, open, seal, type Keyring } from './crypto';
import { currentAccount, DropboxError, folderById, remember, revoke, rootFor, sessionKey, subfolders, type Account, type DropboxApp, type Session } from './dropbox';
import { authorizeUrl, exchange, redirectFor, whyNotState } from './oauth';
import { file, link, list, search, thumbnails } from './browse';
import { Outside } from './confine';
import { changes } from './feed';
import { LOOKUP_BURST, LOOKUPS_PER_SECOND, slowDown, Throttle } from './throttle';
import { ensureJobFolder, FOLDER_BURST, FOLDERS_PER_SECOND } from './folders';
import { CHECK_BURST, CHECK_PER_SECOND, checkFolders } from './check';
import { sameName } from './names';
import { appendChunk, CHUNK_BURST, CHUNK_PER_SECOND, commitUpload, findUploaded, makeFolder, readChunk, startUpload, UploadProblem } from './upload';

export interface FilesEnv extends AgentEnv {
  dropboxAppKey?: string;
  dropboxAppSecret?: string;
  tokenKey?: string;
  tokenKeyPrevious?: string;
}

/** What tests replace: sign-in, the network (a fake Dropbox), the clock, waiting, the throttles and the allowance for lookups. */
export interface FilesDeps { signIn?: SignIn; fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; throttle?: Pick<Throttle, 'take'>; chunkThrottle?: Pick<Throttle, 'take'>; lookups?: Pick<Throttle, 'grant'>; folders?: Pick<Throttle, 'take'>; checks?: Pick<Throttle, 'grant'> }

/**
 * Operations any member runs against Dropbox are limited per person (./throttle.ts); owners' and
 * admins' own operations never are, so Disconnect always works. Upload chunks have their own
 * allowance (./upload.ts), so one large file doesn't use up browsing's.
 */
const THROTTLED = new Set<FilesOp>(['test', 'list', 'search', 'file', 'thumbnails', 'link', 'changes', 'upload', 'commit', 'uploaded', 'mkdir', 'jobFolder', 'check']);
const throttle = new Throttle();
const chunkThrottle = new Throttle(CHUNK_BURST, CHUNK_PER_SECOND);
/** Files one person's `changes` may look up by id (./throttle.ts); nothing else draws on it. */
const lookups = new Throttle(LOOKUP_BURST, LOOKUPS_PER_SECOND);
/** Folders one person's `jobFolder` may make (./folders.ts). */
const folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);
/** Dropbox calls one person's `check` may make for the job folders it reads (./check.ts). */
const checks = new Throttle(CHECK_BURST, CHECK_PER_SECOND);

const PROVIDER = 'dropbox';

/** The connection row as members read it. */
interface Row {
  refresh_token: string; key_id: string; account_id: string; account_name: string; team_id: string | null;
  root_namespace: string | null; roots: Roots; connected_by: string | null; connected_at: string; updated_at: string;
}

class Refused extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** One request's world: who is asking, for which company, and the Dropbox app (when this BuildTrack has one). */
interface Ctx {
  sb: SupabaseClient;
  me: SignedIn;
  origin: string;
  app?: DropboxApp;
  ring?: Keyring;
  /** Set when FILES_TOKEN_KEY or FILES_TOKEN_KEY_PREVIOUS isn't a valid key: then there is no app. */
  keyProblem?: KeyProblem;
  now: () => number;
  /** How many of `wanted` lookups by id this person may make now. */
  lookups: (wanted: number) => number;
  /** Takes `n` folders to make from this person's allowance for folders, all or none: 0 when they may be made now, else the seconds until they may. */
  writes: (n: number) => number;
  /** How many of `wanted` Dropbox calls for job folders this person's `check` may make now. */
  checks: (wanted: number) => number;
}

const configured = (c: Ctx): c is Ctx & { app: DropboxApp; ring: Keyring } => !!c.app && !!c.ring;
const NOT_SET_UP = 'This BuildTrack has no Dropbox app set up. Whoever runs it sets DROPBOX_APP_KEY, DROPBOX_APP_SECRET and FILES_TOKEN_KEY (docs/files.md).';
function needApp(c: Ctx): asserts c is Ctx & { app: DropboxApp; ring: Keyring } {
  if (c.keyProblem) throw c.keyProblem;
  if (!configured(c)) throw new Refused(503, 'not_configured', NOT_SET_UP);
}

async function rpc<T>(c: Ctx, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await c.sb.rpc(fn, { company: c.me.company.id, ...args });
  if (error) throw new Refused(403, 'refused', error.message);
  return data as T;
}

async function needAdmin(c: Ctx) {
  if (!(await rpc<boolean>(c, 'is_company_admin', {}))) throw new Refused(403, 'insufficient_scope', 'Only owners and admins can connect Dropbox, choose its folders or disconnect it.');
}

async function readRow(c: Ctx): Promise<Row | undefined> {
  const { data, error } = await c.sb.from('file_connections')
    .select('refresh_token,key_id,account_id,account_name,team_id,root_namespace,roots,connected_by,connected_at,updated_at')
    .eq('company_id', c.me.company.id).eq('provider', PROVIDER).limit(1);
  if (error) throw new Refused(500, 'server_error', error.message);
  return (data as Row[] | null)?.[0];
}

function sessionOf(c: Ctx & { app: DropboxApp; ring: Keyring }, row: Row): Session {
  const cacheKey = sessionKey(c.me.company.id, PROVIDER, row.refresh_token);
  return { app: c.app, cacheKey, refreshToken: open(c.ring, c.me.company.id, PROVIDER, row.refresh_token, row.key_id), root: rootFor(cacheKey, row.root_namespace) };
}

/** Revokes a grant, or logs why it couldn't (never the token). True when Dropbox no longer honours it. */
async function revokeQuietly(what: string, session: () => Session): Promise<boolean> {
  try {
    await revoke(session());
    return true;
  } catch (e) {
    console.error(`[files] Couldn't revoke ${what} at Dropbox: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

const NOT_TOLD = 'BuildTrack is disconnected, but Dropbox couldn\'t be told to end the connection. To be sure it stops working, remove BuildTrack from the connected apps in your Dropbox settings (dropbox.com/account/connected_apps).';
const EARLIER_LIVE = 'Dropbox is connected, but the earlier connection could not be removed at Dropbox. Remove BuildTrack under connected apps in that Dropbox account\'s settings (dropbox.com/account/connected_apps), then connect again.';

async function connected(c: Ctx): Promise<{ row: Row; s: Session }> {
  needApp(c);
  const row = await readRow(c);
  if (!row) throw new Refused(409, 'not_connected', 'Dropbox isn\'t connected. An owner or admin can connect it in Settings → Files.');
  return { row, s: sessionOf(c, row) };
}

/** What kind of Dropbox an account is (see Space in ./api.ts). */
const spaceOf = (a: Account): Space =>
  !a.team ? { kind: 'personal' } : a.root_info.root_namespace_id !== a.root_info.home_namespace_id ? { kind: 'team-space', team: a.team.name } : { kind: 'team-folders', team: a.team.name };

/** The root namespace to send as Dropbox-API-Path-Root: only when it differs from the account's home. */
const rootOf = (a: Account) => (a.root_info.root_namespace_id !== a.root_info.home_namespace_id ? a.root_info.root_namespace_id : null);

async function connectedBy(c: Ctx, row: Row): Promise<string> {
  if (!row.connected_by) return '';
  const team = await rpc<{ user_id: string | null; email: string }[]>(c, 'company_team', {}).catch(() => []);
  return team.find((t) => t.user_id === row.connected_by)?.email ?? '';
}

/** The connection as Settings shows it, asking Dropbox who it is (which also shows whether it still works). */
async function status(c: Ctx, known?: Account): Promise<StatusReply> {
  const row = await readRow(c);
  if (!row) return { configured: configured(c), connection: null };
  const stored: Connection = {
    provider: PROVIDER,
    account: { id: row.account_id, name: row.account_name, email: '' },
    space: row.team_id ? (row.root_namespace ? { kind: 'team-space', team: '' } : { kind: 'team-folders', team: '' }) : { kind: 'personal' },
    connectedBy: await connectedBy(c, row),
    connectedAt: row.connected_at,
    roots: row.roots ?? {},
  };
  if (!configured(c)) return { configured: false, connection: stored, problem: { message: c.keyProblem?.message ?? NOT_SET_UP, fix: 'server' } };
  try {
    const a = known ?? (await currentAccount(sessionOf(c, row)));
    return { configured: true, connection: { ...stored, account: { id: a.account_id, name: a.name.display_name, email: a.email }, space: spaceOf(a) } };
  } catch (e) {
    if (e instanceof DropboxError || e instanceof KeyProblem) return { configured: true, connection: stored, problem: problemOf(e) };
    throw e;
  }
}

const problemOf = (e: DropboxError | KeyProblem): Problem =>
  ({ message: e.message, fix: e instanceof KeyProblem ? e.fix : e.kind === 'auth' ? 'reconnect' : 'retry' });

const bound = (c: Ctx, row: Row | undefined) => ({ c: c.me.company.id, u: String(c.me.claims.sub), r: redirectFor(c.origin), v: row?.updated_at ?? '' });

// ---------- The request ----------

const invalid = (message: string) => new Refused(400, 'invalid_request', message);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FOLDER_ID = /^id:[\w-]+$/;
/** The most folders of other jobs one `jobFolder` names. */
const OTHERS_MAX = 10_000;
const text = (v: unknown, name: string) => {
  if (typeof v !== 'string' || !v || v.length > 2000) throw invalid(`${name} is missing or not valid.`);
  return v;
};
const folderId = (v: unknown) => {
  if (typeof v !== 'string' || !FOLDER_ID.test(v)) throw invalid('A folder is chosen by its Dropbox id.');
  return v;
};
/** A file or folder's Dropbox id (`id:…`): never a path, and never a path from an id (`id:…/name`). */
const itemId = (v: unknown) => {
  if (typeof v !== 'string' || !FOLDER_ID.test(v)) throw invalid('A Dropbox file or folder is asked for by its id.');
  return v;
};

/** The largest file Dropbox takes in an upload session: 2^41 - 2^22 bytes (files/upload_session/start). */
const FILE_MAX = 2 ** 41 - 2 ** 22;
const name = (v: unknown) => {
  if (typeof v !== 'string' || !v || v.length > 1000) throw invalid('Give the file or folder a name.');
  return v;
};
const bytesCount = (v: unknown, what: string, min = 0) => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > FILE_MAX) throw invalid(`${what} isn't a size Dropbox takes.`);
  return v;
};
const hash = (v: unknown) => {
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw invalid('A content hash is 64 lower-case hex digits.');
  return v;
};
const session = (v: unknown) => {
  if (typeof v !== 'string' || !/^[\w:.-]{1,500}$/.test(v)) throw invalid('That isn\'t an upload session.');
  return v;
};

/** The body as one FilesRequest, holding only its own fields, or a 400. Nothing else reaches an operation. `bytes`: a chunk's body. */
function parseRequest(raw: unknown, bytes?: Uint8Array): FilesRequest {
  if (!isRecord(raw) || typeof raw.op !== 'string') throw invalid('Send one Files operation, as {"op": "status"}.');
  switch (raw.op) {
    case 'status':
    case 'start':
    case 'test':
    case 'disconnect':
      return { op: raw.op };
    case 'finish':
      return { op: 'finish', code: text(raw.code, 'The code from Dropbox'), state: text(raw.state, 'The state from Dropbox') };
    case 'folders':
      return { op: 'folders', folder: raw.folder === undefined || raw.folder === '' ? '' : folderId(raw.folder) };
    case 'roots': {
      if (!isRecord(raw.roots)) throw invalid('Choose the Jobs folder.');
      const roots: Partial<Record<RootKind, string>> = {};
      for (const [kind, id] of Object.entries(raw.roots)) {
        if (!(ROOT_KINDS as readonly string[]).includes(kind)) throw invalid(`There's no ${kind} folder to choose.`);
        if (id !== undefined && id !== null && id !== '') roots[kind as RootKind] = folderId(id);
      }
      if (!roots.jobs) throw invalid('Choose the Jobs folder.');
      return { op: 'roots', roots };
    }
    case 'list':
      return { op: 'list', folder: raw.folder === undefined || raw.folder === '' ? '' : itemId(raw.folder) };
    case 'search': {
      const query = typeof raw.query === 'string' ? raw.query.trim() : '';
      if (!query || query.length > 1000) throw invalid('Search for 1 to 1,000 characters.');
      return { op: 'search', query };
    }
    case 'file':
    case 'link':
      return { op: raw.op, id: itemId(raw.id) };
    case 'thumbnails': {
      if (!Array.isArray(raw.ids) || !raw.ids.length || raw.ids.length > THUMBNAILS_MAX) throw invalid(`Ask for 1 to ${THUMBNAILS_MAX} thumbnails at once.`);
      if (raw.size !== 'small' && raw.size !== 'large') throw invalid('A thumbnail is small or large.');
      return { op: 'thumbnails', ids: raw.ids.map(itemId), size: raw.size };
    }
    case 'changes': {
      if (!Array.isArray(raw.refs) || raw.refs.length > WATCHED_MAX) throw invalid(`Ask about at most ${WATCHED_MAX} files at once.`);
      return { op: 'changes', refs: raw.refs.map((r: unknown) => {
        if (!isRecord(r)) throw invalid('Each file is {"id": "id:…", "path": "/…"}.');
        const path = r.path ?? '';
        if (typeof path !== 'string' || path.length > 2000 || (path !== '' && !path.startsWith('/'))) throw invalid('A file\'s last path is empty or starts with "/".');
        return { id: itemId(r.id), path, ...(r.missing === true ? { missing: true } : {}) };
      }) };
    }
    case 'upload':
      return { op: 'upload', folder: folderId(raw.folder), name: name(raw.name), size: bytesCount(raw.size, 'The file') };
    case 'chunk': {
      if (!bytes?.length) throw invalid('A chunk is sent as its bytes, with its arguments in a header.');
      if (typeof raw.close !== 'boolean') throw invalid('Say whether this is the last chunk.');
      const offset = bytesCount(raw.offset, 'The chunk\'s offset');
      if (offset % UPLOAD_CHUNK || (!raw.close && bytes.length !== UPLOAD_CHUNK)) throw invalid(`Chunks are ${UPLOAD_CHUNK} bytes, except the last.`);
      return { op: 'chunk', session: session(raw.session), offset, hash: hash(raw.hash), close: raw.close, bytes };
    }
    case 'commit':
      return { op: 'commit', folder: folderId(raw.folder), name: name(raw.name), size: bytesCount(raw.size, 'The file', 1), session: session(raw.session), hash: hash(raw.hash) };
    case 'uploaded':
      return { op: 'uploaded', folder: folderId(raw.folder), name: name(raw.name), hash: hash(raw.hash) };
    case 'mkdir':
      return { op: 'mkdir', folder: folderId(raw.folder), name: name(raw.name) };
    case 'jobFolder': {
      if (!Array.isArray(raw.subfolders) || raw.subfolders.length > TEMPLATE_FOLDERS_MAX) throw invalid(`A folder has at most ${TEMPLATE_FOLDERS_MAX} subfolders.`);
      const subfolders = raw.subfolders.map((w: unknown) => {
        if (!isRecord(w) || typeof w.key !== 'string' || !/^[\w-]{1,60}$/.test(w.key)) throw invalid('Each subfolder is {"key": "plans", "name": "Plans", "id": "id:…"}.');
        return { key: w.key, name: name(w.name), ...(w.id === undefined || w.id === '' ? {} : { id: folderId(w.id) }) };
      });
      if (subfolders.some((w, i) => subfolders.findIndex((x) => x.key === w.key || sameName(x.name, w.name)) !== i)) throw invalid('Each subfolder has its own key and name.');
      if (raw.others !== undefined && (!Array.isArray(raw.others) || raw.others.length > OTHERS_MAX)) throw invalid(`Name at most ${OTHERS_MAX} folders other jobs have.`);
      const others = ((raw.others as unknown[] | undefined) ?? []).map(folderId);
      return { op: 'jobFolder', name: name(raw.name), ...(raw.folder === undefined || raw.folder === '' ? {} : { folder: folderId(raw.folder) }), ...(others.length ? { others } : {}), subfolders };
    }
    case 'check': {
      if (!Array.isArray(raw.folders) || !raw.folders.length || raw.folders.length > CHECK_MAX) throw invalid(`Check 1 to ${CHECK_MAX} job folders at once.`);
      return { op: 'check', folders: raw.folders.map(folderId) };
    }
    default:
      throw invalid(`There's no Files operation ${JSON.stringify(raw.op.slice(0, 40))}.`);
  }
}

// ---------- The operations ----------

/** Each operation. Those for owners and admins check the role before they touch Dropbox. */
const OPS: { [O in FilesOp]: (c: Ctx, req: Extract<FilesRequest, { op: O }>) => Promise<FilesReplies[O]> } = {
  status: (c) => status(c),

  start: async (c) => {
    needApp(c);
    await needAdmin(c);
    return { url: authorizeUrl(c.app, c.ring, bound(c, await readRow(c)), c.now()) };
  },

  finish: async (c, req) => {
    needApp(c);
    const replaced = await readRow(c);
    const why = whyNotState(c.ring, req.state, bound(c, replaced), c.now());
    if (why) throw new Refused(400, 'invalid_state', why);
    const got = await exchange(c.app, req.code, redirectFor(c.origin));
    // Dropbox now holds a new grant: from here it is stored, or revoked
    const { sealed, keyId } = seal(c.ring, c.me.company.id, PROVIDER, got.refresh_token ?? '');
    const fresh: Session = { app: c.app, cacheKey: sessionKey(c.me.company.id, PROVIDER, sealed), refreshToken: got.refresh_token ?? '', root: null };
    remember(fresh.cacheKey, got.access_token, got.expires_in);
    let keep = false; // the new grant is stored, or may be
    try {
      if (!got.refresh_token) throw new Refused(502, 'no_refresh_token', 'Dropbox didn\'t give BuildTrack a lasting connection. Start again from Settings → Files.');
      const account = await currentAccount(fresh);
      // another finish with this state may have connected while this one was at Dropbox
      const late = whyNotState(c.ring, req.state, bound(c, await readRow(c)), c.now());
      if (late) throw new Refused(400, 'invalid_state', late);
      await rpc(c, 'connect_files', { kind: PROVIDER, sealed_token: sealed, sealed_key: keyId, account: account.account_id, account_label: account.name.display_name, team: account.team?.id ?? null, team_root: rootOf(account) });
      // the row this finish wrote may already be overwritten by one that raced it: then that one's grant is the stored one
      const after = await readRow(c).catch(() => {
        // connect_files may have stored this grant: revoking either grant could end the one that is stored
        keep = true;
        throw new Refused(503, 'unconfirmed', 'Dropbox may be connected, but BuildTrack couldn\'t check. Open Settings → Files to see, and connect again if it isn\'t.');
      });
      keep = after?.refresh_token === sealed;
      if (!keep) return status(c);
      const revoked = !replaced || (await revokeQuietly('the connection it replaced', () => sessionOf(c, replaced)));
      return { ...(await status(c, account)), ...(revoked ? {} : { warning: EARLIER_LIVE }) };
    } finally {
      if (!keep) await revokeQuietly('a new connection that wasn\'t stored', () => fresh);
    }
  },

  test: async (c) => {
    const started = c.now();
    const { row, s } = await connected(c);
    const account = await currentAccount(s);
    const roots = await Promise.all(ROOT_KINDS.flatMap((kind) => {
      const root = row.roots?.[kind];
      if (!root) return [];
      return [folderById(s, root.id).then(
        (f) => ({ kind, name: f.name, path: f.path, ok: true }),
        (e: unknown) => {
          if (e instanceof DropboxError && e.kind === 'auth') throw e;
          const problem = e instanceof DropboxError && e.kind === 'not_found' ? `${account.name.display_name} can no longer reach this folder in Dropbox.` : e instanceof Error ? e.message : String(e);
          return { kind, name: root.name, path: root.path, ok: false, problem };
        },
      )];
    }));
    return { account: account.name.display_name, roots, ms: c.now() - started };
  },

  folders: async (c, req) => {
    await needAdmin(c);
    const { s } = await connected(c);
    const id = req.folder ?? '';
    const folder: Folder = id ? await folderById(s, id) : { id: '', name: 'Dropbox', path: '' };
    return { folder, folders: await subfolders(s, id) };
  },

  roots: async (c, req) => {
    await needAdmin(c);
    const { s } = await connected(c);
    const roots: Roots = {};
    for (const kind of ROOT_KINDS) {
      const id = req.roots[kind];
      if (id) roots[kind] = await folderById(s, id);
    }
    await rpc(c, 'set_file_roots', { kind: PROVIDER, new_roots: roots });
    return status(c);
  },

  disconnect: async (c): Promise<WarnedReply> => {
    await needAdmin(c);
    const row = await readRow(c);
    if (!row) return { configured: configured(c), connection: null };
    // the row goes whatever Dropbox says: a grant it already refuses counts as revoked, and one it
    // couldn't be told about (down, the app's secret changed, a key or settings this server lacks) is the admin's to remove there
    const revoked = await revokeQuietly('the connection being disconnected', () => {
      needApp(c);
      return sessionOf(c, row);
    });
    await rpc(c, 'disconnect_files', { kind: PROVIDER });
    return { configured: configured(c), connection: null, ...(revoked ? {} : { warning: NOT_TOLD }) };
  },

  // browsing: any member, only inside the chosen folders (./browse.ts, ./confine.ts)
  list: async (c, req) => {
    const { row, s } = await connected(c);
    return list(s, row.roots ?? {}, req.folder);
  },
  search: async (c, req) => {
    const { row, s } = await connected(c);
    return search(s, row.roots ?? {}, req.query);
  },
  file: async (c, req) => {
    const { row, s } = await connected(c);
    return file(s, row.roots ?? {}, req.id);
  },
  thumbnails: async (c, req) => {
    const { row, s } = await connected(c);
    return thumbnails(s, row.roots ?? {}, req.ids, req.size);
  },
  link: async (c, req) => {
    const { row, s } = await connected(c);
    return link(s, row.roots ?? {}, req.id);
  },
  // fresh names: any member, facts only about files inside the chosen folders (./feed.ts)
  changes: async (c, req) => {
    const { row, s } = await connected(c);
    return changes(s, row.roots ?? {}, req.refs, c.now(), c.lookups);
  },

  // uploading and new folders: any member, only into the chosen folders (./upload.ts)
  upload: async (c, req) => {
    const { row, s } = await connected(c);
    return startUpload(s, row.roots ?? {}, req.folder, req.name, req.size);
  },
  chunk: async (c, req) => {
    const { s } = await connected(c);
    return appendChunk(s, req, req.bytes);
  },
  commit: async (c, req) => {
    const { row, s } = await connected(c);
    return commitUpload(s, row.roots ?? {}, req);
  },
  uploaded: async (c, req) => {
    const { row, s } = await connected(c);
    return findUploaded(s, row.roots ?? {}, req);
  },
  mkdir: async (c, req) => {
    const { row, s } = await connected(c);
    return makeFolder(s, row.roots ?? {}, req);
  },
  // a job's folder from the template: any member, only inside the chosen folders (./folders.ts)
  jobFolder: async (c, req) => {
    const { row, s } = await connected(c);
    return ensureJobFolder(s, row.roots ?? {}, req, c.writes);
  },
  // the company's folder check: any member, only inside the chosen folders (./check.ts)
  check: async (c, req) => {
    const { row, s } = await connected(c);
    return checkFolders(s, row.roots ?? {}, req.folders, c.checks);
  },
};

/** Runs one parsed request. Its reply is the only thing the handler serialises. */
const run = <O extends FilesOp>(c: Ctx, req: Extract<FilesRequest, { op: O }>): Promise<FilesReplies[O]> =>
  (OPS[req.op as O] as (c: Ctx, req: Extract<FilesRequest, { op: O }>) => Promise<FilesReplies[O]>)(c, req);

/** Serves /api/files. `deps` are replaced only by tests and the development server. */
export async function handleFilesRequest(request: Request, env: FilesEnv, deps: FilesDeps = {}): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed', error_description: 'Ask /api/files with a POST.' }, { allow: 'POST' });
  const signedIn = await signInRequest(request, env, deps.signIn ?? supabaseSignIn, (error, description) => json(401, { error, error_description: description }));
  if (signedIn instanceof Response) return signedIn;

  let raw: unknown;
  let bytes: Uint8Array | undefined;
  if (request.headers.get('content-type')?.startsWith('application/octet-stream')) {
    const chunk = await readChunk(request);
    if (chunk instanceof UploadProblem) return json(chunk.status, { error: chunk.code, error_description: chunk.message });
    ({ raw, bytes } = chunk);
  } else {
    try {
      raw = await request.json();
    } catch {
      return json(400, { error: 'invalid_request', error_description: 'The request must be JSON.' });
    }
  }
  return filesAs(signedIn, raw, new URL(request.url).origin, env, deps, bytes);
}

/**
 * One Files operation for a person already signed in: what /api/files does after sign-in, so the
 * agent server's tools (src/agent/http.ts: filesFor) run the same parsing, the same per-person
 * allowances (keyed by company and user id), the same confinement and the same replies, with the
 * person's own database client. `origin` is where Dropbox sends people back, used only by `start`
 * and `finish`.
 */
export async function filesAs(signedIn: SignedIn, raw: unknown, origin: string, env: FilesEnv, deps: FilesDeps = {}, bytes?: Uint8Array): Promise<Response> {
  try {
    const req = parseRequest(raw, bytes);
    const who = `${signedIn.company.id}:${String(signedIn.claims.sub)}`;
    const now = deps.now ?? Date.now;
    const c: Ctx = { sb: signedIn.sb, me: signedIn, origin, now, lookups: (wanted) => (deps.lookups ?? lookups).grant(who, now(), wanted), writes: (n) => (deps.folders ?? folders).take(who, now(), n), checks: (wanted) => (deps.checks ?? checks).grant(who, now(), wanted) };
    const wait = req.op === 'chunk' ? (deps.chunkThrottle ?? chunkThrottle).take(who, c.now()) : THROTTLED.has(req.op) ? (deps.throttle ?? throttle).take(who, c.now()) : 0;
    if (wait) return json(429, { error: 'too_many_requests', error_description: slowDown(wait) }, { 'retry-after': String(wait) });
    if (env.dropboxAppKey && env.dropboxAppSecret && env.tokenKey) {
      try {
        c.ring = keyring(env.tokenKey, env.tokenKeyPrevious);
        c.app = { key: env.dropboxAppKey, secret: env.dropboxAppSecret, fetch: deps.fetch ?? fetch, sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))) };
      } catch (e) {
        if (!(e instanceof KeyProblem)) throw e;
        c.keyProblem = e; // status and Disconnect still work; everything else answers with this
      }
    }
    const reply: FilesReplies[FilesOp] = await run(c, req);
    return json(200, reply);
  } catch (e) {
    if (e instanceof Refused) return json(e.status, { error: e.code, error_description: e.message });
    if (e instanceof Outside) return json(404, { error: 'outside', error_description: e.message });
    if (e instanceof UploadProblem) return json(e.status, { error: e.code, error_description: e.message, ...(e.damaged ? { damaged: e.damaged } : {}) });
    if (e instanceof KeyProblem) return json(500, { error: 'key_problem', error_description: e.message });
    if (e instanceof DropboxError) return json(e.kind === 'auth' ? 409 : 502, { error: `dropbox_${e.kind}`, error_description: e.message }, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
    console.error('[files]', e);
    return json(500, { error: 'server_error', error_description: 'Something went wrong in BuildTrack\'s Files service.' });
  }
}
