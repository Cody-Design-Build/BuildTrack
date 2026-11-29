// The folder check: what about a job's Dropbox folder doesn't fit the company's template, and what
// fixes it. Pure: no React, browser or Dropbox, so agents' tools can run the same rules.
//
// BuildTrack never moves, renames, deletes or overwrites anything in Dropbox. So a fix is one of:
// make a missing folder (the Files service's jobFolder), link a folder by its id, change
// BuildTrack's own records, or say what to move in Dropbox, which the person does there. Nothing
// changes until someone presses a fix, and each fix is one change in History. A finding left as it
// is gets a record of its own (FolderIgnore), found again by the finding's key, which names files
// and folders by Dropbox id, so a renamed loose file stays ignored.
import type { Job } from '../../data';
import type { RecordRef } from '../../core/notes/types';
import { describedAs } from '../../core/history/described';
import { plural } from '../../model';
import { CHECK_MAX, type CheckReply, type DropboxEntry, type DropboxFile, type Folder, type FolderLook, type RootKind } from '../../files-server/api';
import { folderOwner, folderShare, jobFolderOf, recordFolderId, subfolderStates } from './folders';
import type { FileRef, FilesDb, FolderIgnore, FolderTemplate, RecordFolder, TemplateFolder } from './types';

/**
 * What Dropbox showed of a job's folder: `listed`, where it is now, the chosen folder it is in
 * (`root`) and what is directly in it (`more` when that was only the first part), and the other job
 * whose folder it also is, if any (`sharedWith`, and `keepsShared` when this job keeps it:
 * folderShare); `gone`, refused as outside the chosen folders (moved out, or deleted: the two look
 * the same); or `none`, the job has no folder, with the folder in Jobs that fits it, if one does
 * (suggestFolders).
 */
export type Listing =
  | { state: 'listed'; folder: Folder; root: RootKind; entries: DropboxEntry[]; more?: boolean; sharedWith?: string; keepsShared?: boolean }
  | { state: 'gone' }
  | { state: 'none'; suggestion?: Folder; taken?: Taken };

/** The folder the template names for a job, already another job's folder (`job`: that job's name). */
export interface Taken { folder: Folder; job: string }

/** One thing that doesn't fit, with what its fix needs. `key` is stable across renames: see the top of this file. */
export type Finding =
  | { kind: 'no-folder'; key: 'no-folder'; suggestion?: Folder; taken?: Taken }
  | { kind: 'gone'; key: 'gone' }
  | { kind: 'shared'; key: 'shared'; with: string; keeps: boolean }
  | { kind: 'outside-jobs'; key: 'outside-jobs'; folder: Folder; root: RootKind }
  | { kind: 'partial'; key: 'partial' }
  | { kind: 'missing-subfolder'; key: string; sub: TemplateFolder }
  | { kind: 'extra-folder'; key: string; folder: Folder }
  | { kind: 'loose-file'; key: string; file: DropboxFile; suggest?: TemplateFolder; into?: Folder }
  | { kind: 'missing-file'; key: string; ref: FileRef };
export type FindingKind = Finding['kind'];

const asFolder = (e: { id: string; name: string; path: string }): Folder => ({ id: e.id, name: e.name, path: e.path });

/**
 * Everything about a job's folder that doesn't fit the template, in the order a person fixes it:
 * where the folder is, its template subfolders, folders and files that aren't in one, then the
 * job's tagged or linked Dropbox files that are missing (`refs`, the job's files' facts).
 */
