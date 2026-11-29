// Adding one file to a record's attachments: to where a plugin sends them (Files: the job's Dropbox
// folder) when there is such a place, else to BuildTrack's own store as before. A file the place
// doesn't take is stored instead, and the note says why and where it is, so a failure there never
// loses it. Kept apart from Attachments.tsx so the tests can run it without a browser.
import type { StoredFile } from '../data';
import type { UploadTarget } from '../plugins/sdk';

/**
 * What the record keeps, and what to tell the person (a `problem` when the file isn't where it was
 * meant to go). `duplicate`: the record already holds this file (Dropbox gave back the identical
 * file already in the folder), so it isn't added again.
 */
export interface Attached { file: StoredFile; note?: { text: string; problem?: boolean }; duplicate?: boolean }

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `has`: whether the record already holds a file, by id. */
export async function attachFile(file: File, target: UploadTarget | undefined, store: (file: File) => Promise<StoredFile>, onStatus: (words: string) => void = () => {}, has: (fileId: string) => boolean = () => false): Promise<Attached> {
  if (!target) return { file: await store(file) };
  let why: string;
  try {
    const sent = await target.send(file, onStatus);
    if (has(sent.file.fileId)) return { file: sent.file, duplicate: true, note: { text: `${file.name} is already attached.` } };
    return { file: sent.file, note: { text: sent.saved } };
  } catch (e) {
    why = words(e);
  }
  onStatus(`Saving ${file.name} in BuildTrack…`);
  try {
    return { file: await store(file), note: { text: `${file.name} couldn't go to ${target.label}. ${why} It's saved in BuildTrack instead.`, problem: true } };
  } catch (e) {
    throw new Error(`${file.name} couldn't go to ${target.label} (${why}) or be saved in BuildTrack (${words(e)}). It isn't attached: add it again.`);
  }
}

/**
 * The record's attachments with `added` after them, as saved when an upload ends: applied to the
 * record as it is then, so a removal, a link or another person's file made meanwhile stays. A file
 * the record already holds, or one twice in `added`, is skipped; nothing to add returns `current`.
 */
export function withAdded(current: StoredFile[], added: StoredFile[]): StoredFile[] {
  const fresh = added.filter((f, i) => !current.some((c) => c.fileId === f.fileId) && added.findIndex((g) => g.fileId === f.fileId) === i);
  return fresh.length ? [...current, ...fresh] : current;
}

/**
 * The record's attachments without the row drawn at `at` (holding `fileId`): exactly one row, even
 * when old data holds the same file twice. When the list changed since it was drawn, the first row
 * holding that file; none, when it is gone already.
 */
export function withoutOne(current: StoredFile[], at: number, fileId: string): StoredFile[] {
  const i = current[at]?.fileId === fileId ? at : current.findIndex((f) => f.fileId === fileId);
  return i < 0 ? current : current.filter((_, j) => j !== i);
}

/** A change to a record's attachments, applied to them as they are when it is saved (inside `update()`). */
export type AttachmentsChange = (current: StoredFile[]) => StoredFile[];

/**
 * Applies `change` to a record's attachments (`current`; undefined when the record is gone) and
 * saves the result with `put`, or returns `d` itself when the change adds or removes nothing: then
 * nothing is saved, the record keeps its time, and History gets no entry.
 */
export function changeAttachments<D>(d: D, current: StoredFile[] | undefined, change: AttachmentsChange, put: (next: StoredFile[]) => D): D {
  if (!current) return d;
  const next = change(current);
  return next === current ? d : put(next);
}
