// Fresh names: what changed in Dropbox for the files BuildTrack keeps facts about (fileRefs), read
// when someone opens Files or a job's Files tab. The app sends every tagged or linked Dropbox file
// (its id and the path it was last seen at), the ones on screen first, and gets back facts: each
// file's name, path, size and modified time now, or that it is in no chosen folder. The app writes
// them (applyChanges in src/plugins/files/files.ts); this server writes nothing.
//
// Dropbox's change feed, one cursor per chosen folder: files/list_folder/get_latest_cursor with
// `recursive` starts one without listing anything, and files/list_folder/continue returns what
// changed since, page by page while `has_more`. A cursor Dropbox has expired answers 409 `reset`:
// that folder starts again from a fresh cursor. A deletion in the feed carries only a path, and a
// rename or move looks like a deletion plus a file at the new path with the same id, so a deletion
// never marks a file missing by itself: every file it might be is looked up by id (get_metadata)
// and only one found in no chosen folder is reported `gone`. A file moved out of the chosen
// folders shows in the feed only as a deletion at its old path; the lookup by id finds it outside
// and it is reported exactly as a deleted one, with nothing about where it is now.
//
// Where the cursors live: in this function instance's memory, by connection (Session.cacheKey),
// never in the database or the reply. Members ask for changes, and the connection row is written
// only by owners and admins (set_file_roots), so a cursor could live only in a record members
// write: that would put a new History entry and a sync to every browser behind each read, keep
// every old cursor in History, and let any member hand the server a cursor of their choosing
// (Dropbox ties a cursor to the app and account, so the worst a forged one could do is replay
// changes or read a folder no longer chosen, whose entries `inside` would still drop). A cold
// instance has no cursor: it starts fresh ones and looks each file up by id instead, the ones on
// screen first, at most LOOKUPS_MAX per request (Dropbox has no batch lookup by id). A file counts
// as covered by the feed only once it has been looked up (or seen in the feed) after its cursor
// started, so the feed never has to have said anything about a file it may have missed.
//
// An answer is lost when its browser closes, or goes offline, before saving it, and by then the
// feed has moved on. So the instance remembers what it answered about each file whose browser knew
// otherwise (its path, or its missing mark, as the app sends them), and answers the same again
// while a browser still sends what it knew before. A file found inside is told again only while
// its path is inside a folder chosen and reachable now; otherwise it is looked up afresh. A file
// the browser knows nothing about (no path, no mark: its facts were removed, as a relink racing
// another person's new tag leaves it) is looked up even when it was checked, so its row can be
// marked missing like any other.
//
// Lookups by id come out of the asking person's allowance (./throttle.ts), so a member looping
// with made-up ids is held to the Dropbox calls the throttle allows; a request with too few left
// looks up what it may and says `more`. What an instance remembers per connection is bounded:
// the oldest checked ids and answers are forgotten first, and looked up again when asked about.
import type { ChangesReply, DropboxFile, FileChange, Roots, WatchedFile } from './api';
import { ROOT_KINDS, WATCHED_MAX } from './api';
import { inside, lookup, resolveRoots, type Meta, type Resolved } from './confine';
import { call, DropboxError, type Session } from './dropbox';
import { shown } from './browse';

/** Pages of a chosen folder's feed one request reads at most; the rest waits for the next request. */
export const FEED_PAGES = 5;
/** The feed is read at most this often for one connection (by one instance). */
export const FEED_EVERY_MS = 60_000;
/** Files one request looks up by id at most; the rest are looked up by later requests. */
export const LOOKUPS_MAX = 100;
/** Lookups in flight at once. */
const AT_ONCE = 8;
/** Connections whose cursors this instance keeps; past this the longest unused is forgotten. */
const KEPT = 1000;
/** Checked files one connection keeps; past this the longest unchecked are forgotten. */
const CHECKED_MAX = 2 * WATCHED_MAX;
/** Answers one connection remembers; past this the oldest are forgotten. */
const TOLD_MAX = WATCHED_MAX;

/** A file inside a chosen folder, with the lower-case path that put it there. */
interface Placed { file: DropboxFile; pathLower: string }
/** What was answered about a file: found inside, or in no chosen folder (with the file now at its path, when there is one). */
type Told = ({ kind: 'seen' } & Placed) | { kind: 'gone'; candidate?: Placed };

