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

/**
 * A record's own folder in Dropbox: jobs first. Its id is `dropbox|${collection}:${id}`, so a
 * record has at most one, and two people making it at once write the same record with the same
 * contents. Dropbox ids, never paths: `folderId` survives the folder being renamed or moved by hand,
 * and `lastPath` is only where it was last seen, for showing. `subfolders` maps a template
 * subfolder's `id` (TemplateFolder) to the Dropbox id of the folder that holds it, so renaming
 * Plans to Drawings in Dropbox keeps it, shown as differing from the template.
 */
export interface RecordFolder {
  id: string;
  of: RecordRef;
  provider: 'dropbox';
  folderId: string;
  lastPath: string;
  subfolders: Record<string, string>;
  /** When the job was linked to this folder (ISO), to tell which of two jobs keeps a folder both were linked to (folderShare). Missing on links saved before it was kept: those count as earliest. */
  linked?: string;
}

/** One subfolder of a template: `id` stays when its name changes, so record folders keep pointing at the right Dropbox folder. */
export interface TemplateFolder {
  id: string;
  name: string;
  /** What goes in it, for people and agents. */
  holds: string;
}

/**
 * The company's template for the folders of one kind of record, its id the collection ('jobs').
 * `name` is a pattern such as '{address}' (folderName in ./folders.ts), and `subfolders` are made
 * inside each folder. Company data, edited in Settings → Files; every company starts with the
 * sample one (./sample.ts).
 */
export interface FolderTemplate {
  id: string;
  name: string;
  subfolders: TemplateFolder[];
  /**
   * Where files attached in BuildTrack go in a record's folder: by the list of the record they're
   * attached to ('bills', an AttachmentKind), the `id` of the subfolder (TemplateFolder). A kind
   * not here, or naming a subfolder the template no longer has, goes to the folder itself.
   * Templates saved before this field have none, read as the starter template's choices for the
   * subfolders they have (uploadsTo in ./folders.ts).
   */
  uploads?: Record<string, string>;
}

/**
 * One finding of the folder check (./check.ts) that someone chose to leave as it is. Its id is
 * `${recordFolderId(of)}|${finding}`, `finding` the finding's key (by Dropbox id or template
 * subfolder id, so a renamed file stays ignored), so ignoring it twice is one record and two people
 * ignoring two findings at once keep both. Its own record, not a field of RecordFolder: a job with
 * no folder has no RecordFolder, and every listing of the folder may rewrite that record.
 */
export interface FolderIgnore {
  id: string;
  of: RecordRef;
  finding: string;
}

/** Core's lists plus the Files plugin's own, which only this plugin can name. */
export type FilesDb = Db & { fileRefs: FileRef[]; fileTaggings: FileTagging[]; fileLinks: FileLink[]; fileTags: FileTag[]; recordFolders: RecordFolder[]; folderTemplates: FolderTemplate[]; folderIgnores: FolderIgnore[] };
