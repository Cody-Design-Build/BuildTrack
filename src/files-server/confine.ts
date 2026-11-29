// Confinement: BuildTrack shows only what is inside the folders an owner or admin chose. Every
// operation that takes a Dropbox id, and every list of results, decides with `inside`.
//
// Dropbox metadata has no parent id, so ancestry is checked by path: the item and then the chosen
// folders are looked up by id in the same request, under the same path root, and the item's
// path_lower must equal a chosen folder's or start with it plus "/", compared exactly as Dropbox
// wrote them (folding case again could only add matches, such as the Kelvin sign to "k"). Both
// paths are read now, so renaming or moving a chosen folder never breaks the check. The chosen
// folders are read after the item: a chosen folder renamed, and a look-alike made in its place
// with a private file moved in, after the folders were read, would otherwise pass. A null
// path_lower (an item that "is not mounted", files.Metadata in Dropbox's API reference) is
// refused, and so is a path that isn't absolute or has an empty, "." or ".." segment.
import type { Folder, RootKind, Roots } from './api';
import { ROOT_KINDS } from './api';
import { call, DropboxError, type Session } from './dropbox';

/**
 * Metadata as Dropbox returns it, with the fields BuildTrack reads. `.tag` is there where the
 * field is the polymorphic files.Metadata (get_metadata, list_folder, search), and not where it is
 * files.FileMetadata (get_temporary_link, get_thumbnail_batch).
 */
export interface Meta {
  '.tag'?: 'file' | 'folder' | 'deleted';
  id?: string;
  name: string;
  path_lower?: string | null;
  path_display?: string | null;
  size?: number;
  server_modified?: string;
}

/** A chosen folder as this request found it: its lower-case path now, or null when the account can't reach it. */
export interface Resolved {
  kind: RootKind;
  folder: Folder;
  pathLower: string | null;
}

/** Why an id was refused. The same words whether it is outside the folders or not in Dropbox at all, so a refusal says nothing about what lies outside. */
export class Outside extends Error {
  constructor() {
    super('That isn\'t in the Dropbox folders BuildTrack shows. An owner or admin chooses them in Settings → Files.');
  }
}

const wellFormed = (p: string) => p.startsWith('/') && p.slice(1).split('/').every((s) => s !== '' && s !== '.' && s !== '..');

/** The chosen folder `pathLower` is in (or is), the deepest when chosen folders nest; undefined when it is in none. */
export function inside(roots: readonly Resolved[], pathLower: string | null | undefined): RootKind | undefined {
  if (typeof pathLower !== 'string' || !wellFormed(pathLower)) return undefined;
  let best: { kind: RootKind; depth: number } | undefined;
  for (const { kind, pathLower: root } of roots) {
    if (root === null || !wellFormed(root)) continue;
    if ((pathLower === root || pathLower.startsWith(`${root}/`)) && (!best || root.length > best.depth)) best = { kind, depth: root.length };
  }
  return best?.kind;
}

/** Whether `pathLower` is a chosen folder itself, not just inside one. */
export const isChosen = (roots: readonly Resolved[], pathLower: string | null | undefined) => typeof pathLower === 'string' && roots.some((r) => r.pathLower === pathLower);

/** An item by id, or null when Dropbox has nothing there for this account. Anything else Dropbox says is thrown. */
export async function lookup(s: Session, id: string): Promise<Meta | null> {
  try {
    return await call<Meta>(s, 'files/get_metadata', { path: id });
  } catch (e) {
    if (e instanceof DropboxError && e.kind === 'not_found') return null;
    throw e;
  }
}

/**
 * Each chosen folder looked up by id now. One the account can't reach (gone, or refused to it) has
 * a null path and its stored name; a refused connection, a rate limit or an outage is thrown.
 */
export function resolveRoots(s: Session, roots: Roots): Promise<Resolved[]> {
  return Promise.all(ROOT_KINDS.flatMap((kind) => {
    const stored = roots[kind];
    if (!stored) return [];
    return [call<Meta>(s, 'files/get_metadata', { path: stored.id }).then(
      (m): Resolved => (m['.tag'] === 'folder' && m.path_lower
        ? { kind, folder: { id: stored.id, name: m.name, path: m.path_display ?? stored.path }, pathLower: m.path_lower }
        : { kind, folder: stored, pathLower: null }),
      (e: unknown): Resolved => {
        if (e instanceof DropboxError && (e.kind === 'not_found' || e.kind === 'refused')) return { kind, folder: stored, pathLower: null };
        throw e;
      },
    )];
  }));
}

/** The item with this id, when it is inside a chosen folder: looked up, then the chosen folders, or Outside. */
export async function confined(s: Session, roots: Roots, id: string): Promise<{ meta: Meta; root: RootKind; resolved: Resolved[] }> {
  const meta = await lookup(s, id);
  // looked up even when the item isn't there, so a missing id and one outside take the same calls
  const resolved = await resolveRoots(s, roots);
  const root = meta && meta['.tag'] !== 'deleted' ? inside(resolved, meta.path_lower) : undefined;
  if (!meta || !root) throw new Outside();
  return { meta, root, resolved };
}
