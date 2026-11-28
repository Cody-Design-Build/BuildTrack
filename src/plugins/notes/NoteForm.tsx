// The entry box at the top of a Log, and the same form when a note is edited: kind, the date it
// happened, the text, and the other records it's about (the job's people first, then any record
// that takes notes, by search).
import { useId, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useStore } from '../../store';
import { meOf, todayYmd } from '../../model';
import { editNote, partyRef, putNote, sameRef, whyNotDecide, whyNotNote, type NoteChanges } from '../../core/notes/notes';
import { NOTE_KINDS, type Notable, type Note, type NoteKind, type RecordRef } from '../../core/notes/types';
import { words } from '../../core/history/describe';
import type { Db } from '../../data';
import { linkOf, useNotable } from './notable';
import { partsOf } from './timeline';

type Decision = NonNullable<Note['decision']>['status'];
const DECISIONS: Decision[] = ['proposed', 'decided', 'reversed'];
export const kindLabel = (k: string) => k.charAt(0).toUpperCase() + k.slice(1);

/** Records to offer first: a job's people and companies, customers first; a person's or company's jobs and companies or people; a document's parts (a bid package's bids). */
function suggested(db: Db, notable: Notable[], about: RecordRef): RecordRef[] {
  if (about.collection === 'jobs') {
    return db.jobLinks
      .filter((l) => l.jobId === about.id)
      .sort((a, b) => Number(b.role === 'Customer') - Number(a.role === 'Customer'))
      .flatMap((l) => partyRef(db, l.partyId));
  }
  if (about.collection !== 'people' && about.collection !== 'accounts') return partsOf(db, notable, about);
  const jobs = db.jobLinks.filter((l) => l.partyId === about.id).map((l): RecordRef => ({ collection: 'jobs', id: l.jobId }));
  const members = db.memberships.flatMap((m): RecordRef[] =>
    m.personId === about.id ? [{ collection: 'accounts', id: m.accountId }] : m.accountId === about.id ? [{ collection: 'people', id: m.personId }] : [],
  );
  return [...jobs, ...members];
}

/**
 * Adds a note about `about` (the record whose Log this is), or edits `note`. `onDone` runs after a
 * save or cancel; without it the form stays open, empty, for the next entry. `compact` (a
 * document's page) offers only the document's parts to link: its job and party are linked anyway.
 */
