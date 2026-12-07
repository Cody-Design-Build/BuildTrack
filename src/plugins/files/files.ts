// The Files plugin's rules: tagging and linking stored files, the company's tags, and the lists
// the Files page draws. Pure: no React or browser, so agents' tools can run the same rules.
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
import type { FileLink, FileTag, FileTagging, FilesDb } from './types';

// ── Ids ────────────────────────────────────────────────────────────────────────────────────

/** A stored file's id in this plugin's records. */
export const storedRefId = (fileId: string) => `stored:${fileId}`;
export const isStored = (ref: string) => ref.startsWith('stored:');
/** A tag's id on a file: the same file and tag always make the same record. */
export const taggingId = (file: string, tagId: string) => `${file}|tag:${tagId}`;
/** A link's id: the same file and record always make the same link. */
export const linkId = (file: string, to: RecordRef) => `${file}|${to.collection}:${to.id}`;
/** Every tagging and link of a file has an id starting with this, which is how its History finds them. */
export const annotationPrefix = (file: string) => `${file}|`;
export const ANNOTATIONS = ['fileTaggings', 'fileLinks'] as const;

/** A file as the rules need it: its id in this plugin's records, and its name to describe the change. */
export interface FileSubject {
  id: string;
  name: string;
}
export const storedSubject = (f: StoredFile): FileSubject => ({ id: storedRefId(f.fileId), name: f.name });
/** Any listed file as a subject: its id in this plugin's records and name. */
export const subjectOf = (e: FileEntry): FileSubject => ({ id: e.ref, name: e.file.name });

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
  return describedAs({ ...db, fileTaggings: [...db.fileTaggings, ...fresh] }, `Tagged ${filesWords(tagged)} ${quoted(tagNames(db, tagIds))}`);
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
  return describedAs({ ...db, fileLinks: [...db.fileLinks, ...links] }, `Linked ${filesWords(fresh)} to ${targetOf(db, notable, to)?.label ?? to.id}`);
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

/** A stored file the page lists: the file, its tags, and every record it's on or linked to. */
export interface FileEntry {
  file: StoredFile;
  ref: string; // its id in this plugin's records (storedRefId)
  tags: FileTag[]; // in the company's order of tags
  places: Place[];
}

const IMAGE_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic' };
/** A file's type from its name: an image type, PDF, or '' for anything else. */
export function typeOf(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return IMAGE_TYPES[ext] ?? (ext === 'pdf' ? 'application/pdf' : '');
}

/**
 * Every stored file the plugins that are on hold (`uses`) plus standalone stored files uploaded
 * via Local Files (`fileRefs` with `stored:` ids), with its tags and its links to records that
 * exist and whose kind takes links while its plugin is on (`notable`). The one place the page and
 * Settings read files from, so their counts agree. Taggings and links of a file no record holds now
 * (its attachment removed, or its plugin off), legacy outside references, and taggings of a deleted
 * tag are kept in the data untouched and ignored here.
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
    if (isLinked(u.file.fileId)) continue;
    const ref = storedRefId(u.file.fileId);
    const e = entries.get(ref);
    if (e) {
      if (!e.places.some((p) => sameRef(p.record, u.record))) e.places.push(u); // old data can hold one file twice on a record: one place
    } else {
      entries.set(ref, { file: u.file, ref, tags: sortedTags(ref), places: [u] });
    }
  }
  for (const id of new Set([...tagsOf.keys(), ...links.keys()])) {
    if (entries.has(id) || !isStored(id)) continue;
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
  // a standalone stored file whose only links point at records that are gone has nothing left to list it by
  return [...entries.values()].filter((e) => !refs.has(e.ref) || e.tags.length || e.places.length);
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

/** The entries whose name, records, kinds, jobs, parties or tags contain the search (any case): the Files page's search, and agents'. */
export function searchEntries(db: Pick<Db, 'jobs' | 'people' | 'accounts'>, entries: FileEntry[], q: string): FileEntry[] {
  const s = q.trim().toLowerCase();
  if (!s) return entries;
  const jobName = new Map(db.jobs.map((j) => [j.id, j.name]));
  const text = (e: FileEntry) =>
    [e.file.name, ...e.tags.map((t) => t.name), ...e.places.flatMap((p) => [p.label, p.kind, p.jobId && jobName.get(p.jobId), p.partyId && partyName(db, p.partyId)])].join(' ').toLowerCase();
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
