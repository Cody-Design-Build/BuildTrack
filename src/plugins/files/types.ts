// The Files plugin's records, and the data as it sees it. Only files someone tagged or linked
// become records; every other file is listed from the records that hold it (fileUses/v1).
import type { Db } from '../../data';
import type { RecordRef } from '../../core/notes/types';
import type { Slot } from '../../colors';

/**
 * One file with tags or links. Its id says where the file lives and is its id there:
 * 'stored:<fileId>' for a file BuildTrack stores, 'dropbox:id:…' for a Dropbox file (later). Name,
 * path, size and modified are a last-known copy, for showing and searching. Tags stay inside it:
 * two people tagging one file at the same moment keep one of the two tags, which is rare, shows,
 * and is one click to redo. `updated` changes with every tag and link, so the file's History
 * lists them all.
 */
export interface FileRef {
  id: string;
  name: string;
  path: string; // '' for a stored file
  size: number;
  modified: string; // ISO; when a stored file was uploaded
  tags: string[]; // FileTag ids
  updated: string; // ISO
}

/**
 * A file linked to a record (a job, person, company or document). Its own record, so two people
 * linking one file at once keep both links. Its id is `${file}|${collection}:${id}`, so linking
 * the same pair twice is one record. A link to a record deleted since is kept and ignored.
 */
export interface FileLink {
  id: string;
  file: string; // FileRef id
  to: RecordRef;
}

/** One of the company's tags. The colour is a theme colour slot, never a fixed colour; agents read the description. */
export interface FileTag {
  id: string;
  name: string;
  color: Slot;
  description: string;
}

/** Core's lists plus the Files plugin's own, which only this plugin can name. */
export type FilesDb = Db & { fileRefs: FileRef[]; fileLinks: FileLink[]; fileTags: FileTag[] };
