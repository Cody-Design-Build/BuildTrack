// Undoing one change: each record it touched goes back to how it was before, as a new change
// described "Undo: <description>". Undoing an agent run undoes its changes one by one, newest
// first, as one new change. A record that changed again afterwards is in conflict and is
// never touched. Core areas and plugins refuse an undo their rules don't allow (`whyNotUndo`) and
// recompute what their rules derive afterwards (`afterUndo`), gathered in src/seed.ts.
// Pure code: the app's Undo buttons and the agent tools `undo_change` and `undo_run` plan with it.
import type { Db } from '../../data';
import { adminOnly, META, SCHEMA, type Key } from '../../records';
import { RETIRED_LISTS, UNDO_RULES } from '../../seed';
import { groupChanges, groupRuns, parseRunId, RUN_GAP_MINUTES, runBy, runSpan, type Run } from './changes';
import { describeEntry, labelOf, noun, words } from './describe';
import type { HistorySource, ResolvedEntry, Who } from './source';
import type { RecordChange } from './types';

type Rec = Record<string, unknown>;

/** Who is undoing: their team member id, their account (as history's `by` names it), and whether they are an owner or admin. */
export interface UndoActor {
  memberId?: string;
  accountId?: string | null;
  admin: boolean;
}

/** One change as undo reads it: who made it, its words, and each record's state before and after it ($schema aside). */
export interface ChangeToUndo {
  id: string;
  description: string;
  who: Who;
  /** The account that made it (history's `by`), or null when unknown or in browser-only mode. */
  by: string | null;
  records: RecordChange[];
}

/** What undoing a change would do: the data after it, the records it puts back, the ones left alone, and a reason that stops it all. */
export interface UndoPlan {
  next: Db;
  restored: Key[];
  conflicts: { key: Key; why: string }[];
  /** '' when the undo is allowed. */
  refused: string;
}

const keyOf = (r: RecordChange): Key => ({ collection: r.collection, id: r.recordId });

/**
 * A change's history rows (any order) as one change to undo: per record, its state before the
 * first row and after the last. Undefined when there are none.
 */
export function changeToUndo(entries: ResolvedEntry[], db: Db): ChangeToUndo | undefined {
  const rows = [...entries].sort((a, b) => a.seq - b.seq).filter((e) => e.collection !== SCHEMA);
  if (!rows.length) return undefined;
  const byKey = new Map<string, RecordChange>();
  for (const e of rows) {
    const k = `${e.collection}\u0000${e.recordId}`;
    const seen = byKey.get(k);
    byKey.set(k, { collection: e.collection, recordId: e.recordId, before: seen ? seen.before : e.before, after: e.after, op: e.op });
  }
  const records = [...byKey.values()].map((r) => ({ ...r, op: r.before == null ? 'insert' as const : r.after == null ? 'delete' as const : 'update' as const }));
  const shown = records.find((r) => r.collection !== 'activity') ?? records[0];
  const newest = rows[rows.length - 1];
  return {
    id: newest.changeId,
    description: rows.find((e) => e.description)?.description ?? describeEntry(shown, db),
    who: newest.who,
    by: newest.by,
    records,
  };
}

/** History rows (any order) as the changes they make up, newest first, each ready to undo. */
export function changesToUndo(entries: ResolvedEntry[], db: Db): ChangeToUndo[] {
  const byId = new Map<string, ResolvedEntry[]>();
  for (const e of entries) {
    const rows = byId.get(e.changeId);
    if (rows) rows.push(e);
    else byId.set(e.changeId, [e]);
  }
  const newest = (rows: ResolvedEntry[]) => Math.max(...rows.map((e) => e.seq));
  return [...byId.values()].sort((a, b) => newest(b) - newest(a)).flatMap((rows) => changeToUndo(rows, db) ?? []);
}

/** Rows read per page: the database returns at most 1,000 (`max_rows` in supabase/config.jsonc). */
const PAGE = 1000;

/** Every history row of one change, read page by page. */
export async function readChange(source: HistorySource, changeId: string): Promise<ResolvedEntry[]> {
  const out: ResolvedEntry[] = [];
  for (let before: number | undefined; ;) {
    const rows = await source.list({ changeId, before, limit: PAGE });
    out.push(...rows);
    if (rows.length < PAGE) return out;
    before = rows[rows.length - 1].seq;
  }
}

/** Rows read per page around a run: enough to cross the gap that ends it in one read, most times. */
const RUN_PAGE = 250;

/**
 * Every history row of the run `runId` names, newest first; empty when there is no such run. A
 * list of changes is paged, so a run seen on one page may go on past it: this reads the
 * connection's history back from the change the id names, and forward from it, until the gap
 * ends the run, whatever the list showed. So an id worked out from part of a run still reads
 * all of it.
 */
