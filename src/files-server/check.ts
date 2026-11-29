// The company's folder check, for any member: several job folders read in one request, so a
// company of hundreds of jobs is a few requests, not one each. The Files plugin decides what
// doesn't fit (src/plugins/files/check.ts); this reads only what that needs: where each folder is,
// the chosen folder it is in, and what is directly in it. Nothing is written.
//
// Only inside the chosen folders, as ./confine.ts does it: every folder is looked up by id first,
// then the chosen folders (after the items, never alongside them), and a folder is listed only when
// its path is inside one; every entry listed is checked against them too. A folder outside, one
// Dropbox doesn't have, an id that isn't a folder and a chosen folder itself (a job's folder is
// inside one, never one) all get `outside` after the same one call.
//
// Dropbox calls, with R chosen folders and k folders asked about (at most CHECK_MAX): k lookups,
// R for the chosen folders, and one page of list_folder for each folder inside: at most 2k + R.
// The request counts once against the person's allowance (./throttle.ts), and each folder takes
// one from an allowance of its own (CHECK_BURST below), which nothing else draws on. Folders it has
// no room for come back `later`, with how many seconds until there is.
import { CHECK_MAX, type CheckReply, type DropboxEntry, type FolderLook, type Roots } from './api';
import { inside, isChosen, lookup, resolveRoots, type Meta } from './confine';
import { call, type Session } from './dropbox';
import { shown } from './browse';

/** Entries of one job folder a check reads: one page, Dropbox's largest. */
export const CHECK_ENTRIES = 2000;
/**
 * Job folders one person's `check` may read: CHECK_BURST at once, then CHECK_PER_SECOND. Its own
 * allowance, so a company check never slows that person's `changes`, `jobFolder` or uploads. A
 * folder costs at most two Dropbox calls (its lookup and its page): 150 at once reads 150 job
 * folders straight away and 200 in under half a minute, and 2 a second holds a loop to about 240
 * calls a minute for folders, plus its requests' chosen folders (scripts/files-check.test.ts).
 */
export const CHECK_BURST = 150;
export const CHECK_PER_SECOND = 2;

interface ListPage { entries: Meta[]; has_more: boolean }

/** The job folders asked about (ids), each listed, outside or later; `allow` takes up to the folders wanted from the person's allowance for checks (CHECK_BURST) and says how many it granted. */
export async function checkFolders(s: Session, roots: Roots, ids: string[], allow: (wanted: number) => number): Promise<CheckReply> {
  const unique = [...new Set(ids)].slice(0, CHECK_MAX);
  const room = allow(unique.length);
  const now = unique.slice(0, room);
  const later: FolderLook[] = unique.slice(room).map((id) => ({ id, state: 'later' }));
  const retry = later.length ? { retryAfter: Math.ceil(later.length / CHECK_PER_SECOND) } : {};
  if (!now.length) return { folders: later, ...retry };

  const metas = await Promise.all(now.map((id) => lookup(s, id)));
  const resolved = await resolveRoots(s, roots);
  const looks = await Promise.all(now.map(async (id, n): Promise<FolderLook> => {
    const m = metas[n];
    // a job's folder is inside a chosen folder, never one: a chosen folder is refused like one outside
    const root = m && m.id === id && m['.tag'] === 'folder' && !isChosen(resolved, m.path_lower) ? inside(resolved, m.path_lower) : undefined;
    if (!m || !root) return { id, state: 'outside' };
    const page = await call<ListPage>(s, 'files/list_folder', { path: id, limit: CHECK_ENTRIES });
    // listed after the chosen folders were read: an entry moved out meanwhile is left out
    const entries = page.entries.flatMap((e): DropboxEntry[] => {
      const got = shown(resolved, e);
      return got ? [got] : [];
    });
    return { id, state: 'listed', folder: { id, name: m.name, path: m.path_display ?? '' }, root, entries, more: page.has_more };
  }));
  return { folders: [...looks, ...later], ...retry };
}
