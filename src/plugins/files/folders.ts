// Folders for records, from the company's template: a job's Dropbox folder, its subfolders, and
// matching existing jobs to folders already in Dropbox. Pure: no React or browser, so agents' tools
// can run the same rules. The Files service makes and finds the folders (src/files-server/
// folders.ts); these rules decide what to ask it for and write what it found.
//
// Folders are known by Dropbox id. A job renamed in BuildTrack keeps its folder (BuildTrack never
// renames anything in Dropbox), and a folder renamed or moved in Dropbox keeps its job: only
// `lastPath` follows it. Each change returns the data unchanged when there is nothing to write, so
// the same answer saved twice, or by two people at once, writes nothing the second time.
import type { Job } from '../../data';
import type { RecordRef } from '../../core/notes/types';
import { describedAs } from '../../core/history/described';
import { plural } from '../../model';
import { TEMPLATE_FOLDERS_MAX, type DropboxEntry, type Folder, type FilesRequest, type JobFolderReply, type ListReply, type UploadedReply } from '../../files-server/api';
import { findSubfolder, nameProblem, sameName } from '../../files-server/names';
import { STARTER_UPLOADS } from './sample';
import type { FilesDb, FolderTemplate, RecordFolder, TemplateFolder } from './types';

// ── The template ───────────────────────────────────────────────────────────────────────────

/** The template for jobs' folders: the one every company has (./sample.ts), unless it has none. */
export const jobTemplate = (db: Pick<FilesDb, 'folderTemplates'>): FolderTemplate | undefined => db.folderTemplates.find((t) => t.id === 'jobs');

/** What a template's name can be made of, from the job. */
const PLACES: Record<string, (job: Job) => string> = {
  name: (job) => job.name,
  address: (job) => job.address,
  year: (job) => job.start.slice(0, 4),
};
export const PLACEHOLDERS = Object.keys(PLACES).map((k) => `{${k}}`);
/** Each placeholder's field, as Edit Job names it. */
const FIELDS: Record<string, string> = { name: 'name', address: 'site address', year: 'start date' };
const PLACE = /\{([^{}]*)\}/g;
export const HOLDS_MAX = 300;

/** The name the template gives a job's folder: its placeholders filled in, with spaces left by an empty one closed up. */
export const folderName = (t: Pick<FolderTemplate, 'name'>, job: Job) =>
  t.name.replace(PLACE, (all, key: string) => (PLACES[key] ? PLACES[key](job).trim() : all)).replace(/\s+/g, ' ').trim();

/** Why this template can't be saved, '' when it can. `job` (any job) shows a name the template would make. */
export function whyNotTemplate(t: FolderTemplate, job?: Job): string {
  if (!t.name.trim()) return 'Say how a job\'s folder is named, such as {address}.';
  const unknown = [...t.name.matchAll(PLACE)].map((m) => m[0]).filter((p) => !PLACEHOLDERS.includes(p));
  if (unknown.length) return `${unknown[0]} isn't something BuildTrack knows about a job. Use ${PLACEHOLDERS.join(', ')}.`;
  const sample = job ? folderName(t, job) : t.name.replace(PLACE, 'x');
  const problem = nameProblem(sample);
  if (problem) return job ? `${job.name}'s folder would be “${sample}”. ${problem}` : problem;
  if (t.subfolders.length > TEMPLATE_FOLDERS_MAX) return `A job's folder has at most ${TEMPLATE_FOLDERS_MAX} subfolders.`;
  for (const [i, f] of t.subfolders.entries()) {
    const why = nameProblem(f.name);
    if (why) return `Subfolder ${i + 1}: ${why}`;
    if (t.subfolders.findIndex((g) => sameName(g.name, f.name)) !== i) return `There are two subfolders called ${f.name}.`;
    if (f.holds.length > HOLDS_MAX) return `Say what goes in ${f.name} in at most ${HOLDS_MAX} characters.`;
  }
  return '';
}

