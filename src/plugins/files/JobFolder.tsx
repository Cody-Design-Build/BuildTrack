// A job's Dropbox folder, on its Files tab: the folder from the company's template, browsable, with
// upload and New folder in any folder inside it (./FoldersView.tsx). A job without one offers the
// folder in Jobs that looks like its own, any folder there, or Make folder; nothing is made or
// linked until someone presses one. Any member can. The rules are in ./folders.ts and the Files
// service does the Dropbox side (src/files-server/folders.ts).
import { useState } from 'react';
import { ExternalLink, FolderPlus, Link2, RefreshCw } from 'lucide-react';
import { useStoreOf } from '../../store';
import type { Job } from '../../data';
import type { Folder, ListReply } from '../../files-server/api';
import { askFiles, FilesFailure, hasFilesService, useListing } from './client';
import { jobFolderOf, jobFolderRequest, jobTemplate, linkJobFolders, saveJobFolder, seenJobFolder, subfolderStates, suggestFolders, folderName } from './folders';
import type { FilesDb, FolderTemplate, RecordFolder } from './types';
import { FoldersView } from './FoldersView';
import { dropboxWebUrl } from './dropbox';

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path;

export function JobFolder({ job }: { job: Job }) {
  const { db } = useStoreOf<FilesDb>();
  const folder = jobFolderOf(db, job);
  const t = jobTemplate(db);
  return (
    <section aria-label="Dropbox folder" className="mt-6">
      <h2 className="text-base font-semibold">Dropbox folder</h2>
      {!hasFilesService ? <p className="mt-2 text-sm text-muted-foreground">Connect Dropbox on the live app to give each job its own folder.</p>
        : folder ? <LinkedFolder key={folder.folderId} job={job} folder={folder} template={t} />
        : <NoFolder job={job} template={t} />}
    </section>
  );
}

/** Asks the Files service to make or find the job's folder, and saves what it found. */
function useMakeFolder(job: Job, template: FolderTemplate | undefined, folder?: RecordFolder) {
  const { update } = useStoreOf<FilesDb>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const make = async (fresh = false) => {
    if (!template || busy) return;
    setBusy(true);
    setFailure('');
    try {
      const reply = await askFiles(jobFolderRequest(template, job, folder, fresh));
      update((d) => saveJobFolder(d, job, reply));
    } catch (e) {
      setFailure(reason(e));
    } finally {
      setBusy(false);
    }
  };
  return { make, busy, failure };
}

/** A job with no folder yet: the one in Jobs that looks like its own, any other there, or a new one from the template. */
function NoFolder({ job, template }: { job: Job; template?: FolderTemplate }) {
  const { db, update } = useStoreOf<FilesDb>();
  const top = useListing('');
  const jobs = top?.reply?.roots.find((r) => r.kind === 'jobs');
  const inJobs = useListing(jobs?.reachable ? jobs.folder.id : null);
  const { make, busy, failure } = useMakeFolder(job, template);
  const [picked, setPicked] = useState('');
  const name = template ? folderName(template, job) : '';

  if (!top?.reply && !top?.failure) return <p role="status" className="mt-2 text-sm text-muted-foreground">Checking Dropbox…</p>;
  if (top.failure) return <p className="mt-2 text-sm text-muted-foreground">{top.failure.message}</p>;
  if (!jobs) return <p className="mt-2 text-sm text-muted-foreground">No Jobs folder is chosen yet. An owner or admin chooses it in Settings → Files.</p>;
  if (!jobs.reachable) return <p className="mt-2 text-sm text-muted-foreground">The Jobs folder, {jobs.folder.name}, can no longer be reached in Dropbox. An owner or admin can choose it again in Settings → Files.</p>;

  const listed = inJobs?.folder === jobs.folder.id ? inJobs : undefined;
  const folders: Folder[] = (listed?.reply?.entries ?? []).filter((e) => e.kind === 'folder').map((e) => ({ id: e.id, name: e.name, path: e.path }));
  const suggestions = template ? suggestFolders(db, template, folders) : [];
  const linked = new Set(db.recordFolders.map((f) => f.folderId));
  const others = folders.filter((f) => !linked.has(f.id));
  const suggested = suggestions.find((s) => s.job.id === job.id)?.folder;
  const link = (f: Folder) => update((d) => linkJobFolders(d, [{ job, folder: f }]));

  return (
    <div className="card mt-2 space-y-3 p-4 text-sm">
      <p>This job has no folder in {jobs.folder.name} yet.</p>
      {!template && <p className="text-muted-foreground">There's no job folder template. An owner or admin sets one in Settings → Files.</p>}
      {suggested && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow basis-56">“{suggested.name}” in {jobs.folder.name} looks like this job's folder.</span>
          <button type="button" className="btn btn-sm primary" onClick={() => link(suggested)}><Link2 size={14} /> Use this folder</button>
        </div>
      )}
      {template && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow basis-56">Make “{name}” in {jobs.folder.name}, with {template.subfolders.map((f) => f.name).join(', ') || 'no subfolders'}.</span>
          <button type="button" className={`btn btn-sm${suggested ? '' : ' primary'}`} disabled={busy} onClick={() => void make()}><FolderPlus size={14} /> {busy ? 'Making…' : 'Make folder'}</button>
        </div>
      )}
      {listed?.failure && <p className="text-muted-foreground">{listed.failure.message}</p>}
      {others.length > 0 && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          const f = others.find((o) => o.id === picked);
          if (f) link(f);
        }}>
          <label className="field min-w-0 grow basis-56">
            <span className="field-label">Or link a folder already in {jobs.folder.name}</span>
            <select value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Choose a folder…</option>
              {others.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <button type="submit" className="btn btn-sm" disabled={!picked}>Link</button>
        </form>
      )}
      {failure && <p role="alert" className="text-destructive">{failure}</p>}
    </div>
  );
}

