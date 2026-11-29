// The company's folder check, for any member: several job folders read in one request, so a
// company of hundreds of jobs is a few requests, not one each. The Files plugin decides what
// doesn't fit (src/plugins/files/check.ts); this reads only what that needs: where each folder is,
// the chosen folder it is in, and what is directly in it. Nothing is written.
//
// Only inside the chosen folders, as ./confine.ts does it: every folder is looked up by id first,
// then the chosen folders (after the items, never alongside them), and a folder is listed only when
// its path is inside one; every entry listed is checked against them too. A folder outside, one
// Dropbox doesn't have and an id that isn't a folder all get `outside` after the same one call.
//
// Dropbox calls, with R chosen folders and k folders asked about (at most CHECK_MAX): k lookups,
// R for the chosen folders, and one page of list_folder for each folder inside: at most 2k + R.
// The request counts once against the person's allowance (./throttle.ts), and each folder takes
// two of their second allowance (its lookup and its page), the one `changes` and `jobFolder` draw
// on. Folders it has no room for come back `later`, with how many seconds until there is.
import { CHECK_MAX, type CheckReply, type DropboxEntry, type FolderLook, type Roots } from './api';
import { inside, lookup, resolveRoots, type Meta } from './confine';
import { call, type Session } from './dropbox';
import { shown } from './browse';
import { LOOKUPS_PER_SECOND } from './throttle';

/** Entries of one job folder a check reads: one page, Dropbox's largest. */
export const CHECK_ENTRIES = 2000;
/** What one folder costs of the second allowance: its lookup and its page. */
export const CHECK_COST = 2;
/** Dropbox calls one person's `check` may make for job folders: CHECK_BURST at once, then CHECK_PER_SECOND. Its own, so a company check never slows that person's `changes`. */
export const CHECK_BURST = 300;
export const CHECK_PER_SECOND = 5;

interface ListPage { entries: Meta[]; has_more: boolean }

/** The job folders asked about (ids), each listed, outside or later; `allow` takes up to the lookups wanted from the person's second allowance and says how many it granted. */
export async function checkFolders(s: Session, roots: Roots, ids: string[], allow: (wanted: number) => number): Promise<CheckReply> {
  const unique = [...new Set(ids)].slice(0, CHECK_MAX);
  const room = Math.floor(allow(CHECK_COST * unique.length) / CHECK_COST);
  const now = unique.slice(0, room);
  const later: FolderLook[] = unique.slice(room).map((id) => ({ id, state: 'later' }));
  const retry = later.length ? { retryAfter: Math.ceil((CHECK_COST * later.length) / LOOKUPS_PER_SECOND) } : {};
  if (!now.length) return { folders: later, ...retry };

  const metas = await Promise.all(now.map((id) => lookup(s, id)));
  const resolved = await resolveRoots(s, roots);
  const looks = await Promise.all(now.map(async (id, n): Promise<FolderLook> => {
    const m = metas[n];
    const root = m && m.id === id && m['.tag'] === 'folder' ? inside(resolved, m.path_lower) : undefined;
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