/** Saves the template (by its id), as one change. A subfolder added in the form (id `new-…`) gets its id from its name here. */
export function putTemplate(db: FilesDb, t: FolderTemplate): FilesDb {
  if (whyNotTemplate(t)) return db;
  const clean: FolderTemplate = { id: t.id, name: t.name.trim(), subfolders: [] };
  const ids = new Map<string, string>();
  for (const f of t.subfolders) {
    ids.set(f.id, f.id.startsWith(NEW) ? subfolderId(clean, f.name) : f.id);
    clean.subfolders.push({ id: ids.get(f.id)!, name: f.name, holds: f.holds.trim() });
  }
  // where each kind of attachment goes: to a subfolder added in the form, by its new id; one removed is dropped
  if (t.uploads) clean.uploads = Object.fromEntries(Object.entries(t.uploads).flatMap(([kind, id]) => (ids.has(id) ? [[kind, ids.get(id)!]] : [])));
  const old = db.folderTemplates.find((x) => x.id === t.id);
  if (old && JSON.stringify(old) === JSON.stringify(clean)) return db;
  return describedAs({ ...db, folderTemplates: old ? db.folderTemplates.map((x) => (x.id === t.id ? clean : x)) : [...db.folderTemplates, clean] }, 'Changed the job folder template');
}

/** The id a subfolder added in the form has until the template is saved. */
export const NEW = 'new-';

/** A new subfolder's id: from its name when the template is saved, kept when the name changes later. */
export function subfolderId(t: FolderTemplate, name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'folder';
  let id = base;
  for (let n = 2; t.subfolders.some((f) => f.id === id); n++) id = `${base}-${n}`;
  return id;
}

/** Where the template sends each kind of attachment, by subfolder id. A template saved before it chose has the starter template's choices, for the subfolders it has. */
export function uploadsTo(t: FolderTemplate): Record<string, string> {
  return t.uploads ?? Object.fromEntries(Object.entries(STARTER_UPLOADS).filter(([, id]) => t.subfolders.some((f) => f.id === id)));
}

/** The template subfolder that files attached to a record in `collection` go into; undefined for the record's folder itself. */
export const uploadSubfolder = (t: FolderTemplate | undefined, collection: string): TemplateFolder | undefined =>
  t && t.subfolders.find((f) => f.id === uploadsTo(t)[collection]);

// ── A record's folder ──────────────────────────────────────────────────────────────────────

export const recordFolderId = (of: RecordRef) => `dropbox|${of.collection}:${of.id}`;
const jobRef = (job: Pick<Job, 'id'>): RecordRef => ({ collection: 'jobs', id: job.id });
export const jobFolderOf = (db: Pick<FilesDb, 'recordFolders'>, job: Pick<Job, 'id'>) => db.recordFolders.find((f) => f.id === recordFolderId(jobRef(job)));
/** Folders of jobs that exist, by Dropbox id. A job deleted since keeps its record and is ignored. */
const jobsFolders = (db: FilesDb) => db.recordFolders.filter((f) => f.of.collection === 'jobs' && db.jobs.some((j) => j.id === f.of.id));
/** The job whose folder this is, if any: two jobs never share one. */
export const folderOwner = (db: FilesDb, folderId: string): Job | undefined => {
  const f = jobsFolders(db).find((x) => x.folderId === folderId);
  return f && db.jobs.find((j) => j.id === f.of.id);
};
/** The Dropbox ids of the folders other jobs have, which a request for this job's folder names so the server refuses them. */
export const otherJobsFolders = (db: FilesDb, job: Pick<Job, 'id'>) => jobsFolders(db).filter((f) => f.of.id !== job.id).map((f) => f.folderId);
const taken = (db: FilesDb, job: Pick<Job, 'id'>, folderId: string, name: string) => {
  const owner = folderOwner(db, folderId);
  return owner && owner.id !== job.id ? `“${name}” is already the folder of ${owner.name}. Two jobs never share a folder.` : '';
};

/** Why the template's name for this job can't be made, '' when it can: an empty name says which of the job's details to fill in. */
export function whyNotFolderName(t: FolderTemplate, job: Job): string {
  const name = folderName(t, job);
  if (!name) {
    const blank = [...new Set([...t.name.matchAll(PLACE)].map((m) => m[1]).filter((k) => PLACES[k]))];
    const fields = blank.map((k) => FIELDS[k]).join(' and ');
    return blank.length
      ? `The template names this job's folder from ${blank.map((k) => `{${k}}`).join(' and ')}, which ${blank.length > 1 ? 'are' : 'is'} empty for this job. Fill in the job's ${fields} with Edit Job, or change the template in Settings → Files.`
      : 'The template gives this job\'s folder no name. An owner or admin can change it in Settings → Files.';
  }
  const problem = nameProblem(name);
  return problem ? `This job's folder would be “${name}”. ${problem} Change the job's details or the template in Settings → Files.` : '';
}