export function folderCheck(folder: RecordFolder | undefined, template: FolderTemplate | undefined, listing: Listing, refs: FileRef[]): Finding[] {
  const missing: Finding[] = refs.filter((r) => r.missing).map((ref) => ({ kind: 'missing-file', key: `missing-file:${ref.id}`, ref }));
  if (!folder) {
    const none = listing.state === 'none' ? listing : undefined;
    return [{ kind: 'no-folder', key: 'no-folder', ...(none?.suggestion ? { suggestion: none.suggestion } : {}), ...(none?.taken ? { taken: none.taken } : {}) }, ...missing];
  }
  if (listing.state !== 'listed') return [{ kind: 'gone', key: 'gone' }, ...missing];
  const out: Finding[] = [];
  if (listing.sharedWith) out.push({ kind: 'shared', key: 'shared', with: listing.sharedWith, keeps: !!listing.keepsShared });
  if (listing.root !== 'jobs') out.push({ kind: 'outside-jobs', key: 'outside-jobs', folder: listing.folder, root: listing.root });
  if (listing.more) out.push({ kind: 'partial', key: 'partial' });
  const states = template ? subfolderStates(template, folder, listing.entries) : [];
  for (const s of states) if (s.state === 'missing') out.push({ kind: 'missing-subfolder', key: `missing:${s.sub.id}`, sub: s.sub });
  const held = new Set(states.flatMap((s) => (s.folder ? [s.folder.id] : [])));
  for (const e of listing.entries) if (e.kind === 'folder' && !held.has(e.id)) out.push({ kind: 'extra-folder', key: `extra:${e.id}`, folder: asFolder(e) });
  for (const e of listing.entries) {
    if (e.kind !== 'file') continue;
    const suggest = template && suggestSubfolder(e.name, template);
    const into = suggest && states.find((s) => s.sub.id === suggest.id)?.folder;
    out.push({ kind: 'loose-file', key: `loose:${e.id}`, file: e, ...(suggest ? { suggest } : {}), ...(into ? { into } : {}) });
  }
  return [...out, ...missing];
}

// ── Where a loose file goes ────────────────────────────────────────────────────────────────

const PICTURES = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'mp4', 'mov']);
const DRAWINGS = new Set(['dwg', 'dxf', 'rvt', 'skp']);
/** Words too common to say where a file goes. */
const COMMON = new Set(['and', 'the', 'for', 'with', 'from', 'every', 'each', 'before', 'after', 'work', 'found', 'set', 'came', 'back', 'sent', 'that', 'this', 'any', 'all', 'new', 'old', 'copy', 'final', 'file', 'document', 'doc', 'rev', 'revision', 'version', 'usually', 'problem', 'progress']);

/** A name's telling words, lower case and singular: "Change orders (signed).pdf" → change, order, signed. */
function words(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && /[a-z]/.test(w)).map((w) => w.replace(/ies$/, 'y').replace(/s$/, '')).filter((w) => !COMMON.has(w)));
}

/**
 * The template subfolder a loose file most likely belongs in: the one whose name (twice over) and
 * description (`holds`) share the most words with the file's name, pictures counting as photos and
 * CAD files as drawings. None when nothing is shared or two subfolders tie: the person chooses.
 */