export async function readRun(source: HistorySource, runId: string, db: Db, gapMinutes = RUN_GAP_MINUTES): Promise<ResolvedEntry[]> {
  const id = parseRunId(runId);
  if (!id) return [];
  const mine = (e: ResolvedEntry) => e.clientId === id.clientId && (e.by ?? '') === id.by;
  const anchor = await readChange(source, id.changeId);
  if (!anchor.length || !anchor.every(mine)) return [];
  const rows = new Map(anchor.map((e) => [e.seq, e]));
  const run = (): Run | undefined => {
    const changes = groupChanges([...rows.values()].filter(mine).sort((a, b) => b.seq - a.seq), db);
    return groupRuns(changes, gapMinutes).find((r) => r.changes.some((c) => c.id === id.changeId));
  };
  const gap = gapMinutes * 60_000;
  const seqs = anchor.map((e) => e.seq);
  // back, then forward, a page at a time, until a page ends past the gap (or there is no more)
  for (const [direction, from] of [['before', Math.min(...seqs)], ['after', Math.max(...seqs)]] as const) {
    for (let at = from; ;) {
      const page = await source.list({ clientId: id.clientId, [direction]: at, limit: RUN_PAGE });
      for (const e of page) rows.set(e.seq, e);
      const last = page[page.length - 1];
      const r = run();
      if (page.length < RUN_PAGE || !r) break;
      const past = direction === 'before' ? Date.parse(last.at) < Date.parse(r.start) - gap : Date.parse(last.at) > Date.parse(r.end) + gap;
      if (past) break;
      at = last.seq;
    }
  }
  const ids = new Set(run()?.changes.map((c) => c.id));
  return [...rows.values()].filter((e) => ids.has(e.changeId)).sort((a, b) => b.seq - a.seq);
}

/** Why `actor` may not undo this change ('' when they may): their own changes (in the app or through their agents), or anyone's for an owner or admin. */
export function whyNotUndoBy(change: Pick<ChangeToUndo, 'who' | 'by' | 'records'>, actor: UndoActor): string {
  if (actor.admin) return '';
  if (change.records.some((r) => adminOnly(keyOf(r)))) return 'Only owners and admins can undo a change to plugins, skills, or document templates.';
  const own = (!!actor.memberId && change.who.memberId === actor.memberId) || (!!actor.accountId && change.by === actor.accountId);
  return own ? '' : `Only the person who made a change, or an owner or admin, can undo it. ${change.who.name} made this one.`;
}

/** Key order and missing versus undefined fields don't make two records differ (the database stores JSON). */
function canonical(v: unknown): string {
  return JSON.stringify(v ?? null, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Rec)[k]])) : x));
}

/** Looks records up by id, indexing each list once. */
function lookup(db: Db) {
  const any = db as unknown as Rec;
  const lists = new Map<string, Map<string, unknown>>();
  return (k: Key): unknown => {
    if (k.collection === META) return any[k.id] ?? null;
    let byId = lists.get(k.collection);
    if (!byId) lists.set(k.collection, (byId = new Map(((any[k.collection] ?? []) as Rec[]).map((r) => [String(r.id), r]))));
    return byId.get(k.id) ?? null;
  };
}

/** The data with each record put back as it was before the change: re-created at the end of its list, removed, or written back. */
function putBack(db: Db, records: RecordChange[]): Db {
  const out: Rec = { ...(db as unknown as Rec) };
  const byList = new Map<string, Map<string, unknown>>();
  for (const r of records) {
    if (r.collection === META) {
      if (r.before == null) delete out[r.recordId];
      else out[r.recordId] = r.before;
    } else {
      let m = byList.get(r.collection);
      if (!m) byList.set(r.collection, (m = new Map()));
      m.set(r.recordId, r.before);
    }
  }
  for (const [collection, back] of byList) {
    const list = (out[collection] ?? []) as Rec[];
    const kept = list.flatMap((x) => {
      if (!back.has(String(x.id))) return [x];
      const was = back.get(String(x.id));
      back.delete(String(x.id));
      return was == null ? [] : [was as Rec];
    });
    out[collection] = [...kept, ...[...back.values()].filter((v) => v != null)];
  }
  return out as unknown as Db;
}

/**
 * What undoing `change` would do to `db`, the data as it is now. A record still as the change left
 * it goes back; one already as it was before is skipped; any other is in conflict and left alone.
 * With conflicts and no `skipConflicts`, nothing is undone. Running it again on its own result
 * restores nothing. `activity` rows go back with the change; `$schema` rows and records of a
 * retired list (RETIRED_LISTS) never do.
 */
