// Notes and Abouts (types.ts): the rules every screen and agent tool applies. Pure: no React or
// browser, so the agent server runs them.
//
// Rules that check links take `notable`: the kinds of record that take notes, as every core area
// and plugin declares them (NOTABLE in src/seed.ts). Links to records deleted since are kept in
// the note and ignored when reading (liveLinks), so nothing rewrites notes when a record goes and
// undoing the delete brings its notes back.
import type { Db } from '../../data';
import { localIso, uid } from '../../model';
import { NOTE_KINDS, type About, type Notable, type Note, type RecordRef } from './types';

/** The record a link points at, or undefined when it's gone. */
export const recordOf = (db: Db, ref: RecordRef) => {
  const list = (db as unknown as Record<string, unknown>)[ref.collection];
  return Array.isArray(list) ? (list as { id: string }[]).find((r) => r.id === ref.id) : undefined;
};
export const sameRef = (a: RecordRef, b: RecordRef) => a.collection === b.collection && a.id === b.id;

/** The id of a record's About: `<collection>:<id>`. */
export const aboutId = (ref: RecordRef) => `${ref.collection}:${ref.id}`;

/** Who an About says updated it (`updatedBy`): the person, or "<person>'s agent" when an agent wrote it for them. */
export const aboutWriter = (person: string, byAgent = false) => (byAgent ? `${person}'s agent` : person);

/** A job as a link, for `notable` links; none when the record has no job. */
export const jobRef = (jobId: string): RecordRef[] => (jobId ? [{ collection: 'jobs', id: jobId }] : []);

/** A party (person or company) as a link, for `notable` links; none when it isn't there. */
export function partyRef(db: Db, partyId: string): RecordRef[] {
  if (db.accounts.some((a) => a.id === partyId)) return [{ collection: 'accounts', id: partyId }];
  if (db.people.some((p) => p.id === partyId)) return [{ collection: 'people', id: partyId }];
  return [];
}

/**
 * The links a note on these records gets: each of them, then the job and party each belongs to
 * (its kind's `links`, e.g. an invoice's job and customer), once each.
 */
export function rollUp(db: Db, notable: Notable[], about: RecordRef[]): RecordRef[] {
  const out: RecordRef[] = [];
  const add = (r: RecordRef) => {
    if (!out.some((x) => sameRef(x, r))) out.push({ collection: r.collection, id: r.id });
  };
  for (const r of about) {
    add(r);
    const record = recordOf(db, r);
    const links = notable.find((n) => n.collection === r.collection)?.links;
    if (record && links) links(record, db).filter((l) => recordOf(db, l)).forEach(add);
  }
  return out;
}

/** The note's links to records that still exist. */
export const liveLinks = (db: Db, note: Pick<Note, 'about'>): RecordRef[] => note.about.filter((r) => recordOf(db, r));

/** The notes about a record, newest first: by when it happened, then when it was written. */
export const notesAbout = (db: Db, ref: RecordRef): Note[] =>
  db.notes.filter((n) => n.about.some((r) => sameRef(r, ref))).sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));

/**
 * Why a note can't be saved like this ('' when it can). Each link must be to a record that exists,
 * of a kind that takes notes. On an edit, pass the note as it was (`before`): links it already had
 * are kept even when their record has been deleted since.
 */
export function whyNotNote(db: Db, notable: Notable[], note: Pick<Note, 'about' | 'kind' | 'date' | 'author' | 'body'>, before?: Pick<Note, 'about'>): string {
  if (!NOTE_KINDS.includes(note.kind)) return `A note's kind is one of: ${NOTE_KINDS.join(', ')}.`;
  if (!/^\d{4}-\d{2}-\d{2}/.test(note.date)) return 'A note needs the date it happened (yyyy-mm-dd).';
  if (!note.body.trim()) return 'A note needs some text.';
  if (!note.author) return 'A note needs its author, a team member.';
  if (!note.about.length) return 'Link the note to at least one record.';
  for (const r of note.about) {
    if (before?.about.some((b) => sameRef(b, r))) continue;
    if (!notable.some((n) => n.collection === r.collection)) {
      return `Notes can't be linked to ${r.collection}. Link the record it belongs to (${notable.map((n) => n.collection).join(', ')}) and mention it in the text.`;
    }
    if (!recordOf(db, r)) return `There's no record ${r.id} in ${r.collection} to link to.`;
  }
  return '';
}

/**
 * Why this decision can't be logged ('' when it can). An agent may log a decision as proposed;
 * marking it decided needs a person, or a source quoting the person who decided. `byAgent`: an
 * agent is making this change. `before`: the note as it was, on an edit.
 */
export function whyNotDecide(note: Pick<Note, 'decision' | 'source'>, byAgent: boolean, before?: Pick<Note, 'decision'>): string {
  const deciding = note.decision?.status === 'decided' && before?.decision?.status !== 'decided';
  if (byAgent && deciding && !note.source) return 'An agent can log a decision as proposed. Marking it decided needs a person, or a source quoting the person who decided.';
  return '';
}

