// The company's folder check, on the Files page: every job's folder checked against the template,
// with what doesn't fit, job by job. It reads the Jobs folder once (for jobs without a folder) and
// the job folders CHECK_MAX at a time through the Files service's `check`, showing progress; it
// waits out the person's allowance rather than failing, can be stopped, and continues from where it
// stopped. It changes nothing: each job's row opens its Files tab, where the fixes are. A job that
// needs no folder can be left out from here. The rules are in ./check.ts.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { EyeOff, ListChecks, Pause, Play, RefreshCw, X } from 'lucide-react';
import { useStoreOf } from '../../store';
import { plural } from '../../model';
import { jobHref } from '../../urls';
import type { Folder, FolderLook, Roots } from '../../files-server/api';
import { askFiles, FilesFailure } from './client';
import { folderCheck, ignoredKeys, ignoreFinding, readFolders, summary, UNIGNORABLE, withShare, type AskCheck, type Finding, type Listing } from './check';
import { folderName, folderOwner, jobFolderOf, jobTemplate, suggestFolders } from './folders';
import { sameName } from '../../files-server/names';
import { filesOn } from './files';
import { useFileEntries } from './useFileEntries';
import type { FilesDb } from './types';

const ask: AskCheck = async (folders) => {
  try {
    return await askFiles({ op: 'check', folders });
  } catch (e) {
    if (e instanceof FilesFailure && e.retryAfter && (e.status === 429 || e.code === 'dropbox_busy')) return { wait: e.retryAfter };
    throw e;
  }
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The button on the Files page that opens the report. */
export function FolderReportButton({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className="btn btn-sm" onClick={onOpen}><ListChecks size={14} /> Check job folders</button>;
}

interface Run { looks: Map<string, FolderLook>; inJobs?: Folder[]; running: boolean; failure?: string }

export function FolderReport({ roots, onClose }: { roots: Roots; onClose: () => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  const { entries } = useFileEntries();
  const t = jobTemplate(db);
  const [run, setRun] = useState<Run>({ looks: new Map(), running: false });
  // each run has its number; Stop, Close and leaving the page move it on, and a run that isn't current writes nothing
  const current = useRef(0);
  useEffect(() => () => void current.current++, []);

  const folders = useMemo(() => [...new Set(db.jobs.flatMap((j) => jobFolderOf(db, j)?.folderId ?? []))], [db]);
  const needsJobs = db.jobs.some((j) => !jobFolderOf(db, j));

  const start = async (fresh: boolean) => {
    const mine = ++current.current;
    const live = () => current.current === mine;
    const looks = fresh ? new Map<string, FolderLook>() : new Map(run.looks);
    let inJobs = fresh ? undefined : run.inJobs;
    setRun({ looks, inJobs, running: true });
    try {
      if (needsJobs && !inJobs && roots.jobs) {
        const listed = await askFiles({ op: 'list', folder: roots.jobs.id });
        inJobs = listed.entries.flatMap((e) => (e.kind === 'folder' ? [{ id: e.id, name: e.name, path: e.path }] : []));
        if (live()) setRun((r) => ({ ...r, inJobs }));
      }
      await readFolders(folders.filter((id) => !looks.has(id)), ask, (got) => {
        if (!live()) return;
        for (const l of got) looks.set(l.id, l);
        setRun((r) => ({ ...r, looks: new Map(looks) }));
      }, live, sleep);
      if (live()) setRun((r) => ({ ...r, running: false }));
    } catch (e) {
      if (live()) setRun((r) => ({ ...r, running: false, failure: e instanceof Error ? e.message : String(e) }));
    }
  };
  const stop = () => {
    current.current++;
    setRun((r) => ({ ...r, running: false }));
  };
  // starts when opened
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void start(true), []);

  const suggestions = useMemo(() => (t && run.inJobs ? suggestFolders(db, t, run.inJobs) : []), [db, t, run.inJobs]);
  /** The folder in Jobs the template names for a job, when it is another job's (the tab shows it as an alert). */
  const takenFor = (job: (typeof db.jobs)[number]) => {
    const name = t ? folderName(t, job) : '';
    const named = name ? run.inJobs?.find((f) => sameName(f.name, name)) : undefined;
    const owner = named && folderOwner(db, named.id);
    return named && owner && owner.id !== job.id ? { folder: named, job: owner.name } : undefined;
  };
  const rows = db.jobs.flatMap((job) => {
    const folder = jobFolderOf(db, job);
    const look = folder && run.looks.get(folder.folderId);
    if (folder ? !look : !run.inJobs && needsJobs && roots.jobs) return []; // not read yet
    const listing: Listing = !folder ? { state: 'none', suggestion: suggestions.find((s) => s.job.id === job.id)?.folder, taken: takenFor(job) }
      : look?.state === 'listed' ? withShare(db, job, { state: 'listed', folder: look.folder, root: look.root, entries: look.entries, more: look.more }) : { state: 'gone' };
    const refs = filesOn(entries, { collection: 'jobs', id: job.id }).flatMap((f) => (f.entry.dropbox ? [f.entry.dropbox] : []));
    const all = folderCheck(folder, t, listing, refs);
    const ignored = ignoredKeys(db, job);
    const isIgnored = (f: Finding) => !UNIGNORABLE.has(f.kind) && ignored.has(f.key);
    return [{ job, open: all.filter((f) => !isIgnored(f)), ignored: all.filter(isIgnored).length }];
  });
  const checked = rows.length;
  const total = db.jobs.length;
  const pct = total ? Math.round((checked / total) * 100) : 100;
  const off = rows.filter((r) => r.open.length).sort((a, b) => b.open.length - a.open.length);
  const done = !run.running && checked === total;
  const noFolder = (fs: Finding[]) => fs.find((f) => f.kind === 'no-folder');

  return (
    <section aria-label="Job folder check" className="card mt-4 space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="grow text-base font-semibold">Job folder check</h2>
        {run.running
          ? <button type="button" className="btn btn-sm" onClick={stop}><Pause size={14} /> Stop</button>
          : done ? <button type="button" className="btn btn-sm" onClick={() => void start(true)}><RefreshCw size={14} /> Check again</button>
          : <button type="button" className="btn btn-sm" onClick={() => void start(false)}><Play size={14} /> Continue</button>}
        <button type="button" className="btn btn-sm" aria-label="Close the folder check" onClick={() => (stop(), onClose())}><X size={14} /></button>
      </div>
      {!t && <p className="text-muted-foreground">There's no job folder template. An owner or admin sets one in Settings → Files.</p>}
      <div className="space-y-1">
        <p role="status" className="text-muted-foreground">
          {done ? `Checked ${plural(total, 'job')}.` : `${run.running ? 'Checking' : 'Stopped at'} ${checked} of ${plural(total, 'job')}…`}
          {checked > 0 && ` ${off.length ? `${plural(off.length, 'job')} ${off.length === 1 ? 'has' : 'have'} something that doesn't fit the template.` : 'Everything checked so far fits the template.'}`}
        </p>
        <div role="progressbar" aria-label="Jobs checked" aria-valuemin={0} aria-valuemax={total} aria-valuenow={checked} className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-[var(--primary)]" style={{ width: `${pct}%` }} />
        </div>
      </div>
      {run.failure && <p role="alert" className="text-destructive">{run.failure} Continue picks up where it stopped.</p>}
      {off.length > 0 && (
        <ul aria-label="Jobs whose folder doesn't fit" className="flex flex-col divide-y rounded-md border">
          {off.map(({ job, open, ignored }) => (
            <li key={job.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 grow basis-56">
                <Link to={jobHref(job.id, 'files')} className="font-medium text-primary hover:underline">{job.name}</Link>
                <div className="text-xs text-muted-foreground">{summary(open)}{ignored ? ` · ${ignored} ignored` : ''}</div>
              </div>
              {noFolder(open) && <button type="button" className="btn btn-sm" onClick={() => update((d) => ignoreFinding(d, job, noFolder(open)!))}><EyeOff size={14} /> Needs no folder</button>}
            </li>
          ))}
        </ul>
      )}
      {checked > 0 && <p className="text-xs text-muted-foreground">Nothing is changed in Dropbox or BuildTrack by checking. Open a job to fix what doesn't fit, or ignore it there.</p>}
    </section>
  );
}