export function NoteForm({ about, note, onDone, compact }: { about: RecordRef; note?: Note; onDone?: () => void; compact?: boolean }) {
  const { db, update } = useStore();
  const notable = useNotable();
  const id = useId();
  const [kind, setKind] = useState<NoteKind>(note?.kind ?? 'note');
  const [date, setDate] = useState((note?.date ?? todayYmd()).slice(0, 10));
  const [body, setBody] = useState(note?.body ?? '');
  const [status, setStatus] = useState<Decision>(note?.decision?.status ?? 'decided');
  // every link but this record's, including ones the Log doesn't show (gone, or their plugin is off), so an edit keeps them
  const [links, setLinks] = useState<RecordRef[]>(() => (note?.about ?? []).filter((r) => !sameRef(r, about)));
  const [query, setQuery] = useState('');

  const shown = links.flatMap((r) => linkOf(db, notable, r) ?? []);
  const linked = (r: RecordRef) => sameRef(r, about) || links.some((l) => sameRef(l, r));
  const suggestions = useMemo(() => suggested(db, notable, about), [db, notable, about.collection, about.id]);
  const offers = suggestions.filter((r, i, all) => !linked(r) && all.findIndex((x) => sameRef(x, r)) === i).flatMap((r) => linkOf(db, notable, r) ?? []);
  const q = compact ? '' : query.trim().toLowerCase();
  const found = !q
    ? []
    : notable
        .flatMap((n) => ((db as unknown as Record<string, { id: string }[]>)[n.collection] ?? []).flatMap((r) => linkOf(db, notable, { collection: n.collection, id: r.id }) ?? []))
        .filter((l) => !linked(l.ref) && l.label.toLowerCase().includes(q))
        .slice(0, 8);

  const changes = {
    kind,
    date: note && date === note.date.slice(0, 10) ? note.date : date,
    body: body.trim(),
    about: [about, ...links],
    decision: kind === 'decision' ? { ...note?.decision, status } : undefined,
  } satisfies NoteChanges;
  const author = note?.author ?? meOf(db)?.id ?? '';
  const draft = { ...note, ...changes, author };
  const why = whyNotNote(db, notable, draft, note) || whyNotDecide(draft, false, note);

  const reset = () => (setBody(''), setLinks([]), setQuery(''), setKind('note'), setDate(todayYmd()));
  const save = () => {
    if (why) return;
    update((d) => (note ? editNote(d, notable, note.id, changes) : putNote(d, notable, { ...changes, author })));
    if (onDone) onDone();
    else reset();
  };
  const link = (r: RecordRef) => (setLinks((ls) => [...ls, r]), setQuery(''));

  return (
    <form
      aria-label={note ? 'Edit note' : 'New note'}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="field-row">
        <label className="field">
          <span className="field-label">Kind</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as NoteKind)}>
            {NOTE_KINDS.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {kind === 'decision' && (
          <label className="field">
            <span className="field-label">Decision</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as Decision)}>
              {DECISIONS.map((s) => <option key={s} value={s}>{kindLabel(s)}</option>)}
            </select>
          </label>
        )}
      </div>
      <label className="field">
        <span className="field-label">What happened?</span>
        <textarea
          rows={note ? 4 : 2}
          value={body}
          placeholder="Who said what, what was agreed, what's next. Markdown works."
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), save());
          }}
        />
      </label>

      {(!compact || shown.length + offers.length > 0) && <div className="flex flex-col gap-2" role="group" aria-label="Also about">
        <span className="field-label">Also about</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {shown.map((l) => (
            <span key={`${l.ref.collection}:${l.ref.id}`} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-2.5 pr-1 text-xs">
              {l.label}
              <button type="button" className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Unlink ${l.label}`} onClick={() => setLinks((ls) => ls.filter((x) => !sameRef(x, l.ref)))}>
                <X className="size-3" />
              </button>
            </span>
          ))}
          {offers.map((l) => (
            <button key={`${l.ref.collection}:${l.ref.id}`} type="button" className="inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-0.5 text-xs text-muted-foreground hover:border-solid hover:text-foreground" aria-label={`Link ${l.label}`} onClick={() => link(l.ref)}>
              <Plus className="size-3" /> {l.label}
            </button>
          ))}
        </div>
        {!compact && <Input
          value={query}
          aria-label="Find a record to link"
          aria-controls={`${id}-found`}
          placeholder="Link another job, person, company or document…"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.preventDefault(), found[0] && link(found[0].ref));
            if (e.key === 'Escape' && query) (e.stopPropagation(), setQuery(''));
          }}
        />}
        {q && (
          <ul id={`${id}-found`} aria-label="Records to link" className="flex flex-col rounded-md border p-1">
            {found.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">Nothing matches.</li>}
            {found.map((l) => (
              <li key={`${l.ref.collection}:${l.ref.id}`}>
                <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted" aria-label={`Link ${l.label}`} onClick={() => link(l.ref)}>
                  <span className="grow truncate">{l.label}</span>
                  <span className="text-xs text-muted-foreground">{words(l.ref.collection)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>}

      <div className="flex items-center justify-end gap-2">
        {why && body.trim() && <p className="mr-auto text-xs text-destructive" role="status">{why}</p>}
        {onDone && <Button type="button" variant="outline" size="sm" onClick={onDone}>Cancel</Button>}
        <span title={why || undefined}>
          <Button type="submit" size="sm" disabled={!!why} aria-describedby={why ? `${id}-why` : undefined}>{note ? 'Save' : 'Add to log'}</Button>
        </span>
        <span id={`${id}-why`} className="sr-only">{why}</span>
      </div>
    </form>
  );
}
