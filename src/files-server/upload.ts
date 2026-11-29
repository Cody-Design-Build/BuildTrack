// Uploading into the company's Dropbox, and making folders, for any member: only into a folder
// inside the chosen ones, under a name the person gave, never over an existing file.
//
// The destination is always built here: the folder is named by its Dropbox id and confined
// (./confine.ts) before any link is made, any session started or any folder created, and again
// when the upload is committed or looked up. Its path is the confined folder's path plus a name
// ./names.ts accepts, and that path must itself be inside a chosen folder. Files are written with
// mode `add` and autorename, so a name that exists gets Dropbox's own numbered name. Nothing here
// deletes, and no request carries a Dropbox token to the browser.
//
// Routes, from Dropbox's API reference (docs.dropboxapi.com/dropbox-api/api-reference/
// user-endpoints/files/<route>): get_temporary_upload_link (files up to UPLOAD_DIRECT_MAX: the
// browser POSTs the bytes to the link, which answers only with their content hash), the content-
// upload routes upload_session/start, append_v2 and finish (larger files, relayed here in
// UPLOAD_CHUNK pieces), get_metadata and list_folder (to find what a link saved) and
// create_folder_v2.
import { createHash } from 'node:crypto';
import { CHUNK_HEADER, UPLOAD_CHUNK, UPLOAD_DIRECT_MAX, type ChunkArg, type FolderMade, type RootKind, type Roots, type UploadedReply, type UploadStart } from './api';
import { entryOf } from './browse';
import { confined, inside, lookup, Outside, resolveRoots, type Meta, type Resolved } from './confine';
import { call, CONTENT, DropboxError, UNREADABLE, type Session } from './dropbox';
import { childPath } from './names';

/**
 * Chunks have their own allowance per person, apart from browsing's (./throttle.ts: 60 at once,
 * then 30 a minute), which a 200 MB file's 48 chunks would use up. 60 at once holds a 240 MiB file
 * without a pause; 4 a second (16 MiB a second, about 134 Mbit/s) is more than one function relays.
 * Each chunk is one Dropbox call (append_v2), and an upload session is begun only by `upload`,
 * which is confined and counts against browsing's allowance.
 */
export const CHUNK_BURST = 60;
export const CHUNK_PER_SECOND = 4;

/** Seconds a temporary upload link lasts: it must be used to start the upload within this time (Dropbox allows 60 to 14,400). */
export const LINK_SECONDS = 900;

/** Why an upload or a new folder was refused, as /api/files answers it: `status`, `code` and a sentence for people. */
export class UploadProblem extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

type FileMeta = Meta & { content_hash?: string };

/** Dropbox's content hash (docs.dropboxapi.com/dropbox-api/docs/technical-reference/content-hash): SHA-256 of each 4 MiB block's SHA-256. */
export function contentHash(bytes: Uint8Array): string {
  const all = createHash('sha256');
  for (let at = 0; at < bytes.length; at += UPLOAD_CHUNK) all.update(createHash('sha256').update(bytes.subarray(at, at + UPLOAD_CHUNK)).digest());
  return all.digest('hex');
}

/** Dropbox's error summaries of a write it refused, in words for people (WriteError, UploadSessionLookupError). */
const WRITE_PROBLEMS: [RegExp, string][] = [
  [/^path\/insufficient_space|^path\/(team|member)_folder_insufficient_space/, 'The Dropbox account is full, so Dropbox didn\'t save it.'],
  [/^path\/no_write_permission|^path\/access_restricted|^path\/team_folder/, 'The connected Dropbox account can\'t add to this folder.'],
  [/^path\/disallowed_name|^path\/malformed_path/, 'Dropbox won\'t save something with this name. Rename it and try again.'],
  [/^path\/too_many_write_operations|^too_many_write_operations/, 'Dropbox is busy with other changes in this folder. Try again in a minute.'],
  [/^path\/upload_traffic_limit_reached|^upload_traffic_limit_reached/, 'This Dropbox team has reached its upload limit for the month.'],
  [/^lookup_failed\/not_found/, 'Dropbox let this upload go before it finished (it keeps one for 7 days at most). Upload the file again.'],
  [/^lookup_failed\/incorrect_offset/, 'Dropbox didn\'t get the whole file. Upload it again.'],
];

/** A DropboxError refusing a write, with Dropbox's reason in words when it gave none; anything else unchanged. */
function explained(e: unknown): unknown {
  if (!(e instanceof DropboxError) || e.kind !== 'refused') return e;
  const words = WRITE_PROBLEMS.find(([pattern]) => pattern.test(e.summary))?.[1];
  return words ? new DropboxError('refused', words, e.summary, e.detail) : e;
}

