// Standalone stored file helpers shared between the kernel (Local Files upload) and the Files
// plugin. Pure: no React or browser APIs, so server code and tests can run it too.
import type { Db, StoredFile } from '../../data';
import type { Notable, RecordRef } from '../notes/types';
import { recordOf } from '../notes/notes';
import { describedAs } from '../history/described';

/** Minimal shape of a standalone stored file metadata record (`fileRefs`). */
export interface StoredFileRefRecord {
  id: string;
  name: string;
  path: string;
  size: number;
  modified: string;
}

/** Minimal shape of a file-to-record link (`fileLinks`). */
export interface StoredFileLinkRecord {
  id: string;
  file: string;
  to: RecordRef;
}

/** Minimal shape of a file tagging record (`fileTaggings`). */
export interface StoredFileTaggingRecord {
  id: string;
  file: string;
  tag: string;
}

/** Kernel-safe view of Db with optional standalone file lists. */
export type StoredFilesDb = Db & {
  fileRefs?: StoredFileRefRecord[];
  fileLinks?: StoredFileLinkRecord[];
  fileTaggings?: StoredFileTaggingRecord[];
};

/** A stored file's id in fileLinks / fileRefs / fileTaggings records. */
export const storedRefId = (fileId: string) => `stored:${fileId}`;
export const isStored = (ref: string) => ref.startsWith('stored:');

/** A link's id: the same file and record always make the same link. */
export const linkId = (file: string, to: RecordRef) => `${file}|${to.collection}:${to.id}`;

/** Attaches a standalone BuildTrack-stored file directly to a notable record (Job, Project, Person, Account, etc.). */
export function attachStoredFile<
  D extends Db & { fileRefs?: StoredFileRefRecord[]; fileLinks?: StoredFileLinkRecord[] },
>(db: D, notable: Notable[], file: StoredFile, to: RecordRef): D {
  const kind = notable.find((n) => n.collection === to.collection);
  const record = kind && recordOf(db, to);
  if (!kind || !record) return db;

  const ref = storedRefId(file.fileId);
  const existingRefs = db.fileRefs ?? [];
  const haveRef = existingRefs.some((r) => r.id === ref);
  const nextRefs = haveRef
    ? existingRefs
    : [...existingRefs, { id: ref, name: file.name, path: '', size: file.size, modified: file.uploaded }];

  const id = linkId(ref, to);
  const existingLinks = db.fileLinks ?? [];
  const haveLink = existingLinks.some((l) => l.id === id);
  const nextLinks = haveLink
    ? existingLinks
    : [...existingLinks, { id, file: ref, to: { collection: to.collection, id: to.id } }];

  if (nextRefs === existingRefs && nextLinks === existingLinks && db.fileRefs && db.fileLinks) return db;
  const label = kind.label?.(record, db) || to.id;
  return describedAs(
    { ...db, fileRefs: nextRefs, fileLinks: nextLinks } as D,
    `Attached ${file.name} to ${label}`,
  );
}

/** Raw fileIds of standalone stored files kept in fileRefs and referenced by a link or tag (for filesInUse). */
export function standaloneStoredFileIds(
  db: Pick<StoredFilesDb, 'fileRefs' | 'fileLinks' | 'fileTaggings'>,
): string[] {
  const ids = new Set<string>();
  const refs = new Set((db.fileRefs ?? []).map((r) => r.id));
  for (const l of db.fileLinks ?? []) {
    if (isStored(l.file) && refs.has(l.file)) ids.add(l.file.slice('stored:'.length));
  }
  for (const t of db.fileTaggings ?? []) {
    if (isStored(t.file) && refs.has(t.file)) ids.add(t.file.slice('stored:'.length));
  }
  return [...ids];
}
