// What both history screens draw (a record's History panel and the Changes page): the changes a
// filter finds, newest first, a page at a time, with what each did, who, how and when. A change
// opens to its fields before and after; on the Changes page also to which records, linked to their pages.
// Each change has an Undo button for the person who made it and for owners and admins (UndoDialog.tsx).
// On the Changes page, an agent's or the command line's changes are grouped under their run's
// heading, which can undo the whole run and links to the run alone.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useHistorySource, useStore } from '../store';
import { usePlugins } from '../plugins/registry';
import { sameDayLabel, timeLabel } from '../model';
import { contactHref, jobHref } from '../urls';
import { groupChanges, groupRuns, madeBy, nextPage, RUN_GAP_MINUTES, runBy, runSpan, type Change, type FieldChange, type RecordDiff, type Run } from '../core/history/changes';
import { words } from '../core/history/describe';
import type { HistoryFilter, ResolvedEntry } from '../core/history/source';
import { changesToUndo, readRun, type ChangeToUndo, type UndoActor } from '../core/history/undo';
import { UndoButton, UndoRunButton, useUndoActor } from './UndoDialog';

type Load = { kind: 'loading' } | { kind: 'ready'; more: boolean } | { kind: 'failed'; message: string };

/**
 * The changes `filter` finds. It loads once: give it a `key` that changes with the filter.
 * With `records`, an opened change names each of its records and links to the record's page.
 * With `runs`, agent and command-line changes are grouped under their run's heading; with `run`
 * (a run's id), the list is that whole run, read at once.
 */
export function ChangeList({ filter, empty, records = false, runs = false, run }: { filter: HistoryFilter; empty: string; records?: boolean; runs?: boolean; run?: string }) {
  const source = useHistorySource();
  const { db } = useStore();
  const [entries, setEntries] = useState<ResolvedEntry[]>([]);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  /** The entries after `loaded`, and what the list shows next. */
  const page = (loaded: ResolvedEntry[]): Promise<[ResolvedEntry[], Load]> => {
    setLoad({ kind: 'loading' });
    const next = run ? readRun(source, run, db).then((rows) => ({ entries: rows, more: false })) : nextPage(source, filter, loaded);
    return next.then(
      ({ entries: rows, more }) => [rows, { kind: 'ready', more }],
      (e) => [loaded, { kind: 'failed', message: e instanceof Error ? e.message : String(e) }],
    );
  };
  // read again after an undo, once the store has the undone data, so the undo is listed
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    void page([]).then(([rows, next]) => {
      if (current) (setEntries(rows), setLoad(next));
    });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, version]);
  const loadMore = () => void page(entries).then(([rows, next]) => (setEntries(rows), setLoad(next)));
  const changes = useMemo(() => groupChanges(entries, db), [entries, db]);
  const actor = useUndoActor();
  const toUndo = useMemo(() => new Map(changesToUndo(entries, db).map((c) => [c.id, c])), [entries, db]);
  // one record's history, a file's, or one kind of record's, holds only some of each change's rows
  const undo = { complete: run !== undefined || (!filter.record && !filter.idsStarting && !filter.collection), actor, onUndone: () => setVersion((v) => v + 1) };
  const blocks = useMemo((): Block[] => (runs || run ? runBlocks(changes) : changes.map((c) => ({ changes: [c] }))), [runs, run, changes]);
  // a run that reaches the oldest change loaded may go on in the next page
  const more = load.kind === 'ready' && load.more;
  const edge = more && changes.length ? Date.parse(changes[changes.length - 1].at) + RUN_GAP_MINUTES * 60_000 : -Infinity;
  const item = (c: Change) => <ChangeItem key={c.id} change={c} records={records} known={toUndo.get(c.id)} {...undo} />;
  return (
    <>
      {load.kind === 'ready' && !changes.length && <p className="text-sm text-muted-foreground">{empty}</p>}
      <ol aria-label="Changes" className="flex flex-col gap-2">
        {blocks.map((b) => (b.run ? (
          <RunGroup key={`run:${b.changes[0].id}`} run={b.run} first={b.first} alone={run !== undefined} undo={{ ...undo, complete: undo.complete && Date.parse(b.run.start) > edge }}
            known={b.run.changes.flatMap((c) => toUndo.get(c.id) ?? [])}>
            {b.changes.map(item)}
          </RunGroup>
        ) : b.changes.map(item)))}
      </ol>
      {load.kind === 'loading' && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
      {load.kind === 'failed' && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          Couldn't load history: {load.message} <button type="button" className="btn btn-sm ml-2" onClick={loadMore}>Try again</button>
        </p>
      )}
      {more && <button type="button" className="btn btn-sm mt-3" onClick={loadMore}>Load more</button>}
    </>
  );
}

type Block = { run?: Run; first?: boolean; changes: Change[] };

/**
 * Changes as the list draws them: one at a time, and each stretch of consecutive changes of one
 * run together under the run's heading. The list stays in time order, so a person's change in the
 * middle of a run splits it; only the run's first stretch (`first`) offers to undo it.
 */
function runBlocks(changes: Change[]): Block[] {
  const runOf = new Map<string, Run>();
  for (const r of groupRuns(changes)) for (const c of r.changes) runOf.set(c.id, r);
  const seen = new Set<Run>();
  const out: Block[] = [];
  for (const c of changes) {
    const run = runOf.get(c.id);
    const last = out[out.length - 1];
    if (run && last?.run === run) last.changes.push(c);
    else {
      out.push({ run, first: run && !seen.has(run), changes: [c] });
      if (run) seen.add(run);
    }
  }
  return out;
}

