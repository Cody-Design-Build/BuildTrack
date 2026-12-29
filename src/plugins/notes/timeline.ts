// A record's Log: its notes and its activity events in one list, newest first. Activity is merged
// here when the Log is shown, never copied into notes. Plain code, so agent tools can use it too.
import type { Activity, Db } from '../../data';
import { notesAbout, sameRef } from '../../core/notes/notes';
import type { Notable, Note, NoteKind, RecordRef } from '../../core/notes/types';

export type LogEntry = { type: 'note'; at: string; note: Note } | { type: 'activity'; at: string; activity: Activity };

/** What the Log shows: everything, one kind of note, or only activity events. */
export type LogShow = 'all' | NoteKind | 'activity';

/** The activity field that points at each kind of record. */
const ACTIVITY_FIELD: Partial<Record<string, keyof Activity>> = {
  jobs: 'jobId',
  people: 'partyId',
  accounts: 'partyId',
  budgets: 'budgetId',
  invoices: 'invoiceId',
  bills: 'billId',
  bidPackages: 'bidPackageId',
};

/**
 * When a note happened, to the second, for placing it among activity. A date without a time is
 * placed at the moment it was written when that was the same day, otherwise at the end of that day.
 */
export function noteMoment(n: Note): string {
  if (n.date.length > 10) return `${n.date}:00`.slice(0, 19);
  return n.created.startsWith(n.date) ? n.created.slice(0, 19) : `${n.date}T23:59:59`;
}

export const isDecision = (n: Note) => n.kind === 'decision' || !!n.decision;

/**
 * The record's Log, newest first: notes by when they happened (noteMoment), then when written;
 * activity events by their time, then the order they were recorded in. Within the same second a note
 * comes before an event. `show` picks one kind of note or only activity; `decisionsOnly` keeps only
 * decisions.
 */
export function logOf(db: Db, ref: RecordRef, show: LogShow = 'all', decisionsOnly = false): LogEntry[] {
  type Sorted = LogEntry & { tie: string | number };
  const out: Sorted[] = [];
  if (show !== 'activity') {
    for (const note of notesAbout(db, ref)) {
      if ((show === 'all' || note.kind === show) && (!decisionsOnly || isDecision(note))) out.push({ type: 'note', at: noteMoment(note), note, tie: note.created });
    }
  }
  const field = ACTIVITY_FIELD[ref.collection];
  if (field && !decisionsOnly && (show === 'all' || show === 'activity')) {
    db.activity.forEach((activity, i) => {
      if (activity[field] === ref.id) out.push({ type: 'activity', at: activity.date.slice(0, 19), activity, tie: i });
    });
  }
  const rank = (e: Sorted) => (e.type === 'note' ? 0 : 1);
  const later = (x: Sorted, y: Sorted) => (y.tie > x.tie ? 1 : y.tie < x.tie ? -1 : 0);
  return out.sort((x, y) => y.at.localeCompare(x.at) || rank(x) - rank(y) || later(x, y)).map(({ tie: _, ...e }) => e as LogEntry);
}

/** A document's log on its own page: its notes in the Log's order, without activity (the page has its Activity card). A bid's notes are on its package's (rollUp links them). */
export const docLogOf = (db: Db, ref: RecordRef): Note[] => logOf(db, ref, 'all').flatMap((e) => (e.type === 'note' ? [e.note] : []));

/** The records that belong to this one (a bid package's bids): those of other kinds whose `links` include it. */
export function partsOf(db: Db, notable: Notable[], ref: RecordRef): RecordRef[] {
  return notable.flatMap(({ collection, links }) => {
    if (!links || collection === ref.collection) return [];
    const list = (db as unknown as Record<string, { id: string }[] | undefined>)[collection] ?? [];
    return list.filter((r) => links(r, db).some((l) => sameRef(l, ref))).map((r) => ({ collection, id: r.id }));
  });
}