/**
 * A name for this job's folder that tells it apart, when the template's name is taken by another
 * job's folder: the template's name and the job's own name, which is what people see in BuildTrack;
 * else its start date, else its id. One Dropbox can take, and not among `used` or other jobs' folders.
 */
export function distinctFolderName(db: FilesDb, t: FolderTemplate, job: Job, used: string[]): string {
  const base = folderName(t, job);
  const theirs = jobsFolders(db).filter((f) => f.of.id !== job.id).map((f) => f.lastPath.slice(f.lastPath.lastIndexOf('/') + 1));
  const ends = [job.name.trim(), job.start, job.id].filter((e) => e && !sameName(e, base));
  return ends.map((e) => `${base} - ${e}`).find((n) => !nameProblem(n) && ![...used, ...theirs].some((u) => sameName(u, n))) ?? '';
}

/**
 * What to ask the Files service for to make or find the job's folder: by its stored id when it has
 * one (`fresh`: forget it, and find or make a folder by name), else by the template's name.
 */
export function jobFolderRequest(t: FolderTemplate, job: Job, folder?: RecordFolder, fresh = false, extra: { others?: string[]; name?: string } = {}): Extract<FilesRequest, { op: 'jobFolder' }> {
  const known = fresh ? undefined : folder;
  return {
    op: 'jobFolder',
    name: extra.name ?? folderName(t, job),
    ...(known ? { folder: known.folderId } : {}),
    ...(extra.others?.length ? { others: extra.others } : {}),
    subfolders: t.subfolders.map((f) => ({ key: f.id, name: f.name, ...(known?.subfolders[f.id] ? { id: known.subfolders[f.id] } : {}) })),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Writes `next` as the record's folder, unless it is already exactly that. */
function putFolder(db: FilesDb, next: RecordFolder, words: string): FilesDb {
  const old = db.recordFolders.find((f) => f.id === next.id);
  if (old && same(old, next)) return db;
  return describedAs({ ...db, recordFolders: old ? db.recordFolders.map((f) => (f.id === next.id ? next : f)) : [...db.recordFolders, next] }, words);
}

/**
 * Saves what the Files service made or found for a job. Subfolders it didn't ask about keep their
 * ids, unless the job's folder itself is another one now.
 */
export function saveJobFolder(db: FilesDb, job: Job, reply: JobFolderReply): FilesDb {
  if (whyNotSaveJobFolder(db, job, reply)) return db;
  const of = jobRef(job);
  const old = jobFolderOf(db, job);
  const kept = old && old.folderId === reply.folder.id ? old.subfolders : {};
  const next: RecordFolder = {
    id: recordFolderId(of), of, provider: 'dropbox', folderId: reply.folder.id, lastPath: reply.folder.path,
    subfolders: { ...kept, ...Object.fromEntries(reply.subfolders.map((s) => [s.key, s.folder.id])) },
  };
  const made = reply.subfolders.filter((s) => s.made).length;
  const words = reply.made ? `Made the Dropbox folder ${reply.folder.path} for ${job.name}`
    : made ? `Made ${plural(made, 'missing folder')} in ${job.name}'s Dropbox folder`
    : `Linked ${job.name} to the Dropbox folder ${reply.folder.path}`;
  return putFolder(db, next, words);
}

/** Why what the Files service found can't be this job's folder, '' when it can: another job has it (made by two people at once, say). */
export const whyNotSaveJobFolder = (db: FilesDb, job: Job, reply: JobFolderReply) => taken(db, job, reply.folder.id, reply.folder.name);

/** The template's subfolders found by name in a listing of a folder, by the template's subfolder ids: stored when a job is linked to it. */
export function subfoldersFound(t: FolderTemplate | undefined, entries: DropboxEntry[]): Record<string, string> {
  const here = entries.filter((e) => e.kind === 'folder');
  return Object.fromEntries((t?.subfolders ?? []).flatMap((f) => {
    const found = findSubfolder(here, f.name);
    return found ? [[f.id, found.id]] : [];
  }));
}

/**
 * What a listing of the job's folder shows: where it is now (`lastPath`), and template subfolders
 * found there that BuildTrack has no id for (or whose stored one is no longer there), by name.
 * Nothing is made.
 */
export function seenJobFolder(db: FilesDb, job: Job, t: FolderTemplate | undefined, folder: Folder, entries: DropboxEntry[]): FilesDb {
  const old = jobFolderOf(db, job);
  if (!old || old.folderId !== folder.id) return db;
  const here = entries.filter((e) => e.kind === 'folder');
  const subfolders = { ...old.subfolders };
  for (const f of t?.subfolders ?? []) {
    const found = findSubfolder(here, f.name, old.subfolders[f.id]);
    if (found) subfolders[f.id] = found.id;
  }
  return putFolder(db, { ...old, lastPath: folder.path, subfolders }, `Updated where ${job.name}'s Dropbox folder is`);
}

/** Each template subfolder, as the job's folder holds it: `there`, `renamed` (its stored folder, called something else now) or `missing`. */
export interface SubfolderState { sub: TemplateFolder; state: 'there' | 'renamed' | 'missing'; folder?: Folder }

export function subfolderStates(t: FolderTemplate, folder: RecordFolder, entries: DropboxEntry[]): SubfolderState[] {
  const here = entries.filter((e) => e.kind === 'folder');
  return t.subfolders.map((sub) => {
    const found = findSubfolder(here, sub.name, folder.subfolders[sub.id]);
    if (!found) return { sub, state: 'missing' };
    return { sub, state: sameName(found.name, sub.name) ? 'there' : 'renamed', folder: { id: found.id, name: found.name, path: found.path } };
  });
}

// ── Attachments into the job's folder ─────────────────────────────────────────────────────

/**
 * Where a file attached to a job's record goes, decided from the stored folder and asking nothing:
 * the job's folder (`top`), and the template's subfolder for the record's kind (`sub`). `folder` is
 * the Dropbox id to upload into, undefined while the subfolder's id isn't known yet (a folder
 * linked from Settings, whose job's tab hasn't listed it). `where` is its path, for the words.
 */
export interface UploadPlan { top: RecordFolder; sub?: TemplateFolder; folder?: string; where: string }

/** The plan for a file attached to a record in `collection` on the job `jobId`; undefined when the job has no folder, so the file is stored as before. */
export function uploadPlan(db: FilesDb, collection: string, jobId: string): UploadPlan | undefined {
  const top = jobId ? jobFolderOf(db, { id: jobId }) : undefined;
  if (!top) return undefined;
  const sub = uploadSubfolder(jobTemplate(db), collection);
  if (!sub) return { top, folder: top.folderId, where: top.lastPath };
  return { top, sub, folder: top.subfolders[sub.id], where: `${top.lastPath}/${sub.name}` };
}

/**
 * The Dropbox folder to upload into: the subfolder by its stored id, else the one of its name in the
 * job's folder (one listing, nothing saved), else the job's folder itself. Nothing is made: a
 * missing subfolder is made from the job's Files tab, where the person sees it.
 */
export async function uploadFolder(plan: UploadPlan, list: (folder: string) => Promise<ListReply>): Promise<string> {
  if (plan.folder) return plan.folder;
  const { entries } = await list(plan.top.folderId);
  return findSubfolder(entries.filter((e) => e.kind === 'folder'), plan.sub?.name ?? '')?.id ?? plan.top.folderId;
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

/**
 * Where an attached file went, for the person: its folder, and Dropbox's numbered name when one of
 * that name was there. `missing`: the template subfolder it was meant for, which the job's folder
 * doesn't have yet.
 */
export function savedWords(name: string, saved: Pick<UploadedReply, 'entry' | 'renamed'>, missing?: TemplateFolder): string {
  const folder = folderOf(saved.entry.path);
  const said = saved.renamed ? `${name} is in Dropbox as “${saved.entry.name}” in ${folder}: a file called “${name}” was already there.` : `${name} is in Dropbox, in ${folder}.`;
  return missing ? `${said} The job's folder has no ${missing.name} folder yet: make it from the job's Files tab.` : said;
}

/**
 * Why an attached file didn't go to `where` in Dropbox, for the person, who then reads that it was
 * stored in BuildTrack instead: so nothing here asks them to upload it again.
 */
export function whyNotUploaded(e: { code?: string; message: string; damaged?: string }, where: string): string {
  switch (e.code) {
    case 'outside': return `${where} can no longer be found in the chosen Dropbox folders.`;
    case 'hash_mismatch': return e.damaged
      ? `What reached Dropbox isn't what was sent, and it saved a damaged copy named “${e.damaged}” in ${where}: remove it in Dropbox.`
      : `What reached Dropbox isn't what was sent, and it may have saved a damaged copy in ${where}: check there and remove it.`;
    case 'no_longer_chosen':
    case 'not_found_after_upload': return `BuildTrack couldn't confirm it reached ${where}. If it did, it is in Dropbox as well.`;
    // the file is kept in BuildTrack, so "try again" would only make a second copy
    default: {
      const said = e.message.trim().replace(/\s*Try again[^.]*\.$/, '').replace(/ and try again\.$/, '.');
      return /[.!?]$/.test(said) ? said : `${said}.`;
    }
  }
}

// ── Matching existing jobs to folders already in Dropbox ──────────────────────────────────

/** Why a folder was suggested for a job, strongest first: the template's name for it, the job's name, or its street address. */
export type MatchReason = 'template' | 'name' | 'address';
const STRENGTH: Record<MatchReason, number> = { template: 3, name: 2, address: 1 };
export interface Suggestion { job: Job; folder?: Folder; reason?: MatchReason }

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** How strongly a folder's name fits a job, or undefined. The address counts by its number and street ("2243 Lincoln"), or in full. */
function fit(t: FolderTemplate, job: Job, name: string): MatchReason | undefined {
  const n = norm(name);
  if (n === norm(folderName(t, job))) return 'template';
  if (job.name.trim() && n === norm(job.name)) return 'name';
  const address = norm(job.address);
  const [number, street] = address.split(' ');
  if (address && n.includes(address)) return 'address';
  if (/\d/.test(number ?? '') && street && (n === `${number} ${street}` || n.startsWith(`${number} ${street} `) || n.startsWith(`${number} ${street}-`))) return 'address';
  return undefined;
}

/**
 * For each job without a folder, the folder in Jobs that fits it best, if exactly one does at that
 * strength and no other job fits it as well. Folders already linked to a job are left out. Jobs
 * that fit nothing come last, with no folder.
 */
export function suggestFolders(db: FilesDb, t: FolderTemplate, folders: Folder[]): Suggestion[] {
  const linked = new Set(jobsFolders(db).map((f) => f.folderId));
  const free = folders.filter((f) => !linked.has(f.id));
  const best = db.jobs.filter((j) => !jobFolderOf(db, j)).map((job) => {
    const fits = free.flatMap((folder) => {
      const reason = fit(t, job, folder.name);
      return reason ? [{ folder, reason }] : [];
    });
    const top = Math.max(0, ...fits.map((f) => STRENGTH[f.reason]));
    const at = fits.filter((f) => STRENGTH[f.reason] === top);
    return { job, pick: at.length === 1 ? at[0] : undefined };
  });
  const claims = new Map<string, number>();
  for (const b of best) if (b.pick) claims.set(b.pick.folder.id, (claims.get(b.pick.folder.id) ?? 0) + 1);
  const out = best.map((b): Suggestion => (b.pick && claims.get(b.pick.folder.id) === 1 ? { job: b.job, folder: b.pick.folder, reason: b.pick.reason } : { job: b.job }));
  return [...out.filter((s) => s.folder), ...out.filter((s) => !s.folder)];
}

/** Why these jobs can't be linked to these folders, '' when they can. */
export function whyNotLinkJobFolders(db: FilesDb, pairs: { job: Job; folder: Folder }[]): string {
  for (const [i, { job, folder }] of pairs.entries()) {
    if (jobFolderOf(db, job)) return `${job.name} has a folder already.`;
    const theirs = taken(db, job, folder.id, folder.name);
    if (theirs) return theirs;
    if (pairs.findIndex((p) => p.folder.id === folder.id) !== i) return `${folder.name} is chosen for two jobs.`;
  }
  return '';
}

/**
 * Links each job to the folder chosen for it, as one change, with the template subfolders found in
 * it then (subfoldersFound), so a subfolder renamed in the template later still finds its folder.
 * Nothing is made in Dropbox.
 */
export function linkJobFolders(db: FilesDb, pairs: { job: Job; folder: Folder; subfolders?: Record<string, string> }[]): FilesDb {
  if (!pairs.length || whyNotLinkJobFolders(db, pairs)) return db;
  const made = pairs.map(({ job, folder, subfolders }): RecordFolder => ({ id: recordFolderId(jobRef(job)), of: jobRef(job), provider: 'dropbox', folderId: folder.id, lastPath: folder.path, subfolders: subfolders ?? {} }));
  return describedAs({ ...db, recordFolders: [...db.recordFolders, ...made] }, pairs.length === 1 ? `Linked ${pairs[0].job.name} to the Dropbox folder ${pairs[0].folder.path}` : `Linked ${plural(pairs.length, 'job')} to their Dropbox folders`);
}