export function findBySourceRef(db: Db, ref: string): Note | undefined {
  const key = ref.trim();
  if (!key) return undefined;
  return db.notes.find((n) => (n.source?.ref ?? '').trim() === key);
}

/**
 * Why this note's source.ref can't be saved ('' when allowed): refuses when another note already
 * has the same trimmed non-empty source.ref. Pass the note's id as `ignoreId` when editing it.
 */
export function whyNotDuplicateSource(db: Db, note: Pick<Note, 'source'>, ignoreId?: string): string {
  const key = note.source?.ref?.trim() ?? '';
  if (!key) return '';
  const existing = db.notes.find((n) => n.id !== ignoreId && (n.source?.ref ?? '').trim() === key);
  if (!existing) return '';
  return `A note with source "${key}" already exists (${existing.id}, ${existing.date}).`;
}

/** A note to add: everything but what putNote fills in. */
export type NoteInput = Omit<Note, 'id' | 'created' | 'updated'> & { id?: string };

/**
 * Adds a note, also linked to the job and party of each record it's on (rollUp). Saving it again
 * with the same id replaces it. Leaves the data unchanged when whyNotNote, whyNotDecide or
 * whyNotDuplicateSource refuses.
 */
export function putNote(db: Db, notable: Notable[], input: NoteInput): Db {
  if (whyNotNote(db, notable, input) || whyNotDecide(input, !!input.byAgent) || whyNotDuplicateSource(db, input, input.id)) return db;
  const t = localIso();
  const old = input.id ? db.notes.find((n) => n.id === input.id) : undefined;
  const note: Note = { ...input, id: input.id ?? uid('n'), about: rollUp(db, notable, input.about), created: old?.created ?? t, updated: t };
  return { ...db, notes: old ? db.notes.map((n) => (n === old ? note : n)) : [...db.notes, note] };
}

export type NoteChanges = Partial<Pick<Note, 'about' | 'kind' | 'date' | 'body' | 'source' | 'decision'>>;

/** Saves changes to a note. `byAgent`: an agent is making them. Unchanged when refused. */
export function editNote(db: Db, notable: Notable[], id: string, changes: NoteChanges, byAgent = false): Db {
  const old = db.notes.find((n) => n.id === id);
  if (!old) return db;
  const next: Note = { ...old, ...changes, updated: localIso() };
  if (whyNotNote(db, notable, next, old) || whyNotDecide(next, byAgent, old) || whyNotDuplicateSource(db, next, id)) return db;
  if (changes.about) next.about = rollUp(db, notable, changes.about);
  return { ...db, notes: db.notes.map((n) => (n === old ? next : n)) };
}

export const deleteNote = (db: Db, id: string): Db => ({ ...db, notes: db.notes.filter((n) => n.id !== id) });

/** The most characters an About holds: a summary of about 8 lines, with the detail left in the log. */
export const ABOUT_MAX = 1200;

/**
 * Why this About can't be saved ('' when it can): its record exists and is of a kind that takes
 * an About, its text (`body`, when given) is at most ABOUT_MAX characters, and `version` is the one
 * that was read (0 when it had none), so nobody saves over a newer one.
 */
export function whyNotAbout(db: Db, notable: Notable[], about: RecordRef, version: number, body?: string): string {
  if (!notable.some((n) => n.collection === about.collection && n.about)) {
    return `${about.collection} records don't take an About; ${notable.filter((n) => n.about).map((n) => n.collection).join(', ')} do.`;
  }
  if (!recordOf(db, about)) return `There's no record ${about.id} in ${about.collection}.`;
  if (body !== undefined && body.length > ABOUT_MAX) {
    return `An About is at most ${ABOUT_MAX.toLocaleString('en-US')} characters (this one is ${body.length.toLocaleString('en-US')}). Keep it to about 8 lines and leave the detail in the log.`;
  }
  const current = db.abouts.find((a) => a.id === aboutId(about))?.version ?? 0;
  if (version !== current) return `This About changed after it was read (read version ${version}, now version ${current}). Read it again and start from the new text.`;
  return '';
}

/** An About to save: everything but what putAbout fills in. */
export type AboutInput = Pick<About, 'about' | 'body' | 'from' | 'updatedBy' | 'byAgent'>;

/** Saves a record's About over the version that was read, as the next version. Unchanged when whyNotAbout refuses. */
export function putAbout(db: Db, notable: Notable[], input: AboutInput, version: number): Db {
  if (whyNotAbout(db, notable, input.about, version, input.body)) return db;
  const id = aboutId(input.about);
  const next: About = { ...input, id, about: { collection: input.about.collection, id: input.about.id }, version: version + 1, updated: localIso() };
  return { ...db, abouts: db.abouts.some((a) => a.id === id) ? db.abouts.map((a) => (a.id === id ? next : a)) : [...db.abouts, next] };
}
