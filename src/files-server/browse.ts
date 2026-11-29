// Browsing the company's Dropbox for any member: list a folder, search, one item's facts,
// thumbnails, and a temporary link to open a file. Only inside the chosen folders: each takes ids
// that go through ./confine.ts, and every result Dropbox returns is filtered by it.
//
// Routes and fields, from Dropbox's API reference (docs.dropboxapi.com/dropbox-api/api-reference/
// user-endpoints/files/<route>): get_metadata, list_folder, list_folder/continue, search_v2,
// search/continue_v2, get_thumbnail_batch (an RPC route on the content host) and
// get_temporary_link. File bytes never pass through here, except thumbnails, which are small.
import { SEARCH_MAX, type DropboxEntry, type DropboxFile, type ListReply, type Roots, type RootKind, type SearchReply, type ThumbnailSize, type ThumbnailsReply, type LinkReply } from './api';
import { confined, inside, lookup, Outside, resolveRoots, type Meta, type Resolved } from './confine';
import { call, CONTENT, type Session } from './dropbox';
import { Remembered } from './remembered';

/** Dropbox converts these to thumbnails, up to 20 MB (files/get_thumbnail_batch). */
const THUMBNAIL_TYPES = new Set(['jpg', 'jpeg', 'png', 'tiff', 'tif', 'gif', 'webp', 'ppm', 'bmp']);
const THUMBNAIL_BYTES = 20_000_000; // Dropbox says 20MB; the smaller reading, so none is asked for that it refuses
const SIZES: Record<ThumbnailSize, string> = { small: 'w128h128', large: 'w960h640' };
/** Entries a folder lists at most: a folder of 5,000 is three pages; past this the list stops. */
export const LIST_MAX = 10_000;

/** Files shown to members as inside, by connection: thumbnails needn't look them up again. */
export const shownFiles = new Remembered();
const remember = (s: Session, entries: DropboxEntry[]) => shownFiles.add(s.cacheKey, entries.filter((e) => e.kind === 'file').map((e) => e.id));

const extension = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** Dropbox's metadata as BuildTrack shows it, inside `root`. */
export function entryOf(m: Meta, root: RootKind, kind: 'file' | 'folder'): DropboxEntry {
  const base = { id: m.id ?? '', name: m.name, path: m.path_display ?? '', root };
  if (kind === 'folder') return { kind: 'folder', ...base };
  const size = m.size ?? 0;
  return { kind: 'file', ...base, size, modified: m.server_modified ?? '', thumbnail: THUMBNAIL_TYPES.has(extension(m.name)) && size < THUMBNAIL_BYTES };
}

/** A tagged item from get_metadata, list_folder or search, if it is inside a chosen folder. */
export function shown(resolved: Resolved[], m: Meta): DropboxEntry | undefined {
  const root = inside(resolved, m.path_lower);
  if (!root || !m.id || (m['.tag'] !== 'file' && m['.tag'] !== 'folder')) return undefined;
  return entryOf(m, root, m['.tag']);
}