/** `name` inside the confined folder `folder`: its path, built here. */
async function destination(s: Session, roots: Roots, folder: string, name: string): Promise<{ path: string }> {
  const { meta, resolved } = await confined(s, roots, folder);
  if (meta['.tag'] !== 'folder' || !meta.path_lower) throw new Outside();
  const built = childPath(meta.path_display ?? meta.path_lower, name);
  if ('problem' in built) throw new UploadProblem(400, 'unwritable', built.problem);
  // belt and braces: the path as Dropbox will compare it is inside a chosen folder too
  if (!inside(resolved, `${meta.path_lower}/${name.toLowerCase()}`)) throw new Outside();
  return { path: built.path };
}

/** The chosen folders looked up again after Dropbox wrote, so what is returned is checked against them as they are now. */
const now = (s: Session, roots: Roots) => resolveRoots(s, roots);

/** What every upload commits with: never overwrite; a name that exists gets Dropbox's numbered name. */
const commitInfo = (path: string) => ({ path, mode: 'add', autorename: true });

/** A file Dropbox saved, checked: inside a chosen folder, and holding exactly the bytes the browser hashed. */
function saved(resolved: Resolved[], m: FileMeta, asked: string, hash: string): UploadedReply {
  const root: RootKind | undefined = inside(resolved, m.path_lower);
  if (!root || !m.id) throw new Outside();
  if (m.content_hash !== hash) {
    throw new UploadProblem(502, 'hash_mismatch', `Dropbox saved ${m.name}, but what it holds isn't what was sent. Check the file in Dropbox and upload it again.`);
  }
  const entry = entryOf(m, root, 'file');
  if (entry.kind !== 'file') throw new Outside();
  return { entry, renamed: m.name !== asked, hash: m.content_hash };
}

