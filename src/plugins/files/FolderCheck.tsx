// The folder check on a job's Files tab: what in the job's Dropbox folder doesn't fit the company's
// template, each with its fix, read from the listing the tab already has (no Dropbox call of its
// own). BuildTrack never moves or renames anything in Dropbox, so a loose file or a folder in the
// wrong place gets the words for what to move there, and Open in Dropbox. Fixes BuildTrack can make
// (make the missing folders, use a folder as a missing one, unlink a missing file) and Ignore are
// each one change in History. The rules are in ./check.ts.
import { useState } from 'react';
import { EyeOff, ExternalLink, FolderPlus, Link2, RotateCcw, Unlink } from 'lucide-react';
import { useStoreOf } from '../../store';
import { useNotable } from '../../notable';
import type { Job } from '../../data';
import { plural } from '../../model';
import { filesOn, subjectOf, unlinkFiles, type FileEntry } from './files';
import { useFileEntries } from './useFileEntries';
import { findingWords, folderCheck, ignoredKeys, ignoreFinding, rootWords, summary, UNIGNORABLE, unignoreFinding, useAsSubfolder, withShare, type Finding, type Listing } from './check';
import type { FileRef, FilesDb, FolderTemplate, RecordFolder, TemplateFolder } from './types';
import { dropboxWebUrl, folderOfPath } from './dropbox';
import { FilePanel } from './FilePanel';

/** The job's tagged or linked Dropbox files, as entries and as their last-known facts. */
export function useJobDropboxFiles(job: Job): { entries: FileEntry[]; refs: FileRef[]; links: Map<string, string | undefined> } {
  const { entries } = useFileEntries();
  const on = filesOn(entries, { collection: 'jobs', id: job.id }).filter((f) => f.entry.dropbox);
  return { entries: on.map((f) => f.entry), refs: on.map((f) => f.entry.dropbox!), links: new Map(on.map((f) => [f.entry.ref, f.link])) };
}

/**
 * The check of a job's folder, under its path on the Files tab. `listing` is what the tab listed
 * (undefined while it lists); a folder no longer in the chosen folders is the tab's own notice.
 * `onMake` makes the template's missing folders, leaving out the ones in `skip` (ignored). When the
 * folder is also another job's and that job keeps it, `own` is the folder of its own this job is
 * offered (its name, or why there is none), which `onMakeOwn` makes; the missing folders aren't
 * offered then, since they would go in the other job's folder.
 */
export function FolderCheck({ job, folder, template, listing, busy, onMake, own, onMakeOwn }: {
  job: Job; folder: RecordFolder; template?: FolderTemplate; listing?: Listing; busy: boolean; onMake: (skip: string[]) => void;
  own?: { name: string; why: string }; onMakeOwn: (name: string) => void;
}) {
  const { db, update } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const { entries, refs, links } = useJobDropboxFiles(job);
  const [shown, setShown] = useState('');
  const [panel, setPanel] = useState(false);
  if (!listing || listing.state === 'gone') return null;
  const findings = folderCheck(folder, template, withShare(db, job, listing), refs);
  const away = findings.some((f) => f.kind === 'shared' && !f.keeps);
  const ignoredSet = ignoredKeys(db, job);
  const isIgnored = (f: Finding) => !UNIGNORABLE.has(f.kind) && ignoredSet.has(f.key);
  const open = findings.filter((f) => !isIgnored(f));
  const ignored = findings.filter(isIgnored);
  const missingSubs = open.flatMap((f) => (f.kind === 'missing-subfolder' ? [f.sub] : []));
  const skip = ignored.flatMap((f) => (f.kind === 'missing-subfolder' ? [f.sub.id] : []));
  const ignore = (f: Finding) => update((d) => ignoreFinding(d, job, f));
  const useAs = (sub: TemplateFolder, f: Extract<Finding, { kind: 'extra-folder' }>) => update((d) => useAsSubfolder(d, job, sub, f.folder, findings));
  const entry = entries.find((e) => e.ref === shown);
  const unlink = (ref: string) => {
    const e = entries.find((x) => x.ref === ref);
    if (e) update((d) => unlinkFiles(d, notable, [subjectOf(e)], { collection: 'jobs', id: job.id }));
  };

  return (
    <section aria-label="Folder check" className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold">Folder check</h3>
        <span className="min-w-[11rem] grow basis-40 text-xs text-muted-foreground">{open.length ? `${plural(open.length, 'thing')} ${open.length === 1 ? "doesn't" : "don't"} fit the template` : 'Everything fits the template.'}</span>
        {missingSubs.length > 0 && !away && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onMake(skip)}><FolderPlus size={14} /> {busy ? 'Making…' : missingSubs.length === 1 ? `Make ${missingSubs[0].name}` : 'Make missing folders'}</button>
        )}
      </div>
      {open.length > 0 && (
        <ul aria-label="What doesn't fit" className="flex flex-col divide-y rounded-md border">
          {open.map((f) => (
            <FindingRow key={f.key} f={f} missingSubs={missingSubs} onIgnore={() => ignore(f)} onUseAs={useAs} onOpen={(ref) => (setShown(ref), setPanel(true))} canUnlink={(ref) => !!links.get(ref)} onUnlink={unlink} own={own} busy={busy} onMakeOwn={onMakeOwn} />
          ))}
        </ul>
      )}
      {ignored.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">{plural(ignored.length, 'ignored finding')}: {summary(ignored)}</summary>
          <ul aria-label="Ignored" className="mt-1 flex flex-col divide-y rounded-md border">
            {ignored.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 grow basis-48 break-words text-muted-foreground">{headline(f)}</span>
                <button type="button" className="btn btn-sm" aria-label={`Stop ignoring ${findingWords(f)}`} onClick={() => update((d) => unignoreFinding(d, job, f))}><RotateCcw size={14} /> Stop ignoring</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <FilePanel entry={entry} open={panel && !!entry} onOpenChange={setPanel} onShow={setShown} />
    </section>
  );
}

