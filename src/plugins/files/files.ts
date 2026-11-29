// The Files plugin's rules: tagging and linking files, the company's tags, and the lists the Files
// page draws. Pure: no React or browser, so agents' tools can run the same rules.
//
// Each change has a reason function beside it (whyNot…): '' when it's allowed, otherwise why
// not. The change returns the data unchanged when there is a reason, and names itself for history.
import type { Db, StoredFile } from '../../data';
import type { FileUse } from '../sdk';
import type { Notable, RecordRef } from '../../core/notes/types';
import { recordOf, sameRef } from '../../core/notes/notes';
import { describedAs } from '../../core/history/described';
import { SLOTS } from '../../colors';
import { localIso, partyName, plural, uid } from '../../model';
import type { FileLink, FileRef, FileTag, FilesDb } from './types';

// ── Ids ────────────────────────────────────────────────────────────────────────────────────

/** The FileRef id of a file BuildTrack stores. */
export const storedRefId = (fileId: string) => `stored:${fileId}`;
/** A link's id: the same file and record always make the same link. */
export const linkId = (file: string, to: RecordRef) => `${file}|${to.collection}:${to.id}`;

/** What the rules need to know about a file to give it a FileRef. */
export type FileSubject = Pick<FileRef, 'id' | 'name' | 'path' | 'size' | 'modified'>;
export const storedSubject = (f: StoredFile): FileSubject => ({ id: storedRefId(f.fileId), name: f.name, path: '', size: f.size, modified: f.uploaded });

// ── Words ──────────────────────────────────────────────────────────────────────────────────

const quoted = (names: string[]) => names.map((n) => `“${n}”`).join(names.length === 2 ? ' and ' : ', ');
const filesWords = (names: string[]) => (names.length === 1 ? names[0] : plural(names.length, 'file'));
/** "budgetLines" → "budget lines". */
const words = (collection: string) => collection.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
/** The kind of record, plural, as the Files page groups links: "bidPackages" → "Bid packages". */
export const kindOf = (collection: string) => words(collection).replace(/^./, (c) => c.toUpperCase());

/** A linked record's name and page, from the plugin that owns its kind; undefined when it's gone or no kind that's on takes links. */
export function targetOf(db: Db, notable: Notable[], to: RecordRef): { label: string; href: string; kind: Notable } | undefined {
  const kind = notable.find((n) => n.collection === to.collection);
  const record = kind && recordOf(db, to);
  if (!kind || !record) return undefined;
  return { label: kind.label?.(record, db) || to.id, href: kind.href?.(record) ?? '', kind };
}

// ── Keeping FileRefs tidy ──────────────────────────────────────────────────────────────────

/** The data with `ids`' FileRefs touched (`updated`), or deleted when they have no tags and no links left. */
function settle(db: FilesDb, ids: Set<string>, now: string): FilesDb {
  const linked = new Set(db.fileLinks.filter((l) => ids.has(l.file)).map((l) => l.file));
  return {
    ...db,
    fileRefs: db.fileRefs.flatMap((r) => (!ids.has(r.id) ? [r] : r.tags.length || linked.has(r.id) ? [{ ...r, updated: now }] : [])),
  };
}