/** A run's heading over its changes: who, for whom, when, how many; a link to the run alone, and Undo this run. */
function RunGroup({ run, first, alone, undo, known, children }: {
  run: Run; first?: boolean; alone: boolean; undo: Omit<UndoProps, 'known'>; known: ChangeToUndo[]; children: React.ReactNode;
}) {
  const n = run.changes.length;
  return (
    <li className="rounded-md border bg-muted/30">
      <section aria-label={`Run: ${runBy(run)}`}>
        <div className="flex flex-wrap items-center gap-2 p-3">
          <Bot size={16} className="shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 grow">
            <h3 className="text-sm font-medium">{runBy(run)}{first ? '' : ', continued'}</h3>
            <p className="text-xs text-muted-foreground">{runSpan(run)} · {n} {n === 1 ? 'change' : 'changes'}</p>
          </div>
          {!alone && <Link to={`/changes?run=${encodeURIComponent(run.id)}`} className="btn btn-sm shrink-0">Show only this run</Link>}
          {first && <UndoRunButton run={run} known={known} complete={undo.complete} actor={undo.actor} onUndone={undo.onUndone} />}
        </div>
        <ol aria-label="Changes in this run" className="flex flex-col gap-2 px-3 pb-3">{children}</ol>
      </section>
    </li>
  );
}

type UndoProps = { known?: ChangeToUndo; complete: boolean; actor: UndoActor; onUndone: () => void };

function ChangeItem({ change: c, records, known, ...undo }: { change: Change; records: boolean } & UndoProps) {
  const [open, setOpen] = useState(false);
  const href = useRecordHref();
  return (
    <li className="rounded-md border bg-card">
      <div className="flex items-start">
        <button type="button" className="flex min-w-0 grow items-start gap-2 p-3 text-left hover:bg-muted/50" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <ChevronRight size={14} className={cn('mt-0.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <span className="grow">
            <span className="block text-sm font-medium">{c.description}</span>
            <span className="block text-xs text-muted-foreground">{madeBy(c)} · {sameDayLabel(c.at)} · {timeLabel(c.at)}</span>
          </span>
        </button>
        {known && <UndoButton known={known} {...undo} />}
      </div>
      {open && (
        <div className="space-y-4 border-t p-3">
          {c.records.map((r) => {
            const to = records ? href(r) : undefined;
            return (
              <section key={`${r.collection}:${r.recordId}`} aria-label={r.label} className="space-y-1">
                {records && <h3 className="text-sm font-medium">{to ? <Link to={to} className="text-primary hover:underline">{r.label}</Link> : r.label}</h3>}
                <Fields fields={r.fields} what={r.op === 'insert' ? 'Created' : r.op === 'delete' ? 'Deleted' : undefined} />
              </section>
            );
          })}
        </div>
      )}
    </li>
  );
}

/** The pages records have, by collection: the route that must be on for the link to work, and the record's address. */
const PAGES: Record<string, { route: string; to: (id: string) => string }> = {
  jobs: { route: '/jobs', to: (id) => jobHref(id) },
  people: { route: '/contacts', to: (id) => contactHref('person', id) },
  accounts: { route: '/contacts', to: (id) => contactHref('account', id) },
  budgets: { route: '/budgets/:id', to: (id) => `/budgets/${id}` },
  invoices: { route: '/invoices/:id', to: (id) => `/invoices/${id}` },
  bills: { route: '/bills/:id', to: (id) => `/bills/${id}` },
  bidPackages: { route: '/bids/:id', to: (id) => `/bids/${id}` },
};

/** A record's page, while it has one: its kind has a page, the plugin with that page is on, and the record still exists. */
function useRecordHref(): (r: RecordDiff) => string | undefined {
  const { db } = useStore();
  const plugins = usePlugins();
  return (r) => {
    const page = PAGES[r.collection];
    if (!page || !plugins.some((p) => p.routes?.some((x) => x.path === page.route))) return undefined;
    const list = (db as unknown as Record<string, { id: string }[] | undefined>)[r.collection];
    return list?.some((x) => x.id === r.recordId) ? page.to(encodeURIComponent(r.recordId)) : undefined;
  };
}

function Fields({ fields, what }: { fields: FieldChange[]; what?: string }) {
  return (
    <table className="w-full table-fixed text-xs">
      <caption className="pb-1 text-left text-muted-foreground">{what ? `${what} with these fields` : 'Fields before and after'}</caption>
      <thead className="text-muted-foreground">
        <tr><th scope="col" className="w-1/4 py-1 text-left font-medium">Field</th><th scope="col" className="py-1 text-left font-medium">Before</th><th scope="col" className="py-1 text-left font-medium">After</th></tr>
      </thead>
      <tbody>
        {fields.map((f) => (
          <tr key={f.field} className="border-t align-top">
            <th scope="row" className="py-1 pr-2 text-left font-medium">{label(f.field)}</th>
            <td className="break-words py-1 pr-2 text-muted-foreground">{show(f.before)}</td>
            <td className="break-words py-1">{show(f.after)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const label = (field: string) => {
  const w = words(field);
  return w.charAt(0).toUpperCase() + w.slice(1);
};

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** A field's value in a few words: empty is a dash, a moment is a date and time, lists and objects are shortened. */
function show(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && MOMENT.test(v)) return `${new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}, ${timeLabel(v)}`;
  const s = Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${show(x)}`).join(', ') : String(v);
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}
