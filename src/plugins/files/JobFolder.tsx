// A job's Dropbox folder, on its Files tab: the folder from the company's template, browsable, with
// upload and New folder in any folder inside it (./FoldersView.tsx). A job without one offers the
// folder in Jobs that looks like its own, any folder there, or Make folder; nothing is made or
// linked until someone presses one, and never another job's folder. Any member can. The rules are in ./folders.ts and the Files
// service does the Dropbox side (src/files-server/folders.ts).
import { useState } from 'react';
import { ExternalLink, FolderPlus, Link2, RefreshCw } from 'lucide-react';
import { useStoreOf } from '../../store';
import type { Job } from '../../data';
import type { Folder, ListReply } from '../../files-server/api';
import { askFiles, FilesFailure, hasFilesService, useListing } from './client';
import { distinctFolderName, folderName, folderOwner, folderShare, jobFolderOf, jobFolderRequest, jobTemplate, linkJobFolders, otherJobsFolders, saveJobFolder, seenJobFolder, subfoldersFound, subfolderStates, suggestFolders, whyNoDistinctName, whyNotFolderName, whyNotLinkJobFolders, whyNotSaveJobFolder } from './folders';
import { sameName } from '../../files-server/names';
import type { FilesDb, FolderTemplate, RecordFolder } from './types';
import { FoldersView } from './FoldersView';
import { dropboxWebUrl } from './dropbox';
import { FolderCheck, NoFolderCheck } from './FolderCheck';
import type { Listing } from './check';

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

/**
 * The template subfolders found in a folder, by the template's ids, read when a job is linked to
 * it so a subfolder renamed in the template later still finds its folder. A rate limit is waited
 * out once.
 */
export async function subfoldersOf(template: FolderTemplate | undefined, folder: string): Promise<Record<string, string>> {
  const list = () => askFiles({ op: 'list', folder });
  const reply = await list().catch(async (e: unknown) => {
    if (!(e instanceof FilesFailure && e.retryAfter)) throw e;
    await new Promise((r) => setTimeout(r, e.retryAfter! * 1000));
    return list();
  });
  return subfoldersFound(template, reply.entries);
}

/**
 * Makes or finds the job's folder, naming the folders other jobs have so the Files service never
 * hands back one of those, and links a folder already in Dropbox with the subfolders found in it.
 * `clash`: the folder the template names is another job's (said by the service, or found here).
 */
function useJobFolder(job: Job, template: FolderTemplate | undefined, folder?: RecordFolder) {
  const { db, update } = useStoreOf<FilesDb>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [clash, setClash] = useState(false);
  const run = async (work: () => Promise<string | void>) => {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      const why = await work();
      if (why) setFailure(why);
    } catch (e) {
      if (e instanceof FilesFailure && e.code === 'other_jobs_folder') setClash(true);
      setFailure(reason(e));
    } finally {
      setBusy(false);
    }
  };
  /** `skip`: template subfolders not to make (ignored in the folder check). */
  const make = (fresh = false, name?: string, skip: string[] = []) => run(async () => {
    if (!template) return;
    const wanted = { ...template, subfolders: template.subfolders.filter((f) => !skip.includes(f.id)) };
    const reply = await askFiles(jobFolderRequest(wanted, job, folder, fresh, { others: otherJobsFolders(db, job), ...(name ? { name } : {}) }));
    const why = whyNotSaveJobFolder(db, job, reply);
    if (why) return why;
    update((d) => saveJobFolder(d, job, reply));
  });
  const link = (f: Folder) => run(async () => {
    const pair = [{ job, folder: f }];
    const why = whyNotLinkJobFolders(db, pair);
    if (why) return why;
    const subfolders = await subfoldersOf(template, f.id);
    update((d) => linkJobFolders(d, [{ job, folder: f, subfolders }]));
  });
  return { make, link, busy, failure, clash };
}

