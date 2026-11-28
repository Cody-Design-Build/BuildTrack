// The History button on a record's page, and the side panel it opens: each change to the record,
// newest first, with what it did, who, how and when; a change opens to its fields before and after.
import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, History } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useHistorySource, useStore } from '../../store';
import { sameDayLabel, timeLabel } from '../../model';
import { groupChanges, type Change, type FieldChange } from '../../core/history/changes';
import { words } from '../../core/history/describe';
import type { ResolvedEntry } from '../../core/history/source';

const PAGE = 50;

type Rec = { collection: string; id: string };

export function HistoryButton(record: Rec) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}><History size={14} /> History</button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-lg">
          <div className="space-y-1 border-b p-5 pr-12">
            <SheetTitle className="text-base">History</SheetTitle>
            <SheetDescription>Every change to this record, newest first.</SheetDescription>
          </div>
          {open && <Changes {...record} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

type Load = { kind: 'loading' } | { kind: 'ready'; more: boolean } | { kind: 'failed'; message: string };

function Changes({ collection, id }: Rec) {
  const source = useHistorySource();
  const { db } = useStore();
  const [entries, setEntries] = useState<ResolvedEntry[]>([]);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  /** One page of entries older than `before`, and what the panel shows after it. */
  const fetchPage = async (before?: number): Promise<[ResolvedEntry[], Load]> => {
    setLoad({ kind: 'loading' });
    try {
      const rows = await source.list({ record: { collection, id }, before, limit: PAGE });
      return [rows, { kind: 'ready', more: rows.length === PAGE }];
    } catch (e) {
      return [[], { kind: 'failed', message: e instanceof Error ? e.message : String(e) }];
    }
  };
  useEffect(() => {
    let current = true;
    void fetchPage().then(([rows, next]) => {
      if (current) (setEntries(rows), setLoad(next));
    });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, collection, id]);
  const more = () => void fetchPage(entries[entries.length - 1].seq).then(([rows, next]) => (setEntries((e) => [...e, ...rows]), setLoad(next)));
  const changes = useMemo(() => groupChanges(entries, db), [entries, db]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      {load.kind === 'ready' && !changes.length && <p className="text-sm text-muted-foreground">No changes yet.</p>}
      <ol aria-label="Changes" className="flex flex-col gap-2">
        {changes.map((c) => <ChangeItem key={c.id} change={c} />)}
      </ol>
      {load.kind === 'loading' && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
      {load.kind === 'failed' && <p role="alert" className="mt-3 text-sm text-destructive">Couldn't load history: {load.message}</p>}
      {load.kind === 'ready' && load.more && <button type="button" className="btn btn-sm mt-3" onClick={more}>Load more</button>}
    </div>
  );
}

function ChangeItem({ change: c }: { change: Change }) {
  const [open, setOpen] = useState(false);
  const who = c.via.kind === 'agent' ? `${c.via.name} for ${c.who.name}` : `${c.who.name} · in the app`;
  return (
    <li className="rounded-md border">
      <button type="button" className="flex w-full items-start gap-2 p-3 text-left hover:bg-muted/50" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={14} className={cn('mt-0.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <span className="grow">
          <span className="block text-sm font-medium">{c.description}</span>
          <span className="block text-xs text-muted-foreground">{who} · {sameDayLabel(c.at)} · {timeLabel(c.at)}</span>
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t p-3">
          {c.records.map((r) => (
            <Fields key={`${r.collection}:${r.recordId}`} fields={r.fields} what={r.op === 'insert' ? 'Created' : r.op === 'delete' ? 'Deleted' : undefined} />
          ))}
        </div>
      )}
    </li>
  );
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
