// Notes and Abouts: a running log on jobs, people, companies and money documents, and a short
// summary of where things stand on jobs, people and companies. Core's: they attach to records
// from every module. The rules are in notes.ts.
import type { Db } from '../../data';

/** A record a note is about, e.g. { collection: 'jobs', id: 'j12' }. */
export interface RecordRef {
  collection: string;
  id: string;
}

export const NOTE_KINDS = ['note', 'call', 'email', 'sms', 'meeting', 'site visit', 'decision'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/**
 * One entry in the log. Its own record, so two people logging at once never clash. A note on a
 * document is also linked to the document's job and party (see rollUp in notes.ts). Links to
 * records deleted since are kept, and ignored when reading (liveLinks).
 */
export interface Note {
  id: string;
  about: RecordRef[]; // job, person, company, budget… one entry, several records
  kind: NoteKind;
  date: string; // when it happened (yyyy-mm-dd or ISO), not when it was typed
  author: string; // team member id
  byAgent?: boolean; // written by an agent on the author's behalf
  body: string; // markdown
  source?: { kind: 'email' | 'sms' | 'file' | 'link'; ref: string; label?: string }; // a link back, never a copy of an email
  decision?: { status: 'proposed' | 'decided' | 'reversed'; decidedBy?: string };
  created: string;
  updated: string;
}

/**
 * The summary of one job, person or company, in its own list so writing it never clashes with
 * edits to the record. Its id is the record's, `<collection>:<id>`. `version` goes up with every
 * save, and a save must name the version it read (putAbout).
 */
export interface About {
  id: string;
  about: RecordRef;
  body: string; // markdown
  from: string[]; // ids of the notes it was drawn from
  version: number;
  updated: string;
  updatedBy: string; // e.g. "Dana Cole" or "Dana Cole's agent"
  byAgent?: boolean;
}

/**
 * A kind of record that takes notes, declared by the plugin or core area that owns or offers it
 * (`notable`). `about` allows an About. `links` returns the job and party a record belongs to,
 * which a note on it is also linked to. `label` names a record and `href` is its page, for
 * showing a note's links.
 */
export interface Notable {
  collection: string;
  about?: boolean;
  links?(record: { id: string }, db: Db): RecordRef[];
  label?(record: { id: string }, db: Db): string;
  href?(record: { id: string }): string;
}