/** The job's folder: where it is, its template subfolders (there, renamed or missing), and the folder to browse. */
function LinkedFolder({ job, folder, template }: { job: Job; folder: RecordFolder; template?: FolderTemplate }) {
  const { db, update } = useStoreOf<FilesDb>();
  const [home, setHome] = useState<{ reply?: ListReply; failure?: FilesFailure }>();
  const [tries, setTries] = useState(0);
  const { make, busy, failure } = useMakeFolder(job, template, folder);
  const now = home?.reply?.folder ?? { id: folder.folderId, name: baseName(folder.lastPath), path: folder.lastPath };
  const states = template && home?.reply ? subfolderStates(template, folder, home.reply.entries) : [];
  const missing = states.filter((s) => s.state === 'missing');
  const seen = (l: { reply?: ListReply; failure?: FilesFailure }) => {
    setHome(l);
    const r = l.reply;
    if (r?.folder && seenJobFolder(db, job, template, r.folder, r.entries) !== db) update((d) => seenJobFolder(d, job, template, r.folder!, r.entries));
  };
  const again = async (fresh = false) => {
    await make(fresh);
    setHome(undefined);
    setTries((n) => n + 1);
  };
  const gone = home?.failure?.code === 'outside';

  return (
    <>
      <div className="card mt-2 space-y-2 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow break-all font-medium">{gone ? `Last seen at ${now.path || now.name}` : now.path || now.name}</span>
          {!gone && now.path && <a className="btn btn-sm" href={dropboxWebUrl({ kind: 'folder', path: now.path })} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open in Dropbox</a>}
        </div>
        {states.length > 0 && (
          <ul aria-label="Template folders" className="flex flex-wrap gap-1.5">
            {states.map((s) => (
              <li key={s.sub.id} className={`rounded-md border px-2 py-0.5 text-xs ${s.state === 'there' ? '' : 'border-dashed text-muted-foreground'}`} title={s.sub.holds}>
                {s.state === 'there' ? s.sub.name : s.state === 'renamed' ? `${s.sub.name}: called “${s.folder!.name}” in Dropbox` : `${s.sub.name}: missing`}
              </li>
            ))}
          </ul>
        )}
        {missing.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 grow basis-56 text-muted-foreground">The template has {missing.map((s) => s.sub.name).join(', ')}, which this folder doesn't.</span>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void again()}><FolderPlus size={14} /> {busy ? 'Making…' : 'Make missing folders'}</button>
          </div>
        )}
        {gone && (
          <div role="alert" className="space-y-2 rounded-md border border-[var(--warning)] p-3">
            <p>This job's folder isn't in the chosen Dropbox folders any more: it was moved out of them or deleted in Dropbox. Move it back into the Jobs folder in Dropbox and try again, or make a new folder for the job.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-sm" onClick={() => (setHome(undefined), setTries((n) => n + 1))}><RefreshCw size={14} /> Try again</button>
              {template && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void again(true)}><FolderPlus size={14} /> {busy ? 'Making…' : `Make “${folderName(template, job)}”`}</button>}
            </div>
          </div>
        )}
        {home?.failure && !gone && (
          <div role="alert" className="space-y-2">
            <p>{home.failure.message}</p>
            <button type="button" className="btn btn-sm" onClick={() => (setHome(undefined), setTries((n) => n + 1))}><RefreshCw size={14} /> Try again</button>
          </div>
        )}
        {failure && <p role="alert" className="text-destructive">{failure}</p>}
      </div>
      {!gone && <FoldersView key={tries} q="" account="" clearSearch={() => {}} home={now} onHome={seen} />}
    </>
  );
}
