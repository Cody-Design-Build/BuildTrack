// The Files plugin's records, and the data as it sees it. A tag on a file and a link from a file
// are each their own record, so two people annotating one file at once never write the same
// record. Every other file is listed from the records that hold it (fileUses/v1).
import type { Db } from '../../data';
import type { RecordRef } from '../../core/notes/types';
import type { Slot } from '../../colors';

/**
 * Last-known facts about a file kept outside BuildTrack (Dropbox), for showing and searching: never
 * its tags or links. Its id says where the file lives and is its id there, 'dropbox:id:…'. A file
 * BuildTrack stores has none: its facts are in the record that holds it. Written when a Dropbox
 * file is first tagged or linked, and kept fresh from what Dropbox says (applyChanges).
 *
 * `missing`: a lookup by its id found it in none of the chosen folders (deleted in Dropbox, or moved
 * out of them), `since` when that was first found; name and path are where it was last seen.
 * `candidate` is the Dropbox id of a different file now at that path (same name, same folder),
 * which the panel offers as "Is this the same file?". Records saved before this field have none.
 *
 * `replaced`: the missing files whose tags and links were moved to this one (relinkFile), as they
 * were last known. A tag or link someone added to one of them during the relink lands on an id
 * with no facts; applyChanges brings those facts back, marked missing, so the row offers the same
 * relink. Records saved before this field have none.
 */
export interface FileRef {
  id: string;
  name: string;
  path: string;
  size: number;
  modified: string; // ISO
  missing?: { since: string; candidate?: string };
  replaced?: Omit<FileRef, 'replaced'>[];
}

/**
 * One tag on one file. Its id is `${file}|tag:${tagId}`, so tagging a file twice is one record and
 * two people tagging one file at once keep both tags. `file` is the file's id in this plugin:
 * 'stored:<fileId>' for a file BuildTrack stores (storedRefId).
 */
export interface FileTagging {
  id: string;
  file: string;
  tag: string; // FileTag id
}

/**
 * A file linked to a record (a job, person, company or document). Its id is
 * `${file}|${collection}:${id}`, so linking the same pair twice is one record. A link to a record
 * deleted since is kept and ignored.
 */
export interface FileLink {
  id: string;
  file: string;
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
export type FilesDb = Db & { fileRefs: FileRef[]; fileTaggings: FileTagging[]; fileLinks: FileLink[]; fileTags: FileTag[] };