/**
 * One connection's place in the feed on this instance: a cursor per chosen folder (by its id),
 * which files have been checked since those cursors started (with the lower-case path each was
 * found at, '' for one found in no chosen folder), what was answered about files whose
 * browser knew otherwise (`told`), and when the feed was last read. `gen` changes whenever the
 * cursors start again, so a request that began before can't count its lookups as checked against
 * the new ones; `moved` changes whenever a feed read shows deletions or files put at paths, so a
 * lookup made while another request read them isn't counted as checked either. `checked` and
 * `told` keep their oldest first.
 */
interface Watch { roots: string; cursors: Map<string, string>; checked: Map<string, string>; told: Map<string, Told>; readAt: number; gen: number; moved: number }
const watches = new Map<string, Watch>();

/** Forgets every cursor this instance holds, as a cold start does (tests). */
export const forgetCursors = () => watches.clear();

/** Forgets the oldest of `m` past `max`. */
function trim(m: Map<string, unknown> | Set<string>, max: number) {
  for (const k of m.keys()) {
    if (m.size <= max) break;
    m.delete(k);
  }
}

function keep(key: string, w: Watch) {
  watches.delete(key);
  watches.set(key, w);
  trim(watches, KEPT);
}

/** Whether a browser's facts differ from what was answered: another path (so name), or the missing mark. */
const differs = (f: WatchedFile, t: Told) => (t.kind === 'seen' ? !!f.missing || f.path !== t.file.path : !f.missing);

interface ListPage { entries: Meta[]; cursor: string; has_more: boolean }
interface Read { cursor: string; entries: Meta[]; fresh: boolean; more: boolean }

const isReset = (e: unknown) => e instanceof DropboxError && e.kind === 'refused' && e.summary.startsWith('reset');

/** A chosen folder's changes since `cursor`, at most FEED_PAGES pages; with no cursor (or an expired one), a fresh cursor and no changes. */
async function readFeed(s: Session, folderId: string, cursor: string | undefined): Promise<Read> {
  if (!cursor) {
    const latest = await call<{ cursor: string }>(s, 'files/list_folder/get_latest_cursor', { path: folderId, recursive: true });
    return { cursor: latest.cursor, entries: [], fresh: true, more: false };
  }
  const entries: Meta[] = [];
  let at = cursor;
  for (let n = 0; n < FEED_PAGES; n++) {
    let page: ListPage;
    try {
      page = await call<ListPage>(s, 'files/list_folder/continue', { cursor: at });
    } catch (e) {
      if (isReset(e)) return readFeed(s, folderId, undefined);
      throw e;
    }
    entries.push(...page.entries);
    at = page.cursor;
    if (!page.has_more) return { cursor: at, entries, fresh: false, more: false };
  }
  return { cursor: at, entries, fresh: false, more: true };
}

/** Runs `fn` on each item, at most `limit` at a time, keeping the order. */
async function each<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

/** `path` and every folder above it: '/a/b/c.pdf' → '/a/b/c.pdf', '/a/b', '/a'. */
function selfAndAbove(path: string): string[] {
  const out: string[] = [];
  for (let p = path; p && p !== '/'; p = p.slice(0, p.lastIndexOf('/'))) out.push(p);
  return out;
}

/**
 * What changed for the watched files: from the feed when it is due, what was answered before and
 * not saved, and lookups by id for the files the feed may not cover. `allow` says how many of the
 * lookups wanted the asking person may make now.
 */
