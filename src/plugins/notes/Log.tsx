// A record's Log: the entry box, then its notes and activity events in one list, newest first
// (timeline.ts), with a filter by kind and a switch for decisions only. Drawn as the Log tab on a
// job and as a section on a person's or company's page; a document's page gets a small one (DocLog).
import { useViewSearch } from '../../components/PageEvidence';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, FileText, Gavel, HardHat, Mail, MessageSquare, Pencil, Phone, StickyNote, Trash2, Users, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useStore } from '../../store';
import { fmtDate, sameDayLabel, timeLabel } from '../../model';
import { tint, tone, STATUS_TONE } from '../../colors';
import { Markdown } from '../../components/Markdown';
import { HistoryButton } from '../../components/HistoryPanel';
import { useRememberedChoice } from '../../components/DocLayout';
import { Section } from '../../components/Detail';
import { deleteNote, partyRef, sameRef } from '../../core/notes/notes';
import { NOTE_KINDS, type Note, type NoteKind, type RecordRef } from '../../core/notes/types';
import type { Activity, Job } from '../../data';
import { docLogOf, isDecision, logOf, type LogShow } from './timeline';
import { kindLabel, NoteForm } from './NoteForm';
import { linkOf, useNotable } from '../../notable';
import { AboutCard } from './About';

const KIND_ICON: Record<NoteKind, LucideIcon> = { note: StickyNote, call: Phone, email: Mail, sms: MessageSquare, meeting: Users, 'site visit': HardHat, decision: Gavel };
const DECISION_TONE = { proposed: STATUS_TONE.pending, decided: STATUS_TONE.done, reversed: STATUS_TONE.void };
const SHOW: LogShow[] = ['all', ...NOTE_KINDS, 'activity'];
/** Entries drawn at first, and added by each "Show older": on a record's Log, and on a document's page. */
const PAGE = 50;
const DOC_PAGE = 5;
const showLabel = (s: LogShow) => (s === 'all' ? 'Everything' : s === 'activity' ? 'Activity' : s === 'sms' ? 'SMS' : `${kindLabel(s)}s`);