const byName = (a: DropboxEntry, b: DropboxEntry) =>
  a.kind !== b.kind ? (a.kind === 'folder' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

interface ListPage { entries: Meta[]; cursor: string; has_more: boolean }

/** The chosen folders, each reachable or not (`folder` ''); or a folder inside one and everything in it, every page. */
export async function list(s: Session, roots: Roots, folder: string): Promise<ListReply> {
  if (!folder) {
    const resolved = await resolveRoots(s, roots);
    return { folder: null, roots: resolved.map((r) => ({ kind: r.kind, folder: r.folder, reachable: r.pathLower !== null })), entries: [] };
  }
  const { meta, root, resolved } = await confined(s, roots, folder);
  if (meta['.tag'] !== 'folder') throw new Outside();
  const entries: DropboxEntry[] = [];
  let page = await call<ListPage>(s, 'files/list_folder', { path: folder, limit: 2000 });
  for (;;) {
    for (const m of page.entries) {
      const e = shown(resolved, m);
      if (e) entries.push(e);
    }
    if (!page.has_more || entries.length >= LIST_MAX) break;
    page = await call<ListPage>(s, 'files/list_folder/continue', { cursor: page.cursor });
  }
  remember(s, entries);
  return {
    folder: { id: folder, name: meta.name, path: meta.path_display ?? '' },
    root,
    roots: resolved.map((r) => ({ kind: r.kind, folder: r.folder, reachable: r.pathLower !== null })),
    entries: entries.sort(byName),
  };
}

interface SearchPage { matches: { metadata: { '.tag': string; metadata?: Meta } }[]; has_more: boolean; cursor?: string | null }

/** Files and folders matching `query` inside each reachable chosen folder, each once, at most SEARCH_MAX. */
export async function search(s: Session, roots: Roots, query: string): Promise<SearchReply> {
  const resolved = await resolveRoots(s, roots);
  let more = false;
  const pages = await Promise.all(resolved.filter((r) => r.pathLower !== null).map(async (r) => {
    const found: Meta[] = [];
    let page = await call<SearchPage>(s, 'files/search_v2', { query, options: { path: r.folder.id, max_results: 100 } });
    for (;;) {
      for (const m of page.matches) if (m.metadata['.tag'] === 'metadata' && m.metadata.metadata) found.push(m.metadata.metadata);
      if (!page.has_more || !page.cursor) break;
      if (found.length >= SEARCH_MAX) {
        more = true;
        break;
      }
      page = await call<SearchPage>(s, 'files/search/continue_v2', { cursor: page.cursor });
    }
    return found;
  }));
  // Dropbox may return one item twice across pages, and chosen folders can nest: each id once
  const seen = new Set<string>();
  const entries: DropboxEntry[] = [];
  for (const m of pages.flat()) {
    const e = shown(resolved, m);
    if (e && !seen.has(e.id)) {
      seen.add(e.id);
      entries.push(e);
    }
  }
  if (entries.length > SEARCH_MAX) more = true;
  remember(s, entries.slice(0, SEARCH_MAX));
  return { entries: entries.slice(0, SEARCH_MAX), more };
}

/** One item's facts now, by id, when it is inside a chosen folder. */
export async function file(s: Session, roots: Roots, id: string): Promise<{ entry: DropboxEntry }> {
  const { meta, resolved } = await confined(s, roots, id);
  const entry = shown(resolved, meta);
  if (!entry) throw new Outside();
  remember(s, [entry]);
  return { entry };
}

type ThumbnailEntry = { '.tag': 'success'; metadata: Meta; thumbnail: string } | { '.tag': string };

/**
 * Thumbnails of up to 25 images by id. Only files inside the chosen folders are sent to Dropbox to
 * be made: Dropbox takes longer to make a thumbnail than to refuse a missing id, so sending an
 * outside id would show that it exists. An id this instance recently showed as inside (shownFiles)
 * is sent as it is; any other is looked up first, then the chosen folders (as in confined). Each
 * answer's metadata is checked against the chosen folders read in this request, and one naming a
 * file that wasn't sent is dropped, so a file that has moved out since it was shown gets nothing.
 */
export async function thumbnails(s: Session, roots: Roots, ids: string[], size: ThumbnailSize): Promise<ThumbnailsReply> {
  const unique = [...new Set(ids)];
  const known = unique.filter((id) => shownFiles.has(s.cacheKey, id));
  const cold = unique.filter((id) => !known.includes(id));
  const metas = await Promise.all(cold.map((id) => lookup(s, id)));
  const resolved = await resolveRoots(s, roots);
  const sent = new Set([...known, ...cold.filter((id, n) => metas[n]?.['.tag'] === 'file' && metas[n]?.id === id && inside(resolved, metas[n]?.path_lower))]);
  if (!sent.size) return { thumbnails: [] };
  const batch = await call<{ entries: ThumbnailEntry[] }>(s, 'files/get_thumbnail_batch', { entries: [...sent].map((path) => ({ path, format: 'jpeg', size: SIZES[size], mode: 'bestfit' })) }, CONTENT);
  // paired by the metadata's id, not by position: Dropbox doesn't promise the order
  const out: ThumbnailsReply['thumbnails'] = [];
  for (const e of batch.entries) {
    if (e['.tag'] !== 'success' || !('thumbnail' in e) || !e.metadata.id || !sent.has(e.metadata.id)) continue;
    if (inside(resolved, e.metadata.path_lower)) out.push({ id: e.metadata.id, jpeg: e.thumbnail });
  }
  return { thumbnails: out };
}

/** A temporary link to a file inside a chosen folder: confined first, then made, then its metadata checked again against the chosen folders looked up again. */
export async function link(s: Session, roots: Roots, id: string): Promise<LinkReply> {
  const { meta } = await confined(s, roots, id);
  if (meta['.tag'] !== 'file') throw new Outside();
  const got = await call<{ metadata: Meta; link: string }>(s, 'files/get_temporary_link', { path: id });
  // the file may have moved out between the two calls, or a chosen folder been swapped for a look-alike
  const root = got.metadata.id === id ? inside(await resolveRoots(s, roots), got.metadata.path_lower) : undefined;
  if (!root) throw new Outside();
  return { url: got.link, entry: entryOf(got.metadata, root, 'file') as DropboxFile };
}