export function planUndo(db: Db, change: ChangeToUndo, actor: UndoActor, { skipConflicts }: { skipConflicts: boolean }): UndoPlan {
  const refused = whyNotUndoBy(change, actor) || UNDO_RULES.whyNot.map((why) => why(db, change)).find(Boolean) || '';
  if (refused) return { next: db, restored: [], conflicts: [], refused };
  const now = lookup(db);
  const todo: RecordChange[] = [];
  const conflicts: UndoPlan['conflicts'] = [];
  for (const r of change.records) {
    if (r.collection === SCHEMA || RETIRED_LISTS.includes(r.collection)) continue;
    const current = canonical(now(keyOf(r)));
    if (current === canonical(r.before)) continue;
    if (current === canonical(r.after)) todo.push(r);
    else conflicts.push({ key: keyOf(r), why: current === 'null' ? 'deleted since' : r.after == null ? 'created again since' : 'changed since' });
  }
  if (conflicts.length && !skipConflicts) return { next: db, restored: [], conflicts, refused: '' };
  if (!todo.length) return { next: db, restored: [], conflicts, refused: '' };
  const next = UNDO_RULES.after.reduce((d, after) => after(d, todo), putBack(db, todo));
  return { next, restored: todo.map(keyOf), conflicts, refused: '' };
}

const keyText = (k: Key) => `${k.collection}\u0000${k.id}`;

/**
 * What undoing a run's changes (newest first) would do to `db`: `planUndo` on each, newest first,
 * each on the data the one before left, as one plan. A record in conflict in any of its changes is
 * left alone in all of them, so `restored` and `conflicts` never share a record; `restored` holds
 * only records the plan changes. A change a rule refuses refuses the whole run, with its reason,
 * and nothing changes: half a run undone could leave money documents out of step with each other.
 */
export function planUndoRun(db: Db, changes: ChangeToUndo[], actor: UndoActor, { skipConflicts }: { skipConflicts: boolean }): UndoPlan {
  const leftAlone = new Map<string, UndoPlan['conflicts'][number]>();
  for (;;) {
    let next = db;
    const restored = new Map<string, Key>();
    const conflicts = new Map(leftAlone);
    for (const change of changes) {
      const own = leftAlone.size ? { ...change, records: change.records.filter((r) => !leftAlone.has(keyText(keyOf(r)))) } : change;
      const plan = planUndo(next, own, actor, { skipConflicts: true });
      if (plan.refused) return { next: db, restored: [], conflicts: [], refused: `Can't undo "${change.description}": ${plan.refused}` };
      next = plan.next;
      for (const k of plan.restored) restored.set(keyText(k), k);
      for (const c of plan.conflicts) if (!conflicts.has(keyText(c.key))) conflicts.set(keyText(c.key), c);
    }
    // a record put back by a newer change and in conflict in an older one: plan again without it
    const both = [...conflicts.keys()].filter((k) => restored.has(k) && !leftAlone.has(k));
    if (both.length) {
      for (const k of both) leftAlone.set(k, conflicts.get(k)!);
      continue;
    }
    if (conflicts.size && !skipConflicts) return { next: db, restored: [], conflicts: [...conflicts.values()], refused: '' };
    // only records that end up different: a run whose own undo joined it (the same connection) has nothing left to put back
    const [was, now] = [lookup(db), lookup(next)];
    const changed = [...restored.values()].filter((k) => canonical(was(k)) !== canonical(now(k)));
    return { next: changed.length ? next : db, restored: changed, conflicts: [...conflicts.values()], refused: '' };
  }
}

/** The undo's own description. */
export const undoDescription = (change: Pick<ChangeToUndo, 'description'>) => `Undo: ${change.description}`;

/** A run's undo's description: "Undo: Claude's run for Dana Cole, 3 changes, Nov 28, 10:02 AM–10:41 AM". */
export function runUndoDescription(run: Pick<Run, 'via' | 'who' | 'start' | 'end' | 'changes'>, timeZone?: string): string {
  const name = run.via.kind === 'cli' ? `CLI · ${run.via.name}` : run.via.name;
  const n = run.changes.length;
  return `Undo: ${name}'s run for ${run.who.name}, ${n} ${n === 1 ? 'change' : 'changes'}, ${runSpan(run, timeZone)}`;
}

/** Who made a run and when, in one line: "Claude for Dana Cole · Nov 28, 10:02 AM–10:41 AM · 3 changes". */
export function runLine(run: Pick<Run, 'via' | 'who' | 'start' | 'end' | 'changes'>, timeZone?: string): string {
  const n = run.changes.length;
  return `${runBy(run)} · ${runSpan(run, timeZone)} · ${n} ${n === 1 ? 'change' : 'changes'}`;
}