/** The Log of one record (a job, person or company): entry box, filters and timeline. */
export function Log({ about }: { about: RecordRef }) {
  const { db } = useStore();
  const [show, setShow] = useRememberedChoice<LogShow>('bt.log.show', SHOW, 'all');
  const [decisionsOnly, setDecisionsOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [query, setQuery] = useState('');
  function search(value: string) {
    setQuery(value);
    setLimit(PAGE);
  }
  useViewSearch(query, search);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const entries = logOf(db, about, show, decisionsOnly).filter(entry => {
    if (!terms.length) return true;
    const text = entry.type === 'activity'
      ? [entry.activity.doc, entry.activity.text]
      : [entry.note.body, entry.note.source?.label, entry.note.source?.ref, entry.note.decision?.status];
    const words = text.join(' ').toLowerCase();
    return terms.every(term => words.includes(term));
  });
  const filtered = show !== 'all' || decisionsOnly || terms.length > 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border bg-card p-4">
        <NoteForm about={about} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input type="search" className="b-input min-w-0 flex-1" aria-label="Search this log"
          placeholder="Search notes and activity" value={query} onChange={event => search(event.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Show</span>
          <select className="b-input" value={show} onChange={(e) => setShow(e.target.value as LogShow)}>
            {SHOW.map((s) => <option key={s} value={s}>{showLabel(s)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={decisionsOnly} onCheckedChange={setDecisionsOnly} />
          Decisions only
        </label>
      </div>
      {entries.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">{filtered ? 'Nothing here with these filters.' : 'Nothing logged yet.'}</p>}
      <ol aria-label="Log" className="flex flex-col gap-2">
        {entries.slice(0, limit).map((e) =>
          e.type === 'note' ? <NoteItem key={e.note.id} note={e.note} about={about} /> : <ActivityItem key={e.activity.id} activity={e.activity} />,
        )}
      </ol>
      {entries.length > limit && (
        <Button variant="outline" size="sm" className="self-center" onClick={() => setLimit((l) => l + PAGE)}>
          Show older ({entries.length - limit} more)
        </Button>
      )}
    </div>
  );
}

function NoteItem({ note, about }: { note: Note; about: RecordRef }) {
  const { db, update } = useStore();
  const notable = useNotable();
  const [editing, setEditing] = useState(false);
  const Icon = KIND_ICON[note.kind] ?? StickyNote;
  const author = db.team.find((t) => t.id === note.author)?.name ?? 'Former member';
  const name = `${kindLabel(note.kind)}, ${fmtDate(note.date)}, ${author}`;
  const others = note.about.filter((r) => !sameRef(r, about)).flatMap((r) => linkOf(db, notable, r) ?? []);
  const remove = () => confirm('Delete this note?') && update((d) => deleteNote(d, note.id));
  return (
    <li>
      <article aria-label={name} className={cn('rounded-lg border bg-card p-3', note.byAgent && 'border-dashed bg-muted/40')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="font-medium">{kindLabel(note.kind)}</span>
          <span className="text-muted-foreground">{fmtDate(note.date)} · {author}</span>
          {note.byAgent && (
            <span className="tint inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium" style={tint('var(--c-purple)')} title={`Written by an agent for ${author}`}>
              <Bot className="size-3" aria-hidden /> Agent
            </span>
          )}
          {isDecision(note) && note.decision && (
            <span className="tint rounded-full px-2 py-0.5 text-xs font-medium" style={tint(DECISION_TONE[note.decision.status])}>
              {kindLabel(note.decision.status)}{note.decision.decidedBy ? ` by ${note.decision.decidedBy}` : ''}
            </span>
          )}
          {!editing && (
            <span className="ml-auto flex items-center gap-1">
              <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setEditing(true)}><Pencil /> {note.byAgent ? 'Fix' : 'Edit'}</Button>
              <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={remove}><Trash2 /> Delete</Button>
              {/* the page's History button, drawn as quietly as Edit and Delete */}
              <span className="[&_.btn]:h-8 [&_.btn]:border-transparent [&_.btn]:bg-transparent [&_.btn]:text-muted-foreground [&_.btn]:shadow-none [&_.btn:hover]:bg-muted">
                <HistoryButton collection="notes" id={note.id} />
              </span>
            </span>
          )}
        </div>
        {editing ? (
          <div className="mt-3">
            <NoteForm about={about} note={note} onDone={() => setEditing(false)} />
          </div>
        ) : (
          <>
            <Markdown text={note.body} className="mt-2 text-sm" />
            {note.source && <Source source={note.source} />}
            {others.length > 0 && (
              <p className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>Also on</span>
                {others.map((l) => (l.href ? <Link key={`${l.ref.collection}:${l.ref.id}`} to={l.href} className="text-foreground underline-offset-2 hover:text-primary hover:underline">{l.label}</Link> : <span key={l.ref.id}>{l.label}</span>))}
              </p>
            )}
          </>
        )}
      </article>
    </li>
  );
}

/** Where a note came from: a link opens it; an email or file is named. */
function Source({ source }: { source: NonNullable<Note['source']> }) {
  const label = source.label || source.ref;
  const web = /^https?:\/\//i.test(source.ref);
  return (
    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
      {source.kind === 'email' ? <Mail className="size-3" aria-hidden /> : source.kind === 'sms' ? <MessageSquare className="size-3" aria-hidden /> : <FileText className="size-3" aria-hidden />}
      <span>Source:</span>
      {web ? <a href={source.ref} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">{label}</a> : <span className="text-foreground">{label}</span>}
    </p>
  );
}

function ActivityItem({ activity: a }: { activity: Activity }) {
  return (
    <li className="flex items-start gap-2.5 px-3 py-1.5 text-sm">
      <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: tone(a.color) }} aria-hidden />
      <span className="grow"><span className="font-medium">{a.doc}</span>{a.doc ? ': ' : ''}{a.text}</span>
      <span className="whitespace-nowrap text-xs text-muted-foreground">{sameDayLabel(a.date)} · {timeLabel(a.date)}</span>
    </li>
  );
}

/** A job's Log tab: its About, then its Log. */
export const JobLog = ({ job }: { job: Job }) => (
  <div className="flex flex-col gap-4">
    <AboutCard about={{ collection: 'jobs', id: job.id }} />
    <Log key={job.id} about={{ collection: 'jobs', id: job.id }} />
  </div>
);

/** The Log section on a person's or company's page. */
export function PartyLog({ partyId }: { partyId: string }) {
  const { db } = useStore();
  const about = partyRef(db, partyId)[0];
  if (!about) return null;
  return (
    <Section title="Log" className="md:col-span-2">
      <div className="p-2">
        <Log key={partyId} about={about} />
      </div>
    </Section>
  );
}

/** The small log on a document's page (`recordSections`): an entry box and its notes, newest first. */
export function DocLog({ collection, id }: RecordRef) {
  const { db } = useStore();
  const notable = useNotable();
  const [limit, setLimit] = useState(DOC_PAGE);
  if (!notable.some((n) => n.collection === collection)) return null;
  const about = { collection, id };
  const notes = docLogOf(db, about);
  return (
    <section className="card mt-4">
      <div className="card-head"><h2>Log</h2></div>
      <div className="card-body flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">Internal team notes stay off the customer document. Record the request, who made it and why the scope changed.</p>
        <NoteForm key={id} about={about} compact />
        {notes.length > 0 && (
          <ol aria-label="Log" className="flex flex-col gap-2">
            {notes.slice(0, limit).map((n) => <NoteItem key={n.id} note={n} about={about} />)}
          </ol>
        )}
        {notes.length > limit && (
          <Button variant="outline" size="sm" className="self-center" onClick={() => setLimit((l) => l + PAGE)}>
            Show older ({notes.length - limit} more)
          </Button>
        )}
      </div>
    </section>
  );
}
