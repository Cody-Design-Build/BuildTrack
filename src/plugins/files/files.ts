// The Files plugin's rules: tagging and linking files, the company's tags, and the lists the Files
// page draws. Pure: no React or browser, so agents' tools can run the same rules.
//
// Each change has a reason function beside it (whyNot…): '' when it's allowed, otherwise why
// not. The change returns the data unchanged when there is a reason, and names itself for history.
import { isLinked, type Db, type StoredFile } from '../../data';
import type { FileUse } from '../sdk';
import type { Notable, RecordRef } from '../../core/notes/types';
import { recordOf, sameRef } from '../../core/notes/notes';
import { describedAs } from '../../core/history/described';
import { SLOTS } from '../../colors';
import { partyName, plural, uid } from '../../model';
import { WATCHED_MAX, type DropboxFile, type FileChange, type WatchedFile } from '../../files-server/api';
import type { FileLink, FileRef, FileTag, FileTagging, FilesDb } from './types';

// ── Ids ────────────────────────────────────────────────────────────────────────────────────

/** A stored file's id in this plugin's records. */
export const storedRefId = (fileId: string) => `stored:${fileId}`;
export const isStored = (ref: string) => ref.startsWith('stored:');
/** A Dropbox file's id in this plugin's records: 'dropbox:' and Dropbox's own id ('id:…'). */
export const dropboxRefId = (dropboxId: string) => `dropbox:${dropboxId}`;
export const isDropbox = (ref: string) => ref.startsWith('dropbox:');
/** A tag's id on a file: the same file and tag always make the same record. */
export const taggingId = (file: string, tagId: string) => `${file}|tag:${tagId}`;
/** A link's id: the same file and record always make the same link. */
export const linkId = (file: string, to: RecordRef) => `${file}|${to.collection}:${to.id}`;
/** Every tagging and link of a file has an id starting with this, which is how its History finds them. */
export const annotationPrefix = (file: string) => `${file}|`;
export const ANNOTATIONS = ['fileTaggings', 'fileLinks'] as const;

/**
 * A file as the rules need it: its id in this plugin's records, and its name to describe the
 * change. A Dropbox file also brings its facts (`ref`), kept as its FileRef when it is first
 * tagged or linked.
 */
export interface FileSubject {
  id: string;
  name: string;
  ref?: FileRef;
}
export const storedSubject = (f: StoredFile): FileSubject => ({ id: storedRefId(f.fileId), name: f.name });
/** Any listed file as a subject: its id in this plugin's records, and a Dropbox file's facts. */
export const subjectOf = (e: FileEntry): FileSubject => ({ id: e.ref, name: e.file.name, ...(e.dropbox ? { ref: e.dropbox } : {}) });

/** The FileRef of a Dropbox file the Files service listed: its last-known facts. */
export const refOf = (f: DropboxFile): FileRef => ({ id: dropboxRefId(f.id), name: f.name, path: f.path, size: f.size, modified: f.modified });

/**
 * The data with a FileRef for each annotated subject that brings Dropbox's facts and has none yet.
 * An existing one is left as it is. A file known only from an attachment brings no path, so it gets
 * none until Dropbox shows it (applyChanges).
 */