/** What undo can't take back, for the confirmation: BuildTrack records that something was sent, it doesn't email it. */
export const notUndone = (change: Pick<ChangeToUndo, 'description'>) =>
  /\bsent\b/i.test(change.description) ? 'Nothing is unsent: BuildTrack never emailed it, so only the record goes back.' : '';

/** One record of a change in words ("invoice 8-2", "person Ana Mendes", "payment of $1,200.00"), or '' when it has no name of its own (a job link). */
function named(change: ChangeToUndo, k: Key): string {
  if (k.collection === META) return `the ${noun(k.id)}`;
  const r = change.records.find((x) => x.collection === k.collection && x.recordId === k.id);
  const rec = ((r?.before ?? r?.after) ?? { id: k.id }) as Rec;
  const label = labelOf(rec);
  if (label !== k.id) return `${noun(k.collection)} ${label}`;
  return typeof rec.amount === 'number' ? `${noun(k.collection)} of $${rec.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
}

/** Records in words, one line each; records with no name of their own counted by kind ("2 job links"). Activity entries aside. */
function inWords(change: ChangeToUndo, items: { key: Key; line: (what: string) => string }[]): string[] {
  const out: string[] = [];
  const unnamed = new Map<string, { line: (what: string) => string; n: number; collection: string }>();
  for (const { key, line } of items) {
    if (key.collection === 'activity') continue;
    const what = named(change, key);
    if (what) { out.push(line(what)); continue; }
    const group = `${line('')}\u0000${key.collection}`;
    const seen = unnamed.get(group);
    if (seen) seen.n++;
    else unnamed.set(group, { line, n: 1, collection: key.collection });
  }
  for (const { line, n, collection } of unnamed.values()) out.push(line(n === 1 ? `1 ${noun(collection)}` : `${n} ${words(collection)}`));
  return out;
}

/** What a plan puts back and leaves alone, in words, for the confirmation. */
export function undoSummary(change: ChangeToUndo, plan: Pick<UndoPlan, 'restored' | 'conflicts'>) {
  const op = (k: Key) => change.records.find((x) => x.collection === k.collection && x.recordId === k.id)?.op;
  const restores = inWords(change, plan.restored.map((key) => ({
    key,
    line: op(key) === 'insert' ? (w: string) => `Removes ${w}` : op(key) === 'delete' ? (w: string) => `Brings back ${w}` : (w: string) => `Puts ${w} back as it was`,
  })));
  const leaves = inWords(change, plan.conflicts.map((c) => ({ key: c.key, line: (w: string) => `${w}: ${c.why}` })));
  return { restores, leaves };
}

/** Above this many lines, a run's summary counts records by kind. */
const MANY_LINES = 12;

/**
 * What undoing a run puts back and leaves alone, in words. `net` is the run as one change
 * (changeToUndo on all its rows: each record from before the run to after it), which names each
 * record and says whether the run created, deleted or edited it. A long run is counted by kind:
 * "Removes 14 tasks", "3 jobs: changed since".
 */
export function runSummary(net: ChangeToUndo, plan: Pick<UndoPlan, 'restored' | 'conflicts'>) {
  const listed = undoSummary(net, plan);
  const op = (k: Key) => net.records.find((x) => x.collection === k.collection && x.recordId === k.id)?.op;
  const kind = (k: Key, n: number) => (k.collection === META ? (n === 1 ? '1 setting' : `${n} settings`) : n === 1 ? `1 ${noun(k.collection)}` : `${n} ${words(k.collection)}`);
  const count = <T,>(items: T[], keyFor: (x: T) => Key, group: (x: T) => string, line: (x: T, what: string, n: number) => string) => {
    const groups = new Map<string, { first: T; n: number }>();
    for (const x of items) {
      if (keyFor(x).collection === 'activity') continue;
      const g = `${group(x)}\u0000${keyFor(x).collection}`;
      const seen = groups.get(g);
      if (seen) seen.n++;
      else groups.set(g, { first: x, n: 1 });
    }
    return [...groups.values()].map(({ first, n }) => line(first, kind(keyFor(first), n), n));
  };
  const restores = listed.restores.length <= MANY_LINES ? listed.restores : count(plan.restored, (k) => k, (k) => op(k) ?? '', (k, what, n) =>
    op(k) === 'insert' ? `Removes ${what}` : op(k) === 'delete' ? `Brings back ${what}` : `Puts ${what} back as ${n === 1 ? 'it was' : 'they were'}`);
  const leaves = listed.leaves.length <= MANY_LINES ? listed.leaves : count(plan.conflicts, (c) => c.key, (c) => c.why, (c, what) => `${what}: ${c.why}`);
  return { restores, leaves };
}