/** A job with no folder yet: the one in Jobs that is or looks like its own, any other there, or a new one from the template. */
function NoFolder({ job, template }: { job: Job; template?: FolderTemplate }) {
  const { db } = useStoreOf<FilesDb>();
  const top = useListing('');
  const jobs = top?.reply?.roots.find((r) => r.kind === 'jobs');
  const inJobs = useListing(jobs?.reachable ? jobs.folder.id : null);
  const { make, link, busy, failure, clash } = useJobFolder(job, template);
  const [picked, setPicked] = useState('');

  if (!top?.reply && !top?.failure) return <p role="status" className="mt-2 text-sm text-muted-foreground">Checking Dropbox…</p>;
  if (top.failure) return <p className="mt-2 text-sm text-muted-foreground">{top.failure.message}</p>;
  if (!jobs) return <p className="mt-2 text-sm text-muted-foreground">No Jobs folder is chosen yet. An owner or admin chooses it in Settings → Files.</p>;
  if (!jobs.reachable) return <p className="mt-2 text-sm text-muted-foreground">The Jobs folder, {jobs.folder.name}, can no longer be reached in Dropbox. An owner or admin can choose it again in Settings → Files.</p>;

  const listed = inJobs?.folder === jobs.folder.id ? inJobs : undefined;
  const folders: Folder[] = (listed?.reply?.entries ?? []).filter((e) => e.kind === 'folder').map((e) => ({ id: e.id, name: e.name, path: e.path }));
  const name = template ? folderName(template, job) : '';
  const badName = template ? whyNotFolderName(template, job) : '';
  // the folder the template names, already in Jobs (Dropbox ignores case; spaces at its ends don't count)
  const named = name ? folders.find((f) => sameName(f.name, name)) : undefined;
  const owner = named && folderOwner(db, named.id);
  const theirs = owner && owner.id !== job.id ? owner : undefined;
  const distinct = template && (theirs || clash) ? distinctFolderName(db, template, job, folders.map((f) => f.name)) : '';
  const suggested = (named && !theirs ? named : undefined) ?? (template ? suggestFolders(db, template, folders).find((s) => s.job.id === job.id)?.folder : undefined);
  const linked = new Set(db.recordFolders.map((f) => f.folderId));
  const free = folders.filter((f) => !linked.has(f.id));

  return (
    <div className="card mt-2 space-y-3 p-4 text-sm">
      <p>This job has no folder in {jobs.folder.name} yet.</p>
      {!template && <p className="text-muted-foreground">There's no job folder template. An owner or admin sets one in Settings → Files.</p>}
      {suggested && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow basis-56">“{suggested.name}” in {jobs.folder.name} {suggested === named ? 'has the name the template gives this job.' : 'looks like this job\'s folder.'}</span>
          <button type="button" className="btn btn-sm primary" disabled={busy} onClick={() => void link(suggested)}><Link2 size={14} /> Use this folder</button>
        </div>
      )}
      {template && badName && <p role="status" className="text-muted-foreground">{badName}</p>}
      {template && !badName && (theirs || clash) && (
        <div role="alert" className="space-y-2 rounded-md border border-[var(--warning)] p-3">
          <p>“{named?.name ?? name}” in {jobs.folder.name} is already the folder of {theirs?.name ?? 'another job'}. Two jobs never share a folder, so this job needs its own.</p>
          {distinct && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 grow basis-56 text-muted-foreground">Named with this job's own name, so the two folders can be told apart.</span>
              <button type="button" className="btn btn-sm primary h-auto max-w-full whitespace-normal break-words text-left" disabled={busy} onClick={() => void make(false, distinct)}><FolderPlus size={14} /> {busy ? 'Making…' : `Make “${distinct}”`}</button>
            </div>
          )}
        </div>
      )}
      {template && !badName && !named && !clash && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow basis-56">Make “{name}” in {jobs.folder.name}, with {template.subfolders.map((f) => f.name).join(', ') || 'no subfolders'}.</span>
          <button type="button" className={`btn btn-sm${suggested ? '' : ' primary'}`} disabled={busy} onClick={() => void make()}><FolderPlus size={14} /> {busy ? 'Making…' : 'Make folder'}</button>
        </div>
      )}
      {listed?.failure && <p className="text-muted-foreground">{listed.failure.message}</p>}
      {free.length > 0 && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          const f = free.find((o) => o.id === picked);
          if (f) void link(f);
        }}>
          <label className="field min-w-0 grow basis-56">
            <span className="field-label">Or link a folder already in {jobs.folder.name}</span>
            <select value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Choose a folder…</option>
              {free.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <button type="submit" className="btn btn-sm" disabled={!picked || busy}>Link</button>
        </form>
      )}
      {failure && <p role="alert" className="text-destructive">{failure}</p>}
      <NoFolderCheck job={job} />
    </div>
  );
}