function withRefs(db: FilesDb, files: FileSubject[]): FilesDb {
  const have = new Set(db.fileRefs.map((r) => r.id));
  const fresh = once(files).flatMap((f) => (f.ref && f.ref.id === f.id && f.ref.path && !have.has(f.id) ? [f.ref] : []));
  return fresh.length ? { ...db, fileRefs: [...db.fileRefs, ...fresh] } : db;
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────

const quoted = (names: string[]) => names.map((n) => `“${n}”`).join(names.length === 2 ? ' and ' : ', ');
const filesWords = (files: FileSubject[]) => (files.length === 1 ? files[0].name : plural(files.length, 'file'));
/** "budgetLines" → "budget lines". */
const words = (collection: string) => collection.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
/** The kind of record, plural, as the Files page groups links: "bidPackages" → "Bid packages". */
export const kindOf = (collection: string) => words(collection).replace(/^./, (c) => c.toUpperCase());
/** Each file once, in the order given. */
const once = (files: FileSubject[]) => {
  const seen = new Set<string>();
  return files.filter((f) => !seen.has(f.id) && !!seen.add(f.id));
};
/** The files among `files` that `records` (taggings or links) belong to. */
const filesOf = (files: FileSubject[], records: { file: string }[]) => {
  const hit = new Set(records.map((r) => r.file));
  return once(files).filter((f) => hit.has(f.id));
};

/** A linked record's name and page, from the plugin that owns its kind; undefined when it's gone or no kind that's on takes links. */
export function targetOf(db: Db, notable: Notable[], to: RecordRef): { label: string; href: string; kind: Notable } | undefined {
  const kind = notable.find((n) => n.collection === to.collection);
  const record = kind && recordOf(db, to);
  if (!kind || !record) return undefined;
  return { label: kind.label?.(record, db) || to.id, href: kind.href?.(record) ?? '', kind };
}

// ── Tagging ────────────────────────────────────────────────────────────────────────────────

export function whyNotTagFiles(db: FilesDb, files: { id: string }[], tagIds: string[]): string {
  if (!files.length) return 'Choose at least one file.';
  if (!tagIds.length) return 'Choose a tag.';
  const unknown = tagIds.find((t) => !db.fileTags.some((x) => x.id === t));
  if (unknown) return `There's no tag ${unknown}. The company's tags: ${db.fileTags.map((t) => `${t.name} (${t.id})`).join(', ') || 'none yet'}.`;
  return '';
}

const tagNames = (db: FilesDb, tagIds: string[]) => tagIds.map((t) => db.fileTags.find((x) => x.id === t)?.name ?? t);

/** Adds the tags to each file: one record per file and tag, written by nothing else. */
export function tagFiles(db: FilesDb, files: FileSubject[], tagIds: string[]): FilesDb {
  if (whyNotTagFiles(db, files, tagIds)) return db;
  const have = new Set(db.fileTaggings.map((t) => t.id));
  const fresh = once(files).flatMap((f) => tagIds.filter((t) => !have.has(taggingId(f.id, t))).map((tag): FileTagging => ({ id: taggingId(f.id, tag), file: f.id, tag })));
  if (!fresh.length) return db;
  const tagged = filesOf(files, fresh);
  return describedAs(withRefs({ ...db, fileTaggings: [...db.fileTaggings, ...fresh] }, tagged), `Tagged ${filesWords(tagged)} ${quoted(tagNames(db, tagIds))}`);
}

/** Takes the tags off each file. */
export function untagFiles(db: FilesDb, files: FileSubject[], tagIds: string[]): FilesDb {
  const gone = new Set(files.flatMap((f) => tagIds.map((t) => taggingId(f.id, t))));
  const dropped = db.fileTaggings.filter((t) => gone.has(t.id));
  if (!dropped.length) return db;
  return describedAs({ ...db, fileTaggings: db.fileTaggings.filter((t) => !gone.has(t.id)) }, `Removed ${quoted(tagNames(db, tagIds))} from ${filesWords(filesOf(files, dropped))}`);
}

// ── Linking ────────────────────────────────────────────────────────────────────────────────

/** Why these files can't be linked to `to`: it must be a record that exists, of a kind that takes notes while its plugin is on (`notable`). */
export function whyNotLinkFiles(db: FilesDb, notable: Notable[], files: { id: string }[], to: RecordRef): string {
  if (!files.length) return 'Choose at least one file.';
  if (!notable.some((n) => n.collection === to.collection)) {
    return `Files can't be linked to ${words(to.collection)}. Link the record it belongs to (${notable.map((n) => n.collection).join(', ')}).`;
  }
  if (!recordOf(db, to)) return `There's no ${words(to.collection)} record ${to.id}.`;
  return '';
}

/** Links each file to the record. Linking a file twice to one record keeps one link. */
export function linkFiles(db: FilesDb, notable: Notable[], files: FileSubject[], to: RecordRef): FilesDb {
  if (whyNotLinkFiles(db, notable, files, to)) return db;
  const have = new Set(db.fileLinks.map((l) => l.id));
  const fresh = once(files).filter((f) => !have.has(linkId(f.id, to)));
  if (!fresh.length) return db;
  const links = fresh.map((f): FileLink => ({ id: linkId(f.id, to), file: f.id, to: { collection: to.collection, id: to.id } }));
  return describedAs(withRefs({ ...db, fileLinks: [...db.fileLinks, ...links] }, fresh), `Linked ${filesWords(fresh)} to ${targetOf(db, notable, to)?.label ?? to.id}`);
}

/** Attaches a standalone BuildTrack-stored file directly to a notable record (Job, Project, Person, Account, etc.). */
export function attachStoredFile(db: FilesDb, notable: Notable[], file: StoredFile, to: RecordRef): FilesDb {
  const ref = storedRefId(file.fileId);
  const subject: FileSubject = { id: ref, name: file.name };
  if (whyNotLinkFiles(db, notable, [subject], to)) return db;
  const haveRef = db.fileRefs.some((r) => r.id === ref);
  const nextRefs = haveRef
    ? db.fileRefs
    : [...db.fileRefs, { id: ref, name: file.name, path: '', size: file.size, modified: file.uploaded }];
  const id = linkId(ref, to);
  const haveLink = db.fileLinks.some((l) => l.id === id);
  const nextLinks = haveLink
    ? db.fileLinks
    : [...db.fileLinks, { id, file: ref, to: { collection: to.collection, id: to.id } }];
  if (nextRefs === db.fileRefs && nextLinks === db.fileLinks) return db;
  return describedAs(
    { ...db, fileRefs: nextRefs, fileLinks: nextLinks },
    `Attached ${file.name} to ${targetOf(db, notable, to)?.label ?? to.id}`,
  );
}

/** Raw fileIds of standalone stored files kept in fileRefs and referenced by a link or tag (for filesInUse). */
export function standaloneStoredFileIds(db: FilesDb): string[] {
  const ids = new Set<string>();
  const refs = new Set(db.fileRefs.map((r) => r.id));
  for (const l of db.fileLinks) {
    if (isStored(l.file) && refs.has(l.file)) ids.add(l.file.slice('stored:'.length));
  }
  for (const t of db.fileTaggings) {
    if (isStored(t.file) && refs.has(t.file)) ids.add(t.file.slice('stored:'.length));
  }
  return [...ids];
}

/** Unlinks each file from the record. */
export function unlinkFiles(db: FilesDb, notable: Notable[], files: FileSubject[], to: RecordRef): FilesDb {
  const gone = new Set(files.map((f) => linkId(f.id, to)));
  const dropped = db.fileLinks.filter((l) => gone.has(l.id));
  if (!dropped.length) return db;
  return describedAs({ ...db, fileLinks: db.fileLinks.filter((l) => !gone.has(l.id)) }, `Unlinked ${filesWords(filesOf(files, dropped))} from ${targetOf(db, notable, to)?.label ?? to.id}`);
}

/** The data without links to a person or company being deleted (removeParty). */
export function unlinkParty(db: FilesDb, partyId: string): FilesDb {
  const isParty = (l: FileLink) => (l.to.collection === 'people' || l.to.collection === 'accounts') && l.to.id === partyId;
  return db.fileLinks.some(isParty) ? { ...db, fileLinks: db.fileLinks.filter((l) => !isParty(l)) } : db;
}

// ── The company's tags ─────────────────────────────────────────────────────────────────────

/** The longest a tag's name can be: it has to fit a pill in the Files table and in Settings. */
export const TAG_NAME_MAX = 40;

export const newTag = (): FileTag => ({ id: uid('tag'), name: '', color: 'blue', description: '' });

export function whyNotPutTag(db: FilesDb, tag: FileTag): string {
  const name = tag.name.trim();
  if (!name) return 'Give the tag a name.';
  if (name.length > TAG_NAME_MAX) return `A tag's name is at most ${TAG_NAME_MAX} characters; this one has ${name.length}.`;
  if (db.fileTags.some((t) => t.id !== tag.id && t.name.trim().toLowerCase() === name.toLowerCase())) return `There's already a tag called ${name}.`;
  if (!SLOTS.includes(tag.color)) return `A tag's colour is one of ${SLOTS.join(', ')}.`;
  return '';
}

/** Adds a tag, or changes the one with its id. */
export function putTag(db: FilesDb, tag: FileTag): FilesDb {
  if (whyNotPutTag(db, tag)) return db;
  const clean: FileTag = { ...tag, name: tag.name.trim(), description: tag.description.trim() };
  const old = db.fileTags.find((t) => t.id === tag.id);
  if (old && JSON.stringify(old) === JSON.stringify(clean)) return db;
  const next = { ...db, fileTags: old ? db.fileTags.map((t) => (t.id === tag.id ? clean : t)) : [...db.fileTags, clean] };
  return describedAs(next, old ? `Changed tag “${clean.name}”` : `Created tag “${clean.name}”`);
}

/** Makes a new tag and puts it on the files, in one change: a tag made on the fly from the Tag menu. */
export function tagFilesWithNew(db: FilesDb, tag: FileTag, files: FileSubject[]): FilesDb {
  if (whyNotPutTag(db, tag) || db.fileTags.some((t) => t.id === tag.id)) return db;
  const made = putTag(db, tag);
  const next = tagFiles(made, files, [tag.id]);
  return next === made ? made : describedAs(next, `Created tag “${tag.name.trim()}” and tagged ${filesWords(once(files))} with it`);
}

/** Deletes a tag and takes it off every file, in one change, so undoing it brings both back. */
export function removeTag(db: FilesDb, tagId: string): FilesDb {
  const tag = db.fileTags.find((t) => t.id === tagId);
  if (!tag) return db;
  const next = { ...db, fileTags: db.fileTags.filter((t) => t.id !== tagId), fileTaggings: db.fileTaggings.filter((t) => t.tag !== tagId) };
  return describedAs(next, `Deleted tag “${tag.name}”`);
}

/** How many of the listed files carry each tag: from the same entries the Files page lists. */
export function tagCounts(entries: FileEntry[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) for (const t of e.tags) out.set(t.id, (out.get(t.id) ?? 0) + 1);
  return out;
}

// ── What the Files page lists ──────────────────────────────────────────────────────────────

/** Where a file is: a record that holds it (fileUses/v1), or one it's linked to (`link` is the FileLink's id). */
export type Place = FileUse & { link?: string };

/**
 * A file the page lists: the file, its tags, and every record it's on or linked to. A Dropbox file
 * has `dropbox`, its facts as last seen, and `file` is drawn from them (its fileId is `ref`).
 */
export interface FileEntry {
  file: StoredFile;
  ref: string; // its id in this plugin's records (storedRefId or dropboxRefId)
  tags: FileTag[]; // in the company's order of tags
  places: Place[];
  dropbox?: FileRef;
}

const IMAGE_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic' };
/** A file's type from its name, for a Dropbox file (Dropbox's metadata has none): an image type, PDF, or '' for anything else. */
export function typeOf(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return IMAGE_TYPES[ext] ?? (ext === 'pdf' ? 'application/pdf' : '');
}
const asStored = (r: FileRef): StoredFile => ({ fileId: r.id, name: r.name, type: typeOf(r.name), size: r.size, uploaded: r.modified });
/**
 * A Dropbox file to keep on a record instead of an upload (Link from Files): the StoredFile this
 * page draws for it, so its id is its id here ('dropbox:id:…') and it is one file everywhere.
 */
export const linkedFile = (f: DropboxFile): StoredFile => asStored(refOf(f));
/** A linked attachment's facts when no FileRef has them: what the record kept when it was picked. */
const factsOf = (f: StoredFile): FileRef => ({ id: f.fileId, name: f.name, path: '', size: f.size, modified: f.uploaded });

/** A Dropbox file the Files service listed, with its tags and links when it has any (from `entries`), drawn from what Dropbox says now. */
export function dropboxEntry(annotated: Map<string, FileEntry>, f: DropboxFile): FileEntry {
  const facts = refOf(f);
  const known = annotated.get(facts.id);
  return { ...(known ?? { ref: facts.id, tags: [], places: [] }), file: asStored(facts), dropbox: facts };
}

// ── Fresh names: Dropbox's facts, kept up to date ──────────────────────────────────────────

const sameMissing = (a: FileRef['missing'], b: FileRef['missing']) => a?.since === b?.since && a?.candidate === b?.candidate;
const sameFacts = (a: FileRef, b: FileRef) => a.name === b.name && a.path === b.path && a.size === b.size && a.modified === b.modified && sameMissing(a.missing, b.missing);

/**
 * Keeps the FileRefs of tagged or linked Dropbox files in step with what Dropbox says (the Files
 * service's `changes`, a folder listed, a panel opened). A file seen inside the chosen folders gets
 * its current facts and loses any missing mark; one gone gets marked missing, keeping when it was
 * first found and where it was last seen. Only files with a tag or link get a FileRef, a file seen
 * for the first time since it was annotated gets one, a gone one whose facts a relink moved away
 * gets them back (`replaced`), and only a fact that changed is written, so the same changes
 * applied twice, or by two people at once, write nothing the second time. Tags and links are
 * never touched.
 */
export function applyChanges(db: FilesDb, changes: FileChange[]): FilesDb {
  const annotated = new Set([...db.fileTaggings, ...db.fileLinks].map((a) => a.file));
  const held = new Map(db.fileRefs.map((r) => [r.id, r]));
  const relinked = new Map(db.fileRefs.flatMap((r) => (r.replaced ?? []).map((was) => [was.id, { was, to: r.id.slice('dropbox:'.length) }] as const)));
  const next = new Map<string, FileRef>();
  for (const c of changes) {
    const id = dropboxRefId(c.kind === 'seen' ? c.file.id : c.id);
    const now = next.get(id) ?? held.get(id);
    let fresh: FileRef | undefined;
    if (c.kind === 'seen') fresh = annotated.has(id) ? { ...refOf(c.file), ...(now?.replaced ? { replaced: now.replaced } : {}) } : undefined;
    else if (now) fresh = { ...now, missing: { since: now.missing?.since ?? c.since, ...(c.candidate ? { candidate: c.candidate.id } : {}) } };
    else if (annotated.has(id) && relinked.has(id)) {
      // tagged or linked during a relink that moved its facts away: as it was then, offering the file it was relinked to
      const { was, to } = relinked.get(id)!;
      fresh = { ...was, missing: { since: was.missing?.since ?? c.since, candidate: c.candidate?.id ?? to } };
    }
    if (fresh && (!now || !sameFacts(now, fresh))) next.set(id, fresh);
  }
  if (!next.size) return db;
  const fileRefs = [...db.fileRefs.map((r) => next.get(r.id) ?? r), ...[...next.values()].filter((r) => !held.has(r.id))];
  return describedAs({ ...db, fileRefs }, `Updated the Dropbox details of ${filesWords([...next.values()])}`);
}

/**
 * Every tagged or linked Dropbox file, as the Files service's `changes` asks about it: its Dropbox
 * id, the path it was last seen at, and whether it is marked missing. Those in `first` (ids in
 * this plugin's records: the ones on screen) come first, since a request looks up only so many by
 * id; at most WATCHED_MAX.
 */
export function watchedFiles(db: FilesDb, first: string[] = []): WatchedFile[] {
  const annotated = new Set([...db.fileTaggings, ...db.fileLinks].map((a) => a.file).filter(isDropbox));
  const refs = new Map(db.fileRefs.map((r) => [r.id, r]));
  const ids = new Set([...first.filter((id) => annotated.has(id)), ...annotated]);
  return [...ids].slice(0, WATCHED_MAX).map((id) => ({ id: id.slice('dropbox:'.length), path: refs.get(id)?.path ?? '', ...(refs.get(id)?.missing ? { missing: true } : {}) }));
}

/** Facts Dropbox just showed for these files, as changes: what a folder listing or a panel brings. */
export const seenChanges = (files: DropboxFile[]): FileChange[] => files.map((file) => ({ kind: 'seen', file }));

const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

/**
 * Why the tags and links of the missing file `from` (its id in this plugin's records) can't move
 * to `to`, the file Dropbox now has where it was last seen: '' when they can. `to` must be another
 * file with the same name in the same folder (as Dropbox compares them, ignoring case).
 */
export function whyNotRelink(db: FilesDb, from: string, to: FileRef): string {
  const old = db.fileRefs.find((r) => r.id === from);
  if (!old) return 'BuildTrack knows nothing about that Dropbox file.';
  if (!old.missing) return `${old.name} is still in Dropbox.`;
  if (to.id === from) return 'That is the same file already.';
  if (to.name.toLowerCase() !== old.name.toLowerCase() || folderOf(to.path).toLowerCase() !== folderOf(old.path).toLowerCase()) return `${to.name} isn't in ${folderOf(old.path) || '/'} with the same name.`;
  return '';
}

/**
 * "Is this the same file?" answered yes: every tag and link of the missing file `from` moves to
 * `to`, its FileRef gives way to `to`'s facts, and nothing is left under the old id, in one change
 * that undoes as one. A tag or link `to` already has is kept once.
 */
export function relinkFile(db: FilesDb, from: string, to: FileRef): FilesDb {
  if (whyNotRelink(db, from, to)) return db;
  const old = db.fileRefs.find((r) => r.id === from)!;
  const taggings = new Map(db.fileTaggings.filter((t) => t.file !== from).map((t) => [t.id, t]));
  for (const t of db.fileTaggings) if (t.file === from && !taggings.has(taggingId(to.id, t.tag))) taggings.set(taggingId(to.id, t.tag), { id: taggingId(to.id, t.tag), file: to.id, tag: t.tag });
  const links = new Map(db.fileLinks.filter((l) => l.file !== from).map((l) => [l.id, l]));
  for (const l of db.fileLinks) if (l.file === from && !links.has(linkId(to.id, l.to))) links.set(linkId(to.id, l.to), { id: linkId(to.id, l.to), file: to.id, to: l.to });
  // the old file as last known goes with the new one, should someone tag or link the old id meanwhile (applyChanges)
  const { replaced: before = [], ...was } = old;
  const kept = (db.fileRefs.find((r) => r.id === to.id)?.replaced ?? []).filter((r) => r.id !== from);
  const fresh: FileRef = { id: to.id, name: to.name, path: to.path, size: to.size, modified: to.modified, replaced: [...kept, ...before, was] };
  const fileRefs = [...db.fileRefs.filter((r) => r.id !== from && r.id !== to.id), fresh];
  return describedAs(
    { ...db, fileTaggings: [...taggings.values()], fileLinks: [...links.values()], fileRefs },
    `Moved the tags and links of “${old.name}” to the file now in its place in ${folderOf(to.path) || '/'}`,
  );
}

/**
 * Every file the plugins that are on hold (`uses`), with its tags and its links to records that
 * exist and whose kind takes links while its plugin is on (`notable`). The one place the page and
 * Settings read files from, so their counts agree. Taggings and links of a file no record holds now
 * (its attachment removed, or its plugin off), and taggings of a deleted tag, are kept in the data,
 * so undoing the removal brings them back, and ignored here. A Dropbox file is listed while a
 * record holds it (a linked attachment) or it has a tag or a link to a record that exists, by its
 * last-known facts (fileRefs; else what the attachment kept; else its id).
 */
export function fileEntries(db: FilesDb, notable: Notable[], uses: FileUse[]): FileEntry[] {
  const order = new Map(db.fileTags.map((t, i) => [t.id, i]));
  const tagsOf = new Map<string, FileTag[]>();
  for (const t of db.fileTaggings) {
    const tag = db.fileTags[order.get(t.tag) ?? -1];
    if (!tag) continue;
    if (!tagsOf.has(t.file)) tagsOf.set(t.file, []);
    tagsOf.get(t.file)!.push(tag);
  }
  const links = new Map<string, FileLink[]>();
  for (const l of db.fileLinks) {
    if (!links.has(l.file)) links.set(l.file, []);
    links.get(l.file)!.push(l);
  }
  const refs = new Map(db.fileRefs.map((r) => [r.id, r]));
  const sortedTags = (ref: string) => (tagsOf.get(ref) ?? []).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const entries = new Map<string, FileEntry>();
  for (const u of uses) {
    // a linked attachment is its Dropbox file: one entry with that file's tags and links
    const linked = isLinked(u.file.fileId);
    const ref = linked ? u.file.fileId : storedRefId(u.file.fileId);
    const e = entries.get(ref);
    if (e) {
      if (!e.places.some((p) => sameRef(p.record, u.record))) e.places.push(u); // old data can hold one file twice on a record: one place
    } else if (linked) {
      const facts = refs.get(ref) ?? factsOf(u.file);
      entries.set(ref, { file: asStored(facts), ref, tags: sortedTags(ref), places: [u], dropbox: facts });
    } else entries.set(ref, { file: u.file, ref, tags: sortedTags(ref), places: [u] });
  }
  for (const id of new Set([...tagsOf.keys(), ...links.keys()])) {
    if (entries.has(id)) continue;
    if (isDropbox(id)) {
      const facts = refs.get(id) ?? { id, name: id.slice('dropbox:'.length), path: '', size: 0, modified: '' };
      entries.set(id, { file: asStored(facts), ref: id, tags: sortedTags(id), places: [], dropbox: facts });
    } else if (isStored(id)) {
      const facts = refs.get(id);
      if (!facts) continue;
      const rawId = id.slice('stored:'.length);
      entries.set(id, {
        file: { fileId: rawId, name: facts.name, type: typeOf(facts.name), size: facts.size, uploaded: facts.modified },
        ref: id,
        tags: sortedTags(id),
        places: [],
      });
    }
  }
  for (const e of entries.values()) {
    for (const l of links.get(e.ref) ?? []) {
      if (e.places.some((p) => sameRef(p.record, l.to))) continue;
      const target = targetOf(db, notable, l.to);
      if (!target) continue;
      const parts = l.to.collection === 'jobs' ? [l.to] : (target.kind.links?.(recordOf(db, l.to)!, db) ?? []);
      e.places.push({
        file: e.file,
        record: l.to,
        kind: kindOf(l.to.collection),
        jobId: parts.find((r) => r.collection === 'jobs')?.id,
        partyId: parts.find((r) => r.collection === 'people' || r.collection === 'accounts')?.id,
        label: target.label,
        href: target.href,
        link: l.id,
      });
    }
  }
  // a Dropbox or standalone stored file whose only links point at records that are gone has nothing left to list it by
  return [...entries.values()].filter((e) => (!e.dropbox && !refs.has(e.ref)) || e.tags.length || e.places.length);
}

// ── What a record's page lists ─────────────────────────────────────────────────────────────

/** A file on a record's page, with the places that put it there; `link` is its own link to this record (what Unlink removes). */
export interface RecordFile {
  entry: FileEntry;
  places: Place[];
  link?: string;
}

/** Besides the record itself, the places whose file shows on a record's page, by its kind: a job's documents, a person's or company's. */
const UNDER: Partial<Record<string, (p: Place, id: string) => boolean>> = {
  jobs: (p, id) => p.jobId === id,
  people: (p, id) => p.partyId === id,
  accounts: (p, id) => p.partyId === id,
};

/**
 * The files on a record's page: the ones it holds or is linked to, and for a job, person or company
 * the ones on records under it. Each file once, newest first. Read from the Files page's own list
 * (fileEntries), so a page never lists a file that page leaves out.
 */
export function filesOn(entries: FileEntry[], on: RecordRef): RecordFile[] {
  const under = UNDER[on.collection];
  return entries
    .flatMap((entry) => {
      const places = entry.places.filter((p) => sameRef(p.record, on) || !!under?.(p, on.id));
      return places.length ? [{ entry, places, link: places.find((p) => sameRef(p.record, on))?.link }] : [];
    })
    .sort((a, b) => b.entry.file.uploaded.localeCompare(a.entry.file.uploaded));
}

/** A file in a group: in Linked to, one row per record it's on; in Tags, one row per file. */
export interface FileRow {
  key: string;
  entry: FileEntry;
  places: Place[];
}
export interface FileGroup {
  id: string;
  label: string;
  tag?: FileTag;
  rows: FileRow[];
}

/** The entries whose name, path, records, kinds, jobs, parties or tags contain the search (any case): the Files page's search, and agents'. */
export function searchEntries(db: Pick<Db, 'jobs' | 'people' | 'accounts'>, entries: FileEntry[], q: string): FileEntry[] {
  const s = q.trim().toLowerCase();
  if (!s) return entries;
  const jobName = new Map(db.jobs.map((j) => [j.id, j.name]));
  const text = (e: FileEntry) =>
    [e.file.name, e.dropbox?.path, ...e.tags.map((t) => t.name), ...e.places.flatMap((p) => [p.label, p.kind, p.jobId && jobName.get(p.jobId), p.partyId && partyName(db, p.partyId)])].join(' ').toLowerCase();
  return entries.filter((e) => text(e).includes(s));
}
const newestFirst = (a: FileRow, b: FileRow) => b.entry.file.uploaded.localeCompare(a.entry.file.uploaded);

/** Linked to: each file under each kind of record it's on or linked to, kinds in alphabetical order, newest file first. */
export function linkedGroups(db: Pick<Db, 'jobs' | 'people' | 'accounts'>, entries: FileEntry[], q = ''): FileGroup[] {
  const groups = new Map<string, FileRow[]>();
  for (const e of searchEntries(db, entries, q)) {
    for (const p of e.places) {
      if (!groups.has(p.kind)) groups.set(p.kind, []);
      groups.get(p.kind)!.push({ key: `${p.record.collection}:${p.record.id}:${e.ref}`, entry: e, places: [p] });
    }
  }
  return [...groups].map(([kind, rows]) => ({ id: kind, label: kind, rows: rows.sort(newestFirst) })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Tags: each file under each of its tags, in the company's order of tags, then the files with none. */
export function tagGroups(db: Pick<FilesDb, 'jobs' | 'people' | 'accounts' | 'fileTags'>, entries: FileEntry[], q = ''): FileGroup[] {
  const found = searchEntries(db, entries, q);
  const row = (e: FileEntry): FileRow => ({ key: e.ref, entry: e, places: e.places });
  const groups: FileGroup[] = db.fileTags.map((t) => ({ id: t.id, label: t.name, tag: t, rows: found.filter((e) => e.tags.some((x) => x.id === t.id)).map(row).sort(newestFirst) }));
  groups.push({ id: '', label: 'No tags', rows: found.filter((e) => !e.tags.length).map(row).sort(newestFirst) });
  return groups.filter((g) => g.rows.length);
}