/** Begins an upload of `size` bytes as `name` into `folder`: a one-use link for the browser, or an upload session for chunks. */
export async function startUpload(s: Session, roots: Roots, folder: string, name: string, size: number): Promise<UploadStart> {
  const { path } = await destination(s, roots, folder, name);
  try {
    if (size <= UPLOAD_DIRECT_MAX) {
      const got = await call<{ link?: unknown }>(s, 'files/get_temporary_upload_link', { commit_info: commitInfo(path), duration: LINK_SECONDS });
      if (typeof got?.link !== 'string' || !/^https?:\/\//.test(got.link)) throw new DropboxError('unavailable', UNREADABLE);
      return { via: 'link', url: got.link, path };
    }
    const started = await call<{ session_id?: unknown }>(s, 'files/upload_session/start', {}, CONTENT, new Uint8Array(0));
    if (typeof started?.session_id !== 'string') throw new DropboxError('unavailable', UNREADABLE);
    return { via: 'session', session: started.session_id, path };
  } catch (e) {
    throw explained(e);
  }
}

/**
 * Appends one chunk to an upload session. The chunk carries no destination, so there is nothing
 * to confine; its bytes must match the hash the browser computed, here and again at Dropbox.
 * Sent twice (the first answer was lost), Dropbox says it already has the bytes up to this
 * chunk's end (`incorrect_offset`), and that counts as done.
 */
export async function appendChunk(s: Session, arg: ChunkArg, bytes: Uint8Array): Promise<{ offset: number }> {
  if (contentHash(bytes) !== arg.hash) throw new UploadProblem(400, 'chunk_changed', 'Part of the file changed on its way to BuildTrack. Try again.');
  const end = arg.offset + bytes.length;
  try {
    await call<null>(s, 'files/upload_session/append_v2', { cursor: { session_id: arg.session, offset: arg.offset }, close: arg.close, content_hash: arg.hash }, CONTENT, bytes);
  } catch (e) {
    const detail = e instanceof DropboxError ? (e.detail as { '.tag'?: string; correct_offset?: unknown } | undefined) : undefined;
    if (detail?.['.tag'] === 'incorrect_offset' && detail.correct_offset === end) return { offset: end };
    throw explained(e);
  }
  return { offset: end };
}

/** Saves an upload session as `name` in `folder`, confined again now, and returns the file Dropbox saved. */
export async function commitUpload(s: Session, roots: Roots, req: { folder: string; name: string; size: number; session: string; hash: string }): Promise<UploadedReply> {
  const { path } = await destination(s, roots, req.folder, req.name);
  let m: FileMeta;
  try {
    m = await call<FileMeta>(s, 'files/upload_session/finish', { cursor: { session_id: req.session, offset: req.size }, commit: commitInfo(path) }, CONTENT, new Uint8Array(0));
  } catch (e) {
    throw explained(e);
  }
  return saved(await now(s, roots), m, req.name, req.hash);
}

/** Autorenamed copies of `name`, as Dropbox makes them for mode `add`: "plan.pdf" becomes "plan (2).pdf". */
function renamedFrom(name: string) {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const quote = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${quote(base)} \\(\\d+\\)${quote(ext)}$`, 'i');
}

/** Entries a folder is read for at most while looking for a renamed upload. */
const FIND_MAX = 10_000;

/**
 * The file a temporary upload link saved as `name` in `folder`. The link's answer holds only a
 * content hash, so the file is looked up at the path the server fixed; when Dropbox renamed it
 * (a file of that name was there), the folder is read for its numbered copy with the same hash,
 * the newest when there are several.
 */
export async function findUploaded(s: Session, roots: Roots, req: { folder: string; name: string; hash: string }): Promise<UploadedReply> {
  const { path } = await destination(s, roots, req.folder, req.name);
  const at = (await lookup(s, path)) as FileMeta | null;
  if (at?.['.tag'] === 'file' && at.content_hash === req.hash) return saved(await now(s, roots), at, req.name, req.hash);
  const copy = renamedFrom(req.name);
  let best: FileMeta | undefined;
  let read = 0;
  type Page = { entries: FileMeta[]; cursor: string; has_more: boolean };
  let page = await call<Page>(s, 'files/list_folder', { path: req.folder, limit: 2000 });
  for (;;) {
    for (const m of page.entries) {
      if (m['.tag'] === 'file' && m.content_hash === req.hash && copy.test(m.name) && (!best || (m.server_modified ?? '') > (best.server_modified ?? ''))) best = m;
    }
    read += page.entries.length;
    if (!page.has_more || read >= FIND_MAX) break;
    page = await call<Page>(s, 'files/list_folder/continue', { cursor: page.cursor });
  }
  if (!best) throw new UploadProblem(404, 'not_found_after_upload', `Dropbox took the file, but BuildTrack can't find ${req.name} in the folder. Refresh the folder to look for it.`);
  return saved(await now(s, roots), best, req.name, req.hash);
}

/** Makes the folder `name` in `folder`, never a renamed copy: when one of that name is there, that one is the answer. */
export async function makeFolder(s: Session, roots: Roots, req: { folder: string; name: string }): Promise<FolderMade> {
  const { path } = await destination(s, roots, req.folder, req.name);
  const made = async (m: Meta, existed: boolean): Promise<FolderMade> => {
    const root = inside(await now(s, roots), m.path_lower);
    if (!root || !m.id) throw new Outside();
    const entry = entryOf(m, root, 'folder');
    if (entry.kind !== 'folder') throw new Outside();
    return { entry, existed };
  };
  try {
    const got = await call<{ metadata: Meta }>(s, 'files/create_folder_v2', { path, autorename: false });
    return made(got.metadata, false);
  } catch (e) {
    if (!(e instanceof DropboxError && e.kind === 'refused')) throw e;
    if (e.summary.startsWith('path/conflict/folder')) {
      const there = await lookup(s, path);
      if (there?.['.tag'] === 'folder') return made(there, true);
    }
    if (e.summary.startsWith('path/conflict/file')) throw new UploadProblem(409, 'file_in_the_way', `There's already a file called ${req.name} here, so a folder can't have that name.`);
    throw explained(e);
  }
}

/** A chunk request (/api/files with an octet-stream body): its arguments from CHUNK_HEADER and its bytes, or why it can't be read. */
export async function readChunk(request: Request): Promise<{ raw: unknown; bytes: Uint8Array } | UploadProblem> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > UPLOAD_CHUNK) return new UploadProblem(413, 'too_large', `A chunk is at most ${UPLOAD_CHUNK} bytes.`);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > UPLOAD_CHUNK) return new UploadProblem(413, 'too_large', `A chunk is at most ${UPLOAD_CHUNK} bytes.`);
  try {
    const arg = JSON.parse(request.headers.get(CHUNK_HEADER) ?? '') as unknown;
    return { raw: typeof arg === 'object' && arg !== null && !Array.isArray(arg) ? { ...arg, op: 'chunk' } : null, bytes };
  } catch {
    return new UploadProblem(400, 'invalid_request', `A chunk's arguments go in ${CHUNK_HEADER}, as JSON.`);
  }
}