/**
 * The job's folder: where it is, its template subfolders (there, renamed or missing), and the folder
 * to browse. When the folder is also another job's and that job keeps it (folderShare), the folder
 * check offers this job a folder of its own, named for it, with the Jobs folder's path read to keep
 * the whole path within Dropbox's limit.
 */
function LinkedFolder({ job, folder, template }: { job: Job; folder: RecordFolder; template?: FolderTemplate }) {
  const { db, update } = useStoreOf<FilesDb>();
  const away = folderShare(db, job)?.keeps === false;
  const top = useListing(away ? '' : null);
  const parent = top?.reply?.roots.find((r) => r.kind === 'jobs')?.folder.path ?? '';
  const own = !away || (!top?.reply && !top?.failure) ? undefined
    : !template ? { name: '', why: 'There\'s no job folder template. An owner or admin sets one in Settings → Files.' }
    : { name: distinctFolderName(db, template, job, [], parent), why: whyNoDistinctName(db, template, job, [], parent) };
  const [home, setHome] = useState<{ reply?: ListReply; failure?: FilesFailure }>();
  const [tries, setTries] = useState(0);
  const { make, busy, failure, clash } = useJobFolder(job, template, folder);
  const now = home?.reply?.folder ?? { id: folder.folderId, name: baseName(folder.lastPath), path: folder.lastPath };
  const states = template && home?.reply ? subfolderStates(template, folder, home.reply.entries) : [];
  const seen = (l: { reply?: ListReply; failure?: FilesFailure }) => {
    setHome(l);
    const r = l.reply;
    if (r?.folder && seenJobFolder(db, job, template, r.folder, r.entries) !== db) update((d) => seenJobFolder(d, job, template, r.folder!, r.entries));
  };
  const again = async (fresh = false, name?: string, skip: string[] = []) => {
    await make(fresh, name, skip);
    setHome(undefined);
    setTries((n) => n + 1);
  };
  const gone = home?.failure?.code === 'outside';
  const listing: Listing | undefined = gone ? { state: 'gone' } : home?.reply?.folder && home.reply.root ? { state: 'listed', folder: home.reply.folder, root: home.reply.root, entries: home.reply.entries } : undefined;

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
        <FolderCheck job={job} folder={folder} template={template} listing={listing} busy={busy} onMake={(skip) => void again(false, undefined, skip)} own={own} onMakeOwn={(name) => void again(true, name)} />
        {gone && (
          <div role="alert" className="space-y-2 rounded-md border border-[var(--warning)] p-3">
            <p>This job's folder isn't in the chosen Dropbox folders any more: it was moved out of them or deleted in Dropbox. Move it back into the Jobs folder in Dropbox and try again, or make a new folder for the job.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-sm" onClick={() => (setHome(undefined), setTries((n) => n + 1))}><RefreshCw size={14} /> Try again</button>
              {template && !whyNotFolderName(template, job) && !clash && <button type="button" className="btn btn-sm h-auto max-w-full whitespace-normal break-words text-left" disabled={busy} onClick={() => void again(true)}><FolderPlus size={14} /> {busy ? 'Making…' : `Make “${folderName(template, job)}”`}</button>}
              {template && clash && distinctFolderName(db, template, job, []) && <button type="button" className="btn btn-sm h-auto max-w-full whitespace-normal break-words text-left" disabled={busy} onClick={() => void again(true, distinctFolderName(db, template, job, []))}><FolderPlus size={14} /> {busy ? 'Making…' : `Make “${distinctFolderName(db, template, job, [])}”`}</button>}
            </div>
            {template && whyNotFolderName(template, job) && <p className="text-muted-foreground">{whyNotFolderName(template, job)}</p>}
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