export function suggestSubfolder(name: string, t: FolderTemplate): TemplateFolder | undefined {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const mine = words(dot > 0 ? name.slice(0, dot) : name);
  if (PICTURES.has(ext)) ['photo', 'image', 'picture'].forEach((w) => mine.add(w));
  if (DRAWINGS.has(ext)) ['drawing', 'plan'].forEach((w) => mine.add(w));
  const scored = t.subfolders.map((sub) => {
    const named = words(sub.name);
    const holds = words(sub.holds);
    let score = 0;
    for (const w of mine) score += (named.has(w) ? 2 : 0) + (holds.has(w) ? 1 : 0);
    return { sub, score };
  });
  const top = Math.max(0, ...scored.map((s) => s.score));
  const best = scored.filter((s) => s.score === top);
  return top > 0 && best.length === 1 ? best[0].sub : undefined;
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────

const ROOT_WORDS: Record<RootKind, string> = { jobs: 'Jobs', customers: 'Customers', vendors: 'Vendors', company: 'Company' };
export const rootWords = (k: RootKind) => ROOT_WORDS[k];

/** A finding in a few words, for History and lists. */
export function findingWords(f: Finding): string {
  switch (f.kind) {
    case 'no-folder': return 'no Dropbox folder';
    case 'gone': return 'its folder not in the chosen folders';
    case 'shared': return `its folder also ${f.with}'s`;
    case 'outside-jobs': return `its folder in ${rootWords(f.root)}, not Jobs`;
    case 'partial': return 'a folder too big to check whole';
    case 'missing-subfolder': return `${f.sub.name} missing`;
    case 'extra-folder': return `the folder “${f.folder.name}”`;
    case 'loose-file': return `“${f.file.name}” in the top folder`;
    case 'missing-file': return `“${f.ref.name}” missing in Dropbox`;
  }
}

/** The findings of one job in a line: "3 loose files, Contracts and Bids missing, 1 folder not in the template". */
export function summary(findings: Finding[]): string {
  const count = (k: FindingKind) => findings.filter((f) => f.kind === k).length;
  const subs = findings.flatMap((f) => (f.kind === 'missing-subfolder' ? [f.sub.name] : []));
  const taken = findings.flatMap((f) => (f.kind === 'no-folder' && f.taken ? [f.taken] : []))[0];
  const shared = findings.flatMap((f) => (f.kind === 'shared' ? [f.with] : []))[0];
  const parts = [
    count('no-folder') && (taken ? `no folder (“${taken.folder.name}” is ${taken.job}'s)` : 'no folder'),
    shared && `folder also ${shared}'s`,
    count('gone') && 'folder not in the chosen folders',
    count('outside-jobs') && 'folder outside Jobs',
    subs.length && `${subs.length > 2 ? plural(subs.length, 'template folder') : subs.join(' and ')} missing`,
    count('extra-folder') && `${plural(count('extra-folder'), 'folder')} not in the template`,
    count('loose-file') && `${plural(count('loose-file'), 'loose file')} in the top folder`,
    count('missing-file') && `${plural(count('missing-file'), 'linked file')} missing`,
    count('partial') && 'only partly checked',
  ].filter(Boolean);
  return parts.join(', ');
}

/** The name of another job whose folder this job's folder also is, if any (folderShare: linked by two people at once, or saved before two jobs were kept from sharing one). */
export function sharedWith(db: Pick<FilesDb, 'recordFolders' | 'jobs'>, job: Pick<Job, 'id'>): string | undefined {
  return folderShare(db, job)?.other.name;
}

/** The listing as the check reads it, with the other job whose folder it also is and whether this job keeps it. */
export function withShare(db: Pick<FilesDb, 'recordFolders' | 'jobs'>, job: Pick<Job, 'id'>, listing: Listing): Listing {
  const share = listing.state === 'listed' ? folderShare(db, job) : undefined;
  return listing.state === 'listed' && share ? { ...listing, sharedWith: share.other.name, keepsShared: share.keeps } : listing;
}

// ── Ignoring a finding ─────────────────────────────────────────────────────────────────────

const jobRef = (job: Pick<Job, 'id'>): RecordRef => ({ collection: 'jobs', id: job.id });
export const ignoreId = (of: RecordRef, key: string) => `${recordFolderId(of)}|${key}`;

/** The keys of the job's findings someone chose to leave as they are: the ignores whose record names this job. */
export function ignoredKeys(db: Pick<FilesDb, 'folderIgnores'>, job: Pick<Job, 'id'>): Set<string> {
  return new Set(db.folderIgnores.filter((i) => i.of.collection === 'jobs' && i.of.id === job.id).map((i) => i.finding));
}

/** Findings that can't be left as they are: a broken link is fixed, and a folder checked in part was never checked whole. */
export const UNIGNORABLE: ReadonlySet<FindingKind> = new Set(['gone', 'partial', 'shared']);

/** Leaves a finding as it is: the check lists it under Ignored, as one change. Ignoring it again writes nothing. */
export function ignoreFinding(db: FilesDb, job: Job, f: Finding): FilesDb {
  if (UNIGNORABLE.has(f.kind)) return db;
  const of = jobRef(job);
  const id = ignoreId(of, f.key);
  if (db.folderIgnores.some((i) => i.id === id)) return db;
  const rec: FolderIgnore = { id, of, finding: f.key };
  return describedAs({ ...db, folderIgnores: [...db.folderIgnores, rec] }, `Ignored ${findingWords(f)} in ${job.name}'s folder check`);
}

/** Puts an ignored finding back in the check, as one change. */
export function unignoreFinding(db: FilesDb, job: Job, f: Finding): FilesDb {
  const id = ignoreId(jobRef(job), f.key);
  if (!db.folderIgnores.some((i) => i.id === id)) return db;
  return describedAs({ ...db, folderIgnores: db.folderIgnores.filter((i) => i.id !== id) }, `Stopped ignoring ${findingWords(f)} in ${job.name}'s folder check`);
}

// ── Fixes that change only BuildTrack's records ────────────────────────────────────────────

/**
 * Why `folder` can't stand for the template subfolder `sub` in the job's folder, '' when it can:
 * `sub` must be missing there, and `folder` one the check found directly in the job's folder and
 * outside the template (so a folder, inside the chosen folders), and no job's own folder.
 */
export function whyNotUseAs(db: FilesDb, job: Job, sub: TemplateFolder, folder: Folder, findings: Finding[]): string {
  if (!jobFolderOf(db, job)) return `${job.name} has no Dropbox folder.`;
  if (!findings.some((f) => f.kind === 'missing-subfolder' && f.sub.id === sub.id)) return `${job.name}'s folder has its ${sub.name} folder already.`;
  if (!findings.some((f) => f.kind === 'extra-folder' && f.folder.id === folder.id)) return `“${folder.name}” isn't a folder in ${job.name}'s folder outside the template.`;
  const owner = folderOwner(db, folder.id);
  if (owner) return `“${folder.name}” is the folder of ${owner.name}.`;
  return '';
}

/**
 * A folder already in the job's folder holds what the template calls `sub` (Permits for Plans):
 * BuildTrack keeps its id for `sub`, so nothing is made or renamed in Dropbox and the job's folder
 * shows it as `sub`, called by its own name. One change.
 */
export function useAsSubfolder(db: FilesDb, job: Job, sub: TemplateFolder, folder: Folder, findings: Finding[]): FilesDb {
  const old = jobFolderOf(db, job);
  if (!old || whyNotUseAs(db, job, sub, folder, findings) || old.subfolders[sub.id] === folder.id) return db;
  const next: RecordFolder = { ...old, subfolders: { ...old.subfolders, [sub.id]: folder.id } };
  return describedAs({ ...db, recordFolders: db.recordFolders.map((f) => (f.id === old.id ? next : f)) }, `Used “${folder.name}” as ${sub.name} in ${job.name}'s Dropbox folder`);
}

// ── Reading many job folders ───────────────────────────────────────────────────────────────

/** One `check` request to the Files service: its reply, or the seconds a rate limit asked to wait. */
export type AskCheck = (folders: string[]) => Promise<CheckReply | { wait: number }>;

/**
 * Reads job folders (ids) CHECK_MAX at a time, handing each batch's folders to `onRead` as they
 * come. Folders the person's allowance had no room for are asked for again after the wait the
 * reply gives, and a rate limit is waited out, so normal use is never refused, only slowed. It
 * stops between requests when `keepGoing` says so, and a request that fails throws: either way,
 * what was read has been handed over, and the rest can be read later by passing the ids not read.
 */
export async function readFolders(ids: string[], ask: AskCheck, onRead: (looks: FolderLook[]) => void, keepGoing: () => boolean, sleep: (ms: number) => Promise<void>): Promise<void> {
  let queue = [...new Set(ids)];
  while (queue.length && keepGoing()) {
    const batch = queue.slice(0, CHECK_MAX);
    const got = await ask(batch);
    if ('wait' in got) {
      await sleep(got.wait * 1000);
      continue;
    }
    const read = got.folders.filter((f) => f.state !== 'later' && batch.includes(f.id));
    if (read.length) onRead(read);
    const done = new Set(read.map((f) => f.id));
    queue = [...batch.filter((id) => !done.has(id)), ...queue.slice(batch.length)];
    if (done.size < batch.length) await sleep(Math.max(1, got.retryAfter ?? 1) * 1000);
  }
}
