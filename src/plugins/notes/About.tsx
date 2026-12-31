// The About of a job, person or company: a short summary of where things stand, in Markdown, with
// who updated it last and when, an editor and its History. Shown at the top of a job's Log, as the
// first card on the job's Overview and before the Log on a person's or company's page.
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { fmtDate, meOf, timeLabel } from '../../model';
import { Markdown } from '../../components/Markdown';
import { HistoryButton } from '../../components/HistoryPanel';
import { Section } from '../../components/Detail';
import { ABOUT_MAX, aboutId, aboutWriter, partyRef, sameRef, putAbout, whyNotAbout } from '../../core/notes/notes';
import type { About, RecordRef } from '../../core/notes/types';
import type { Job } from '../../data';
import { useNotable } from '../../notable';

/** A soft guide within ABOUT_MAX: an About longer than this stops being a glance. */
const GUIDE_LINES = 8;

const byline = (a: About) => `Updated by ${a.updatedBy}, ${fmtDate(a.updated)} at ${timeLabel(a.updated)}`;

/** The About itself, its editor and its History, without a card around it. */
function AboutBody({ about }: { about: RecordRef }) {
  const { db, update } = useStore();
  const notable = useNotable();
  const current = db.abouts.find((a) => a.id === aboutId(about));
  // what's being written, and the version it started from; null while not editing
  const [draft, setDraft] = useState<{ text: string; version: number } | null>(null);
  const [refused, setRefused] = useState('');

  if (!notable.some((n) => n.collection === about.collection && n.about)) return null;
  const edit = () => (setDraft({ text: current?.body ?? '', version: current?.version ?? 0 }), setRefused(''));
  const close = () => (setDraft(null), setRefused(''));
  const body = draft?.text.trim() ?? '';
  // what's wrong with the text itself (too long…), checked as it's typed; a newer version is caught on Save
  const wrong = draft ? whyNotAbout(db, notable, about, current?.version ?? 0, body) : '';
  const save = () => {
    if (!draft || !body || wrong) return;
    const why = whyNotAbout(db, notable, about, draft.version, body);
    if (why) {
      // keep their text; the newer About is shown beside it, and saving again goes over the one they've now seen
      setRefused(why);
      setDraft({ ...draft, version: current?.version ?? 0 });
      return;
    }
    const by = aboutWriter(meOf(db)?.name ?? 'Someone');
    update((d) => putAbout(d, notable, { about, body, from: current?.from ?? [], updatedBy: by, byAgent: false }, draft.version));
    close();
  };

  if (draft) {
    const lines = draft.text ? draft.text.split('\n').length : 0;
    return (
      <form
        aria-label="Edit About"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {(refused || wrong) && <p className="text-sm text-destructive" role="alert">{wrong || refused}</p>}
        <div className={refused && current ? 'grid gap-3 md:grid-cols-2' : 'flex flex-col'}>
          <label className="field">
            <span className="field-label">{refused ? 'Your text' : 'About'}</span>
            <textarea
              rows={GUIDE_LINES}
              className="!h-auto py-2"
              value={draft.text}
              placeholder="Who it's for, where it stands, what's open. A few lines; Markdown works."
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </label>
          {refused && current && (
            <section aria-label="Newer About" className="rounded-md border bg-muted/40 p-3">
              <p className="field-label">Saved meanwhile</p>
              <Markdown text={current.body} className="mt-1 text-sm" />
              <p className="mt-2 text-xs text-muted-foreground">{byline(current)}</p>
            </section>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-xs text-muted-foreground" aria-live="polite">
            {body.length.toLocaleString('en-US')} of {ABOUT_MAX.toLocaleString('en-US')} characters · {lines} {lines === 1 ? 'line' : 'lines'}
            {lines > GUIDE_LINES ? ` (about ${GUIDE_LINES} reads best)` : ''}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={close}>Cancel</Button>
          <Button type="submit" size="sm" disabled={!body || !!wrong}>{refused ? 'Save mine instead' : 'Save'}</Button>
        </div>
      </form>
    );
  }

  if (!current) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto text-sm text-muted-foreground">No About yet: a few lines on where things stand.</p>
        <Button size="sm" variant="outline" onClick={edit}><Pencil /> Write an About</Button>
      </div>
    );
  }

  const evidence = current.from.map(id => db.notes.find(n => n.id === id && n.about.some(r => sameRef(r, about))));
  return (
    <div className="flex flex-col gap-2">
      <Markdown text={current.body} className="text-sm" />
      {evidence.length > 0 && <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Source notes ({evidence.length})</summary>
        <ul className="mt-2 space-y-2">
          {evidence.map((note, i) => <li key={current.from[i]} className="border-l-2 pl-3">
            {note ? <>
              <span className="text-xs text-muted-foreground">{fmtDate(note.date)} · {note.decision?.status ?? note.kind}
                {note.updated > current.updated && ' · Edited since this summary'}</span>
              <Markdown text={note.body} />
            </> : 'Source note unavailable on this record.'}
          </li>)}
        </ul>
      </details>}
      <div className="flex flex-wrap items-center gap-1">
        <p className="mr-auto text-xs text-muted-foreground">{byline(current)}</p>
        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={edit}><Pencil /> Edit</Button>
        {/* the page's History button, drawn as quietly as Edit */}
        <span className="[&_.btn]:h-8 [&_.btn]:border-transparent [&_.btn]:bg-transparent [&_.btn]:text-muted-foreground [&_.btn]:shadow-none [&_.btn:hover]:bg-muted">
          <HistoryButton collection="abouts" id={aboutId(about)} />
        </span>
      </div>
    </div>
  );
}

/** The About as a card: on a job's Overview and Log, and on a person's or company's page. */
export function AboutCard({ about }: { about: RecordRef }) {
  return (
    <section aria-label="About" className="card">
      <div className="card-head"><h2>About</h2></div>
      <div className="card-body">
        <AboutBody key={aboutId(about)} about={about} />
      </div>
    </section>
  );
}

export const JobAbout = ({ job }: { job: Job }) => <AboutCard about={{ collection: 'jobs', id: job.id }} />;

/** The About section on a notable record's page (`recordSections`, e.g. Projects). */
export function RecordAbout({ collection, id }: RecordRef) {
  const notable = useNotable();
  if (!notable.some((n) => n.collection === collection && n.about)) return null;
  return <AboutCard about={{ collection, id }} />;
}

/** The About section on a person's or company's page, before its Log. */
export function PartyAbout({ partyId }: { partyId: string }) {
  const { db } = useStore();
  const about = partyRef(db, partyId)[0];
  if (!about) return null;
  return (
    <section aria-label="About" className="md:col-span-2">
      <Section title="About">
        <div className="p-3">
          <AboutBody key={partyId} about={about} />
        </div>
      </Section>
    </section>
  );
}
