// Link existing jobs to their folders already in Dropbox: every job without a folder, with the
// folder in Jobs that fits it best by the template's name, the job's name or its address, to accept
// or change. Nothing is linked until the person presses Link, and nothing is made in Dropbox: each
// chosen folder is read for the template subfolders already in it, which are stored with the link,
// and the missing ones are made from the job's Files tab. A folder another job has is never offered,
// and refused with that job's name. Owners and admins.
import { useEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import { Modal } from '../../components/Page';
import { useStoreOf } from '../../store';
import { plural } from '../../model';
import type { Folder } from '../../files-server/api';
import { askFiles } from './client';
import { subfoldersOf } from './JobFolder';
import { linkExistingJobs, linkReport, suggestFolders, whyNotLinkJobFolders, type MatchReason, type Suggestion } from './folders';
import type { FilesDb, FolderTemplate } from './types';

const WHY: Record<MatchReason, string> = { template: "the template's name for it", name: "the job's name", address: "the job's address" };

export function MatchFolders({ template }: { template: FolderTemplate }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  return (
    <>
      {note && <span role="status" className="mr-auto text-sm text-muted-foreground">{note}</span>}
      <button type="button" className="btn" onClick={() => (setNote(''), setOpen(true))}><Link2 size={14} /> Link existing jobs</button>
      {open && <MatchDialog template={template} onClose={(n) => (setOpen(false), setNote(n ?? ''))} />}
    </>
  );
}

function MatchDialog({ template, onClose }: { template: FolderTemplate; onClose: (note?: string) => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  // the data as it is now, for after the folders are read: someone may link a job or a folder meanwhile
  const latest = useRef(db);
  latest.current = db;
  const [found, setFound] = useState<{ jobs: Folder; folders: Folder[]; suggestions: Suggestion[] }>();
  const [problem, setProblem] = useState('');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [reading, setReading] = useState('');

  // the folders in Jobs, read once when the dialog opens; suggestions from the data as it is then
  useEffect(() => {
    let live = true;
    (async () => {
      const top = await askFiles({ op: 'list', folder: '' });
      const jobs = top.roots.find((r) => r.kind === 'jobs');
      if (!jobs) throw new Error('No Jobs folder is chosen yet. Choose it under Dropbox above.');
      if (!jobs.reachable) throw new Error(`The Jobs folder, ${jobs.folder.name}, can no longer be reached in Dropbox.`);
      const inside = await askFiles({ op: 'list', folder: jobs.folder.id });
      const folders = inside.entries.filter((e) => e.kind === 'folder').map((e) => ({ id: e.id, name: e.name, path: e.path }));
      return { jobs: jobs.folder, folders, suggestions: suggestFolders(db, template, folders) };
    })().then(
      (f) => {
        if (!live) return;
        setFound(f);
        setChosen(Object.fromEntries(f.suggestions.map((s) => [s.job.id, s.folder?.id ?? ''])));
        setTicked(Object.fromEntries(f.suggestions.map((s) => [s.job.id, !!s.folder])));
      },
      (e: Error) => live && setProblem(e.message),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const linked = new Set(db.recordFolders.map((f) => f.folderId));
  const free = found?.folders.filter((f) => !linked.has(f.id)) ?? [];
  const pairs: { job: Suggestion['job']; folder: Folder; subfolders?: Record<string, string> }[] = (found?.suggestions ?? []).flatMap((s) => {
    const folder = free.find((f) => f.id === chosen[s.job.id]);
    return ticked[s.job.id] && folder ? [{ job: s.job, folder }] : [];
  });
  // the subfolders in each chosen folder are read first, so a subfolder renamed in the template later still finds its folder
  const link = async () => {
    const why = whyNotLinkJobFolders(db, pairs);
    if (why) return setProblem(why);
    setProblem('');
    const read: typeof pairs = [];
    const unread: string[] = [];
    for (const [i, p] of pairs.entries()) {
      setReading(`Reading ${i + 1} of ${plural(pairs.length, 'folder')}…`);
      try {
        read.push({ ...p, subfolders: await subfoldersOf(template, p.folder.id) });
      } catch (e) {
        unread.push(`${p.folder.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setReading('');
    // only what can still be linked, and the words say what was and why the rest wasn't
    const done = linkExistingJobs(latest.current, read);
    if (done.linked.length) update((d) => linkExistingJobs(d, done.linked).db);
    const said = linkReport(done, unread);
    if (said.problem) return setProblem(said.problem);
    onClose(said.note);
  };
  const suggested = found?.suggestions.filter((s) => s.folder).length ?? 0;

  return (
    <Modal title="Link existing jobs to their folders" onClose={() => onClose()} wide>
      {!found && !problem && <p role="status" className="text-sm text-muted-foreground">Reading the Jobs folder in Dropbox…</p>}
      {found && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {found.suggestions.length
              ? `${plural(found.suggestions.length, 'job')} ${found.suggestions.length === 1 ? 'has' : 'have'} no folder. ${suggested ? `${plural(suggested, 'folder')} in ${found.jobs.name} look${suggested === 1 ? 's' : ''} like theirs` : `Nothing in ${found.jobs.name} looks like theirs`}: check each, change any, then Link. Nothing is made or moved in Dropbox.`
              : 'Every job has a folder.'}
          </p>
          <ul aria-label="Jobs without a folder" className="flex flex-col divide-y rounded-md border">
            {found.suggestions.map((s) => (
              <li key={s.job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <input type="checkbox" aria-label={`Link ${s.job.name}`} checked={!!ticked[s.job.id]} disabled={!chosen[s.job.id]} onChange={(e) => setTicked({ ...ticked, [s.job.id]: e.target.checked })} />
                <div className="min-w-0 grow basis-40">
                  <div className="font-medium break-words">{s.job.name}</div>
                  <div className="text-xs text-muted-foreground break-words">{s.job.address}{s.folder && chosen[s.job.id] === s.folder.id && s.reason ? ` · fits ${WHY[s.reason]}` : ''}</div>
                </div>
                <select className="min-w-0 basis-full sm:basis-64" aria-label={`Folder for ${s.job.name}`} value={chosen[s.job.id] ?? ''} onChange={(e) => (setChosen({ ...chosen, [s.job.id]: e.target.value }), setTicked({ ...ticked, [s.job.id]: !!e.target.value }))}>
                  <option value="">No folder</option>
                  {free.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
      {reading && <p role="status" className="text-sm text-muted-foreground">{reading}</p>}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <div className="row-end mt-3 gap-2">
        <button type="button" className="btn" onClick={() => onClose()}>Cancel</button>
        <button type="button" className="btn primary" disabled={!pairs.length || !!reading} onClick={() => void link()}>{pairs.length ? `Link ${plural(pairs.length, 'job')}` : 'Link'}</button>
      </div>
    </Modal>
  );
}