export async function changes(s: Session, roots: Roots, watched: WatchedFile[], now: number, allow: (wanted: number) => number): Promise<ChangesReply> {
  const resolved: Resolved[] = await resolveRoots(s, roots);
  const signature = ROOT_KINDS.map((k) => roots[k]?.id ?? '').join('|');
  const held = watches.get(s.cacheKey);
  const w: Watch = held?.roots === signature ? held : { roots: signature, cursors: new Map(), checked: new Map(), told: new Map(), readAt: 0, gen: 0, moved: 0 };
  const gen = w.gen;
  // a chosen folder the account can't reach: a file in it would look gone, so nothing is reported gone
  let unsure = resolved.some((r) => r.pathLower === null);
  let more = false;
  let restarted = false;
  let cursors: Map<string, string> | undefined;
  const entries: Meta[] = [];

  if (now - w.readAt >= FEED_EVERY_MS) {
    w.readAt = now; // claimed now, so a request arriving meanwhile on this instance doesn't read the same cursor again
    keep(s.cacheKey, w);
    cursors = new Map();
    const reads = await Promise.all(resolved.map(async (r) => {
      if (r.pathLower === null) return undefined;
      try {
        return { id: r.folder.id, read: await readFeed(s, r.folder.id, w.cursors.get(r.folder.id)) };
      } catch (e) {
        // the folder went between looking it up and reading its feed (409 path)
        if (e instanceof DropboxError && e.kind === 'not_found') return undefined;
        throw e;
      }
    }));
    for (const [n, got] of reads.entries()) {
      if (!got) {
        if (resolved[n].pathLower !== null) unsure = true;
        continue;
      }
      cursors.set(got.id, got.read.cursor);
      restarted ||= got.read.fresh;
      more ||= got.read.more;
      entries.push(...got.read.entries);
    }
  }

  // Each watched file once, by id; the paths they were last seen at, lower-cased as Dropbox's path_lower is
  const byId = new Map<string, WatchedFile>();
  for (const f of watched) if (!byId.has(f.id)) byId.set(f.id, f);
  const lower = (p: string) => p.toLowerCase();
  const watchedPaths = new Set([...byId.values()].flatMap((f) => (f.path ? [lower(f.path)] : [])));

  // The feed, in order, as Dropbox says to apply it: a file entry puts that file at its path, a
  // deletion removes its path and everything under it
  const seen = new Map<string, { file: DropboxFile; pathLower: string }>();
  const atPath = new Map<string, DropboxFile>(); // files the feed puts where a watched file was last seen
  const deleted = new Set<string>();
  const landed = new Map<string, string>(); // every file the feed puts at a path, by that path: its id
  const under = (p: string, top: string) => p === top || p.startsWith(`${top}/`);
  for (const m of entries) {
    if (m['.tag'] === 'deleted') {
      const top = m.path_lower;
      if (!top) continue;
      deleted.add(top);
      for (const p of atPath.keys()) if (under(p, top)) atPath.delete(p);
      for (const p of landed.keys()) if (under(p, top)) landed.delete(p);
      for (const [id, got] of seen) if (under(got.pathLower, top)) seen.delete(id);
      continue;
    }
    if (m['.tag'] === 'file' && m.path_lower && m.id) landed.set(m.path_lower, m.id);
    const e = shown(resolved, m);
    if (e?.kind !== 'file' || !m.path_lower) continue;
    if (watchedPaths.has(m.path_lower)) atPath.set(m.path_lower, e);
    if (byId.has(e.id)) seen.set(e.id, { file: e, pathLower: m.path_lower });
  }
  // A deletion read now concerns every file found at or under it, and a file the feed puts at a
  // path concerns the file found there before, whether or not this request asks about them: such a
  // file is no longer checked, and what was answered about it is forgotten, so the next request
  // that asks looks it up by id. Otherwise a browser still sending a path from before a lost rename
  // would be told the rename again from memory after the renamed file was deleted or moved out, and
  // its row would never be marked missing.
  const hit = (p: string) => !!p && selfAndAbove(p).some((a) => deleted.has(a));
  const taken = (id: string, p: string) => hit(p) || (!!p && landed.has(p) && landed.get(p) !== id);
  if (deleted.size || landed.size) {
    w.moved++;
    for (const [id, p] of w.checked) if (taken(id, p)) w.checked.delete(id);
    for (const [id, t] of w.told) if (t.kind === 'seen' && taken(id, t.pathLower)) (w.told.delete(id), w.checked.delete(id));
  }
  const moved = w.moved; // a feed read elsewhere from here on keeps this request's lookups from counting as checked

  // Files the feed may have moved, removed or replaced: a deletion at or above where each was last
  // seen, or another file there now. Each is looked up by id, as is every file not yet checked, and
  // every file its browser knows nothing about. A checked file whose browser's facts differ from
  // what was answered gets the same answer again.
  const checked = restarted ? new Map<string, string>() : w.checked;
  const answered = new Map<string, Told>([...seen].map(([id, got]) => [id, { kind: 'seen', ...got }]));
  const suspects: string[] = [];
  const unchecked: string[] = [];
  for (const f of byId.values()) {
    if (seen.has(f.id)) continue;
    const p = f.path ? lower(f.path) : '';
    const there = p ? atPath.get(p) : undefined;
    const t = w.told.get(f.id);
    if (p && (hit(p) || (there && there.id !== f.id))) suspects.push(f.id);
    else if (!checked.has(f.id)) unchecked.push(f.id);
    else if (t && differs(f, t)) {
      if (t.kind === 'seen' && !inside(resolved, t.pathLower)) suspects.push(f.id); // its folder isn't chosen, or can't be reached, now
      else if (t.kind === 'seen') answered.set(f.id, t);
      else if (!unsure) answered.set(f.id, { kind: 'gone', ...(t.candidate && inside(resolved, t.candidate.pathLower) ? { candidate: t.candidate } : {}) });
    } else if (!f.path && !f.missing) suspects.push(f.id);
  }
  const queue = [...suspects, ...unchecked];
  const room = queue.length ? allow(Math.min(queue.length, LOOKUPS_MAX)) : 0;
  const lookNow = queue.slice(0, room);
  const later = queue.slice(room);
  if (later.length) more = true;

  let asked = lookNow.length;
  let nothing = 0;
  const found = await each(lookNow, AT_ONCE, (id) => lookup(s, id));
  const done = new Map([...seen].map(([id, got]) => [id, got.pathLower]));
  const gone: WatchedFile[] = [];
  for (const [n, id] of lookNow.entries()) {
    const m = found[n];
    if (!m) nothing++;
    const e = m && m.id === id ? shown(resolved, m) : undefined;
    if (e?.kind === 'file') {
      answered.set(id, { kind: 'seen', file: e, pathLower: m!.path_lower! });
      done.set(id, m!.path_lower!);
    } else if (!unsure) gone.push(byId.get(id)!);
  }
  // a different file where a gone one was last seen: from the feed, or looked up by that path,
  // and only when that path is inside a chosen folder, so nothing outside is ever asked about
  const candidates = await each(gone, AT_ONCE, async (f): Promise<Placed | undefined> => {
    const p = lower(f.path);
    const there = atPath.get(p);
    if (there) return there.id !== f.id ? { file: there, pathLower: p } : undefined;
    if (!inside(resolved, p)) return undefined;
    asked++;
    const m = await lookup(s, f.path);
    if (!m) nothing++;
    const e = m ? shown(resolved, m) : undefined;
    return e?.kind === 'file' && e.id !== f.id ? { file: e, pathLower: m!.path_lower! } : undefined;
  });
  for (const [n, f] of gone.entries()) {
    answered.set(f.id, { kind: 'gone', ...(candidates[n] ? { candidate: candidates[n] } : {}) });
    done.set(f.id, '');
  }
  if (nothing) console.error(`[files] changes: Dropbox had nothing for ${nothing} of the ${asked} ids and paths looked up`);

  // Everything worked: the cursors move on, and what was checked counts as checked
  if (cursors) {
    w.cursors = cursors;
    if (restarted) {
      w.checked = new Map();
      w.gen++;
    }
  }
  if ((w.gen === gen || restarted) && w.moved === moved) {
    for (const [id, p] of done) {
      w.checked.delete(id); // to the newest end, so the longest unchecked go first
      w.checked.set(id, p);
    }
  }
  for (const id of later) w.checked.delete(id); // files the feed pointed at but this request had no room to look up
  trim(w.checked, CHECKED_MAX);
  // an answer is remembered while the browser's facts differ from it, and forgotten once they agree
  for (const f of byId.values()) {
    const t = answered.get(f.id) ?? w.told.get(f.id);
    if (!t) continue;
    w.told.delete(f.id);
    if (differs(f, t)) w.told.set(f.id, t);
  }
  trim(w.told, TOLD_MAX);
  keep(s.cacheKey, w);
  const since = new Date(now).toISOString();
  const reply = [...answered].map(([id, t]): FileChange => (t.kind === 'seen' ? { kind: 'seen', file: t.file } : { kind: 'gone', id, since, ...(t.candidate ? { candidate: t.candidate.file } : {}) }));
  return { changes: reply, more };
}
