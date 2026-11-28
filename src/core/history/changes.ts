// History as people read it: rows grouped into changes (one save, one change id), newest first,
// each with the records it touched and their fields before and after. Pure code.
import type { Db } from '../../data';
import { SCHEMA } from '../../records';
import { describeEntry } from './describe';
import type { ResolvedEntry, Via, Who } from './source';
import type { RecordChange } from './types';

type Rec = Record<string, unknown>;

/** One field of a record, before and after (undefined: not there). */
export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** One record a change touched. */
export interface RecordDiff {
  collection: string;
  recordId: string;
  op: RecordChange['op'];
  fields: FieldChange[];
}

export interface Change {
  id: string;
  at: string;
  who: Who;
  via: Via;
  description: string;
  records: RecordDiff[];
}

/** Rows a change writes along the way that people don't think of as records: the list of kinds, and activity entries (the description already says them). */
const HIDDEN = new Set([SCHEMA, 'activity']);

const isRecord = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** The fields that differ: for an edit only those that changed, for a create or a delete every field. A plain value (a `$meta` setting) is one field named after it. */
export function fieldChanges(e: RecordChange): FieldChange[] {
  if (!isRecord(e.before) && !isRecord(e.after)) return [{ field: e.recordId, before: e.before ?? undefined, after: e.after ?? undefined }];
  const a = isRecord(e.before) ? e.before : {};
  const b = isRecord(e.after) ? e.after : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => k !== 'id' && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((field) => ({ field, before: a[field], after: b[field] }));
}

/**
 * Entries (newest first) as changes, newest first. A change with only hidden rows is left out.
 * Rows saved before changes had descriptions are described from their first record.
 */
export function groupChanges(entries: ResolvedEntry[], db: Db): Change[] {
  const byId = new Map<string, ResolvedEntry[]>();
  for (const e of entries) {
    const rows = byId.get(e.changeId);
    if (rows) rows.push(e);
    else byId.set(e.changeId, [e]);
  }
  return [...byId.values()].flatMap((rows) => {
    const shown = rows.filter((e) => !HIDDEN.has(e.collection));
    if (!shown.length) return [];
    const [first] = rows;
    return [{
      id: first.changeId,
      at: first.at,
      who: first.who,
      via: first.via,
      description: rows.find((e) => e.description)?.description ?? describeEntry(shown[0], db),
      records: shown.map((e) => ({ collection: e.collection, recordId: e.recordId, op: e.op, fields: fieldChanges(e) })),
    }];
  });
}