/** The data with a FileRef for every subject that has none yet. */
function withRefs(db: FilesDb, files: FileSubject[], now: string): FilesDb {
  const have = new Set(db.fileRefs.map((r) => r.id));
  const fresh = files.filter((f, i) => !have.has(f.id) && files.findIndex((x) => x.id === f.id) === i);
  return fresh.length ? { ...db, fileRefs: [...db.fileRefs, ...fresh.map((f): FileRef => ({ ...f, tags: [], updated: now }))] } : db;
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

/** Adds the tags to each file, making its FileRef if it has none. */
export function tagFiles(db: FilesDb, files: FileSubject[], tagIds: string[], now = localIso()): FilesDb {
  if (whyNotTagFiles(db, files, tagIds)) return db;
  const tagged = new Map(db.fileRefs.map((r) => [r.id, r.tags]));
  const touched = new Set(files.filter((f) => !tagIds.every((t) => tagged.get(f.id)?.includes(t))).map((f) => f.id));
  if (!touched.size) return db;
  const d = withRefs(db, files.filter((f) => touched.has(f.id)), now);
  const next = { ...d, fileRefs: d.fileRefs.map((r) => (touched.has(r.id) ? { ...r, tags: [...new Set([...r.tags, ...tagIds])], updated: now } : r)) };
  return describedAs(next, `Tagged ${filesWords(next.fileRefs.filter((r) => touched.has(r.id)).map((r) => r.name))} ${quoted(tagNames(db, tagIds))}`);
}

/** Takes the tags off each file. A file left with no tags and no links loses its FileRef. */
export function untagFiles(db: FilesDb, fileIds: string[], tagIds: string[], now = localIso()): FilesDb {
  const hit = db.fileRefs.filter((r) => fileIds.includes(r.id) && r.tags.some((t) => tagIds.includes(t)));
  if (!hit.length) return db;
  const touched = new Set(hit.map((r) => r.id));
  const next = settle({ ...db, fileRefs: db.fileRefs.map((r) => (touched.has(r.id) ? { ...r, tags: r.tags.filter((t) => !tagIds.includes(t)) } : r)) }, touched, now);
  return describedAs(next, `Removed ${quoted(tagNames(db, tagIds))} from ${filesWords(hit.map((r) => r.name))}`);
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

/** Links each file to the record, making its FileRef if it has none. Linking a file twice to one record keeps one link. */
export function linkFiles(db: FilesDb, notable: Notable[], files: FileSubject[], to: RecordRef, now = localIso()): FilesDb {
  if (whyNotLinkFiles(db, notable, files, to)) return db;
  const have = new Set(db.fileLinks.map((l) => l.id));
  const fresh = files.filter((f, i) => !have.has(linkId(f.id, to)) && files.findIndex((x) => x.id === f.id) === i);
  if (!fresh.length) return db;
  const d = withRefs(db, fresh, now);
  const links = fresh.map((f): FileLink => ({ id: linkId(f.id, to), file: f.id, to: { collection: to.collection, id: to.id } }));
  const next = settle({ ...d, fileLinks: [...d.fileLinks, ...links] }, new Set(fresh.map((f) => f.id)), now);
  return describedAs(next, `Linked ${filesWords(fresh.map((f) => f.name))} to ${targetOf(db, notable, to)?.label ?? to.id}`);
}

/** Unlinks each file from the record. A file left with no tags and no links loses its FileRef. */
export function unlinkFiles(db: FilesDb, notable: Notable[], fileIds: string[], to: RecordRef, now = localIso()): FilesDb {
  const gone = new Set(fileIds.map((f) => linkId(f, to)));
  const dropped = db.fileLinks.filter((l) => gone.has(l.id));
  if (!dropped.length) return db;
  const names = dropped.map((l) => db.fileRefs.find((r) => r.id === l.file)?.name ?? l.file);
  const next = settle({ ...db, fileLinks: db.fileLinks.filter((l) => !gone.has(l.id)) }, new Set(dropped.map((l) => l.file)), now);
  return describedAs(next, `Unlinked ${filesWords(names)} from ${targetOf(db, notable, to)?.label ?? to.id}`);
}

/** The data without links to a person or company being deleted (removeParty). */
export function unlinkParty(db: FilesDb, partyId: string, now = localIso()): FilesDb {
  const isParty = (l: FileLink) => (l.to.collection === 'people' || l.to.collection === 'accounts') && l.to.id === partyId;
  const dropped = db.fileLinks.filter(isParty);
  if (!dropped.length) return db;
  return settle({ ...db, fileLinks: db.fileLinks.filter((l) => !isParty(l)) }, new Set(dropped.map((l) => l.file)), now);
}

// ── The company's tags ─────────────────────────────────────────────────────────────────────

export const newTag = (): FileTag => ({ id: uid('tag'), name: '', color: 'blue', description: '' });

export function whyNotPutTag(db: FilesDb, tag: FileTag): string {
  const name = tag.name.trim();
  if (!name) return 'Give the tag a name.';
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

/** Deletes a tag and takes it off every file. */
export function removeTag(db: FilesDb, tagId: string, now = localIso()): FilesDb {
  const tag = db.fileTags.find((t) => t.id === tagId);
  if (!tag) return db;
  const touched = new Set(db.fileRefs.filter((r) => r.tags.includes(tagId)).map((r) => r.id));
  const stripped = db.fileRefs.map((r) => (touched.has(r.id) ? { ...r, tags: r.tags.filter((t) => t !== tagId) } : r));
  const next = settle({ ...db, fileTags: db.fileTags.filter((t) => t.id !== tagId), fileRefs: stripped }, touched, now);
  return describedAs(next, `Deleted tag “${tag.name}”${touched.size ? `, from ${plural(touched.size, 'file')}` : ''}`);
}

/** How many files carry each tag. */
export function tagCounts(db: FilesDb): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of db.fileRefs) for (const t of r.tags) out.set(t, (out.get(t) ?? 0) + 1);
  return out;
}

// ── What the Files page lists ──────────────────────────────────────────────────────────────

/** Where a file is: a record that holds it (fileUses/v1), or one it's linked to (`link` is the FileLink's id). */
export type Place = FileUse & { link?: string };

/** A file the page lists: the file, its tags, and every record it's on or linked to. */
export interface FileEntry {
  file: StoredFile;
  ref: string; // its FileRef id, whether or not the FileRef exists yet
  tags: FileTag[];
  places: Place[];
}

/**
 * Every file the plugins that are on hold (`uses`), with its tags and its links to records that
 * exist and whose kind takes links while its plugin is on (`notable`). Tags and links on a file no
 * record holds now (removed, or its plugin is off) are kept, and not listed.
 */
export function fileEntries(db: FilesDb, notable: Notable[], uses: FileUse[]): FileEntry[] {
  const refs = new Map(db.fileRefs.map((r) => [r.id, r]));
  const tags = new Map(db.fileTags.map((t) => [t.id, t]));
  const links = new Map<string, FileLink[]>();
  for (const l of db.fileLinks) {
    if (!links.has(l.file)) links.set(l.file, []);
    links.get(l.file)!.push(l);
  }
  const entries = new Map<string, FileEntry>();
  for (const u of uses) {
    const e = entries.get(u.file.fileId);
    if (e) e.places.push(u);
    else {
      const ref = storedRefId(u.file.fileId);
      entries.set(u.file.fileId, { file: u.file, ref, tags: (refs.get(ref)?.tags ?? []).flatMap((t) => tags.get(t) ?? []), places: [u] });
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
  return [...entries.values()];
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

/** The entries whose name, records, kinds, jobs, parties or tags contain the search (any case). */
function search(db: Pick<Db, 'jobs' | 'people' | 'accounts'>, entries: FileEntry[], q: string): FileEntry[] {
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
  for (const e of search(db, entries, q)) {
    for (const p of e.places) {
      if (!groups.has(p.kind)) groups.set(p.kind, []);
      groups.get(p.kind)!.push({ key: `${p.record.collection}:${p.record.id}:${e.file.fileId}`, entry: e, places: [p] });
    }
  }
  return [...groups].map(([kind, rows]) => ({ id: kind, label: kind, rows: rows.sort(newestFirst) })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Tags: each file under each of its tags, in the company's order of tags, then the files with none. */
export function tagGroups(db: Pick<FilesDb, 'jobs' | 'people' | 'accounts' | 'fileTags'>, entries: FileEntry[], q = ''): FileGroup[] {
  const found = search(db, entries, q);
  const row = (e: FileEntry): FileRow => ({ key: e.file.fileId, entry: e, places: e.places });
  const groups: FileGroup[] = db.fileTags.map((t) => ({ id: t.id, label: t.name, tag: t, rows: found.filter((e) => e.tags.some((x) => x.id === t.id)).map(row).sort(newestFirst) }));
  groups.push({ id: '', label: 'No tags', rows: found.filter((e) => !e.tags.length).map(row).sort(newestFirst) });
  return groups.filter((g) => g.rows.length);
}
