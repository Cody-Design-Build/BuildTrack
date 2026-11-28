// What a change did, in plain words, for history. Sources in order:
//   1. an activity entry the rule added in the same change ("Proposal 135-4: Marked as approved");
//   2. a core area's or plugin's `describe` hook for the change's main record;
//   3. the generic words ("Created job 2243 Lincoln", "Edited 3 fields on job 2243 Lincoln").
// Plain code: the app and the agent server both use it.
import type { Activity, Db } from '../../data';
import { META, SCHEMA, type AnyDb, type Changes } from '../../records';
import { DESCRIBERS } from '../../seed';
import type { RecordChange } from './types';

type Rec = Record<string, unknown>;

/** Above this many records, a change without an activity entry is just counted. */
const MANY = 20;

/** A short human name for any record: "Proposal 135-4", a name, a person's name, a title… or its id. */
export function labelOf(r: Rec): string {
  const s = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '');
  const person = [s('firstName'), s('lastName')].filter(Boolean).join(' ');
  return [s('kind'), s('number')].filter(Boolean).join(' ') || s('name') || person || s('title') || s('description') || s('id');
}

/** "budgetLines" → "budget lines"; an installed plugin's "acme.punch-list.items" → "items". */
export const words = (name: string) => name.split('.').pop()!.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

/** One record of a collection: "jobs" → "job", "people" → "person", "activity" → "activity". */
export function noun(collection: string) {
  const w = words(collection);
  if (w.endsWith('people')) return `${w.slice(0, -6)}person`;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** The records a change touches, each with its before and after, as history keeps them ($schema aside). */
export function recordChanges(prev: AnyDb, { upserts, deletes }: Changes): RecordChange[] {
  const lists = new Map<string, Map<string, unknown>>();
  const old = (collection: string, id: string): unknown => {
    if (collection === META) return prev[id];
    let byId = lists.get(collection);
    if (!byId) lists.set(collection, (byId = new Map(((prev[collection] ?? []) as Rec[]).map((r) => [String(r.id), r]))));
    return byId.get(id);
  };
  const out: RecordChange[] = [];
  for (const r of upserts) {
    if (r.collection === SCHEMA) continue;
    const before = old(r.collection, r.id);
    out.push({ collection: r.collection, recordId: r.id, op: before === undefined ? 'insert' : 'update', before: before ?? null, after: r.data });
  }
  for (const d of deletes) out.push({ collection: d.collection, recordId: d.id, op: 'delete', before: old(d.collection, d.id) ?? null, after: null });
  return out;
}

/** True when the record points at `id` (a field holding it, or a list of ids including it). */
const refersTo = (e: RecordChange, id: string) =>
  Object.values(((e.after ?? e.before) ?? {}) as Rec).some((v) => v === id || (Array.isArray(v) && v.includes(id)));

/** The generic words for one record's change. */
function generic(e: RecordChange): string {
  if (e.collection === META) return `${e.op === 'delete' ? 'Cleared' : 'Changed'} the ${words(e.recordId)}`;
  const thing = `${noun(e.collection)} ${labelOf(((e.after ?? e.before) ?? { id: e.recordId }) as Rec)}`;
  if (e.op === 'insert') return `Created ${thing}`;
  if (e.op === 'delete') return `Deleted ${thing}`;
  const a = (e.before ?? {}) as Rec;
  const b = (e.after ?? {}) as Rec;
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  return fields.length === 1 ? `Edited ${words(fields[0])} on ${thing}` : `Edited ${fields.length} fields on ${thing}`;
}

/** One record's change in words: the first hook that answers, else the generic words. */
export function describeEntry(e: RecordChange, db: Db): string {
  for (const hook of DESCRIBERS) {
    const said = hook(e, db);
    if (said) return said;
  }
  return generic(e);
}

/** Descriptions given to a version of the data by whoever made it (an undo in the app), which win over working one out. */
const given = new WeakMap<object, string>();

/** Gives the change that makes `db` its own words: the save that sends `db` uses them. Returns `db`. */
export function describedAs<T extends object>(db: T, description: string): T {
  given.set(db, description);
  return db;
}

/** What turning `prev` into `next` with `changes` did, in a sentence: the words given to `next` (describedAs), else worked out. */
export function describeChange(prev: AnyDb, next: AnyDb, changes: Changes): string {
  const own = given.get(next);
  if (own) return own;
  const all = recordChanges(prev, changes);
  const logged = all.filter((e) => e.collection === 'activity' && e.op === 'insert').map((e) => e.after as Activity);
  if (logged.length) {
    const first = [logged[0].doc, logged[0].text].filter(Boolean).join(': ');
    return logged.length > 1 ? `${first} and ${logged.length - 1} more` : first;
  }
  const rest = all.filter((e) => e.collection !== 'activity');
  if (!rest.length) return all.length ? 'Changed the activity log' : 'Changed which kinds of records the data has';
  if (rest.length > MANY) return `Changed ${rest.length} records`;
  // The main record is the one the others point at (a job and its links, a budget and its lines).
  const pointers = (m: RecordChange) => rest.filter((e) => e !== m && refersTo(e, m.recordId)).length;
  const main = rest.reduce((best, e) => (pointers(e) > pointers(best) ? e : best));
  const others = rest.filter((e) => e !== main && !refersTo(e, main.recordId)).length;
  const said = describeEntry(main, next as unknown as Db);
  return others ? `${said} and ${others} more ${others === 1 ? 'change' : 'changes'}` : said;
}
