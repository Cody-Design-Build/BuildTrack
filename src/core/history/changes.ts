// History as people read it: rows grouped into changes (one save, one change id), newest first,
// each with the records it touched and their fields before and after. Pure code.
import type { Db } from '../../data';
import { META, SCHEMA } from '../../records';
import { describeEntry, labelOf, noun, words } from './describe';
import type { Connection, HistoryFilter, HistorySource, ResolvedEntry, Via, Who } from './source';
import type { HistoryEntry, RecordChange } from './types';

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
  /** Its kind and name as the change left it: "Invoice 12-3", "Job 235 Cedar - Pocket Door". */
  label: string;
  fields: FieldChange[];
}

export interface Change {
  id: string;
  at: string;
  who: Who;
  /** The account that made it (history's `by`), or null when unknown or in browser-only mode. */
  by: string | null;
  via: Via;
  description: string;
  /** What the client said about it: tool, reason, the CLI's label, how it was confirmed. */
  context: HistoryEntry['context'];
  records: RecordDiff[];
}

/**
 * Who made a change and how, in words: "Dana Cole · in the app", "Claude for Dana Cole",
 * "CLI · laptop for Dana Cole · nightly cost report · confirmed with --yes".
 */
export function madeBy({ who, via, context }: Pick<Change, 'who' | 'via' | 'context'>): string {
  const how = via.kind === 'person' ? `${who.name} · in the app` : via.kind === 'cli' ? `CLI · ${via.name} for ${who.name}` : `${via.name} for ${who.name}`;
  return [how, context?.label, context?.confirmed === 'flag' && 'confirmed with --yes'].filter(Boolean).join(' · ');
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

/** A record's kind and name as the change left it (as it was, for a delete): "Invoice 12-3"; a setting is named after itself, "Company name". */
function recordLabel(e: RecordChange): string {
  const data = isRecord(e.after) ? e.after : isRecord(e.before) ? e.before : { id: e.recordId };
  const said = e.collection === META ? words(e.recordId) : `${noun(e.collection)} ${labelOf(data)}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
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
      by: first.by,
      via: first.via,
      description: rows.find((e) => e.description)?.description ?? describeEntry(shown[0], db),
      context: first.context,
      records: shown.map((e) => ({ collection: e.collection, recordId: e.recordId, op: e.op, label: recordLabel(e), fields: fieldChanges(e) })),
    }];
  });
}

/** Entries a history screen asks for at a time. */
export const HISTORY_PAGE = 50;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The Changes page's filters as its address carries them (`?by=&via=&type=&since=`), as a query for
 * the first page. `since` is a day, from its start here; a value that isn't one of the choices is ignored.
 */
export function changesFilter(params: URLSearchParams): HistoryFilter {
  const via = params.get('via');
  const day = params.get('since') ?? '';
  const since = DAY.test(day) ? new Date(`${day}T00:00`) : undefined;
  return {
    by: params.get('by') || undefined,
    via: via === 'person' || via === 'agent' || via === 'cli' ? via : undefined,
    collection: params.get('type') || undefined,
    since: since && !Number.isNaN(since.getTime()) ? since.toISOString() : undefined,
    limit: HISTORY_PAGE,
  };
}

/** The entries loaded so far and the next page after them (older than the last `seq`), and whether there may be more. */
export async function nextPage(source: HistorySource, filter: HistoryFilter, loaded: ResolvedEntry[]): Promise<{ entries: ResolvedEntry[]; more: boolean }> {
  const rows = await source.list({ ...filter, before: loaded[loaded.length - 1]?.seq });
  return { entries: [...loaded, ...rows], more: rows.length === filter.limit };
}

/** The longest pause, in minutes, between two changes of one agent run. A guess: the one place to change it. */
export const RUN_GAP_MINUTES = 30;

/**
 * One agent run: the changes one connection (an agent or a CLI login) made for one person, each
 * within the gap of the next. Worked out when history is read; nothing about runs is stored.
 */
export interface Run {
  /** The connection, the person and the run's oldest change (runId): the same however the list was paged. */
  id: string;
  via: Connection;
  who: Who;
  by: string | null;
  /** When its oldest and its newest change were made. */
  start: string;
  end: string;
  /** Newest first. */
  changes: Change[];
}

/** A run's id. A client id or account id never holds a dot (both are UUIDs), so the id splits back into its parts. */
export const runId = (clientId: string, by: string | null, oldestChangeId: string) => `${clientId}.${by ?? ''}.${oldestChangeId}`;

/** The connection, person and change a run id names; undefined when it isn't one. */
export function parseRunId(id: string): { clientId: string; by: string; changeId: string } | undefined {
  const [clientId, by, ...rest] = id.split('.');
  const changeId = rest.join('.');
  return clientId && by !== undefined && changeId ? { clientId, by, changeId } : undefined;
}

/**
 * Agent and command-line changes (newest first, as groupChanges gives them) as runs, newest first.
 * A person's changes never join a run, and one between two of a run's changes doesn't break it.
 */
export function groupRuns(changes: Change[], gapMinutes = RUN_GAP_MINUTES): Run[] {
  const gap = gapMinutes * 60_000;
  const runs: { via: Connection; who: Who; by: string | null; changes: Change[]; oldest: number }[] = [];
  const open = new Map<string, (typeof runs)[number]>();
  for (const c of changes) {
    if (c.via.kind === 'person') continue;
    const key = `${c.via.clientId}\u0000${c.by ?? ''}`;
    const at = Date.parse(c.at);
    const run = open.get(key);
    if (run && run.oldest - at <= gap) {
      run.changes.push(c);
      run.oldest = at;
    } else {
      const fresh = { via: c.via, who: c.who, by: c.by, changes: [c], oldest: at };
      runs.push(fresh);
      open.set(key, fresh);
    }
  }
  return runs.map(({ via, who, by, changes: cs }) => {
    const oldest = cs[cs.length - 1];
    return { id: runId(via.clientId, by, oldest.id), via, who, by, start: oldest.at, end: cs[0].at, changes: cs };
  });
}

/** Who made a run, in words: "Claude for Dana Cole", "CLI · laptop for Dana Cole". */
export const runBy = ({ via, who }: Pick<Run, 'via' | 'who'>) => madeBy({ via, who, context: null });

/**
 * When a run happened, in words: "Nov 28, 10:02 AM–10:41 AM", or across days "Nov 28, 11:50 PM–Nov 29, 12:20 AM".
 * In this computer's time zone, or in `timeZone`, which is then named (the agent server runs in UTC).
 */
export function runSpan({ start, end }: Pick<Run, 'start' | 'end'>, timeZone?: string): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  const span = day(start) === day(end) ? `${day(start)}, ${time(start)}–${time(end)}` : `${day(start)}, ${time(start)}–${day(end)}, ${time(end)}`;
  return timeZone ? `${span} ${timeZone}` : span;
}