/** What a finding says, in a sentence. */
function headline(f: Finding): string {
  switch (f.kind) {
    case 'no-folder': return 'This job has no Dropbox folder.';
    case 'gone': return "This job's folder isn't in the chosen Dropbox folders.";
    case 'shared': return `This folder is also ${f.with}'s folder.`;
    case 'outside-jobs': return `This folder is in ${rootWords(f.root)}, not in Jobs.`;
    case 'partial': return 'This folder holds more than the check reads at once; only the first part was checked.';
    case 'missing-subfolder': return `${f.sub.name} is missing.`;
    case 'extra-folder': return `“${f.folder.name}” isn't one of the template's folders.`;
    case 'loose-file': return `“${f.file.name}” is loose in the top folder.`;
    case 'missing-file': return `“${f.ref.name}” is missing in Dropbox.`;
  }
}

/** What to do about it in Dropbox, when BuildTrack can't do it. */
function advice(f: Finding): string {
  switch (f.kind) {
    case 'outside-jobs': return 'Move it into Jobs in Dropbox. The job keeps its folder wherever it is.';
    case 'shared': return f.keeps
      ? `Two jobs never share a folder. This job keeps it, and ${f.with}'s Files tab offers that job a folder of its own. Nothing in the folder is moved.`
      : `Two jobs never share a folder. ${f.with} keeps this one, so this job gets a folder of its own. Nothing is moved: files already in this folder stay there, and can be moved into the new one in Dropbox.`;
    case 'extra-folder': return 'Move what it holds into a template folder in Dropbox, or use it as a missing one.';
    case 'loose-file':
      if (!f.suggest) return 'Move it into the template folder it belongs in, in Dropbox.';
      return `Move it into ${f.into && f.into.name !== f.suggest.name ? `“${f.into.name}” (the job's ${f.suggest.name})` : f.suggest.name} in Dropbox${f.into ? '' : ', once that folder is made'}.`;
    case 'missing-file': return `Last seen in ${folderOfPath(f.ref.path)}. Open it to check again or to link the file now in its place.`;
    default: return '';
  }
}

function FindingRow({ f, missingSubs, onIgnore, onUseAs, onOpen, canUnlink, onUnlink, own, busy, onMakeOwn }: {
  f: Finding; missingSubs: TemplateFolder[]; onIgnore: () => void; onUseAs: (sub: TemplateFolder, f: Extract<Finding, { kind: 'extra-folder' }>) => void;
  onOpen: (ref: string) => void; canUnlink: (ref: string) => boolean; onUnlink: (ref: string) => void;
  own?: { name: string; why: string }; busy: boolean; onMakeOwn: (name: string) => void;
}) {
  const [as, setAs] = useState('');
  const words = advice(f);
  const where = f.kind === 'outside-jobs' ? dropboxWebUrl({ kind: 'folder', path: f.folder.path })
    : f.kind === 'extra-folder' ? dropboxWebUrl({ kind: 'folder', path: f.folder.path })
    : f.kind === 'loose-file' ? dropboxWebUrl({ kind: 'file', path: f.file.path }) : '';
  if (f.kind === 'missing-subfolder') {
    return (
      <li className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 grow basis-48 break-words" title={f.sub.holds}>{headline(f)}</span>
        <button type="button" className="btn btn-sm" aria-label={`Ignore ${findingWords(f)}`} onClick={onIgnore}><EyeOff size={14} /> Ignore</button>
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-start gap-2 px-3 py-2 text-sm">
      <div className="min-w-0 grow basis-56">
        <div className="break-words">{headline(f)}</div>
        {f.kind === 'outside-jobs' && <div className="break-all text-xs text-muted-foreground">{f.folder.path}</div>}
        {words && <div className="text-xs text-muted-foreground">{words}</div>}
        {f.kind === 'shared' && !f.keeps && own && !own.name && <div className="text-xs text-muted-foreground">{own.why}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {f.kind === 'extra-folder' && missingSubs.length > 0 && (
          <form className="flex items-center gap-1" onSubmit={(e) => {
            e.preventDefault();
            const sub = missingSubs.find((s) => s.id === as);
            if (sub) onUseAs(sub, f);
          }}>
            <select aria-label={`Use “${f.folder.name}” as`} value={as} onChange={(e) => setAs(e.target.value)} className="h-8 max-w-[9rem]">
              <option value="">Use as…</option>
              {missingSubs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button type="submit" className="btn btn-sm" disabled={!as}><Link2 size={14} /> Use</button>
          </form>
        )}
        {f.kind === 'shared' && !f.keeps && own?.name && (
          <button type="button" className="btn btn-sm primary h-auto max-w-full whitespace-normal break-words text-left" disabled={busy} onClick={() => onMakeOwn(own.name)}><FolderPlus size={14} /> {busy ? 'Making…' : `Make “${own.name}”`}</button>
        )}
        {f.kind === 'missing-file' && <button type="button" className="btn btn-sm" aria-label={`Open “${f.ref.name}”`} onClick={() => onOpen(f.ref.id)}>Open</button>}
        {f.kind === 'missing-file' && canUnlink(f.ref.id) && <button type="button" className="btn btn-sm" aria-label={`Unlink “${f.ref.name}”`} onClick={() => onUnlink(f.ref.id)}><Unlink size={14} /> Unlink</button>}
        {where && <a className="btn btn-sm" href={where} target="_blank" rel="noreferrer" aria-label={`Open ${f.kind === 'loose-file' ? `“${f.file.name}”` : f.kind === 'extra-folder' || f.kind === 'outside-jobs' ? `“${f.folder.name}”` : ''} in Dropbox`}><ExternalLink size={14} /> Open in Dropbox</a>}
        {!UNIGNORABLE.has(f.kind) && <button type="button" className="btn btn-sm" aria-label={`Ignore ${findingWords(f)}`} onClick={onIgnore}><EyeOff size={14} /> Ignore</button>}
      </div>
    </li>
  );
}

/** Under a job with no folder: leave it out of the folder check (a job that needs none), or put it back. */
export function NoFolderCheck({ job }: { job: Job }) {
  const { db, update } = useStoreOf<FilesDb>();
  const f: Finding = { kind: 'no-folder', key: 'no-folder' };
  const ignored = ignoredKeys(db, job).has(f.key);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-muted-foreground">
      <span className="min-w-0 grow basis-56">{ignored ? 'Left out of the folder check: this job needs no folder.' : "If this job doesn't need a folder, leave it out of the folder check."}</span>
      {ignored
        ? <button type="button" className="btn btn-sm" onClick={() => update((d) => unignoreFinding(d, job, f))}><RotateCcw size={14} /> Check it again</button>
        : <button type="button" className="btn btn-sm" onClick={() => update((d) => ignoreFinding(d, job, f))}><EyeOff size={14} /> Needs no folder</button>}
    </div>
  );
}
