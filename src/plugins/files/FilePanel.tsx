// The side panel for one file: a preview, what it is, its tags, the records it's on and linked
// to (with Unlink and a finder to link another), its History, and Download. A Dropbox file is
// looked up afresh when it opens (its facts refreshed when they changed), previews as a large
// thumbnail when it is an image, and offers Open (a temporary link in a new tab) and Open in
// Dropbox instead of Download.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, FileText, RefreshCw, Unlink } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useFileUrl } from '../../components/Attachments';
import { useLookups } from '../../lookups';
import { useStoreOf } from '../../store';
import { useNotable } from '../../notable';
import { MISSING_FILE, fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import { sameRef } from '../../core/notes/notes';
import type { StoredFile } from '../../data';
import { HistoryOf } from '../../components/HistoryPanel';
import type { DropboxEntry } from '../../files-server/api';
import { ANNOTATIONS, annotationPrefix, applyChanges, linkFiles, refOf, relinkFile, seenChanges, subjectOf, unlinkFiles, untagFiles, whyNotRelink, type FileEntry, type Place } from './files';
import type { FilesDb } from './types';
import { RecordFinder, TagMenu, TagPill } from './Tagging';
import { askFiles, FilesFailure, hasFilesService } from './client';
import { dropboxWebUrl, folderOfPath, kindWords, openFile, useThumbnails } from './dropbox';

/** `onShow`: the panel now shows another file (a missing Dropbox file's tags and links moved to the file in its place). */
export function FilePanel({ entry, open, onOpenChange, onShow }: { entry?: FileEntry; open: boolean; onOpenChange: (open: boolean) => void; onShow?: (ref: string) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 pb-[var(--tabs-h)] sm:max-w-lg sm:pb-0">
        {entry && <FileDetails key={entry.ref} entry={entry} onShow={onShow} />}
      </SheetContent>
    </Sheet>
  );
}

function FileDetails({ entry, onShow }: { entry: FileEntry; onShow?: (ref: string) => void }) {
  const { file, places, tags } = entry;
  const { update } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const url = useFileUrl(entry.dropbox ? undefined : file.fileId);
  const dropbox = useDropboxFile(entry);
  const subject = subjectOf(entry);
  const ready = url !== '' && url !== 'missing';
  const held = places.filter((p) => !p.link);
  const linked = places.filter((p) => p.link);
  const path = dropbox?.entry?.path || entry.dropbox?.path; // a linked attachment's path is known once Dropbox answers
  const folder = path && folderOfPath(path);
  const missing = !!entry.dropbox?.missing;
  return (
    <>
      <div className="space-y-1 border-b p-5 pr-12">
        <SheetTitle className="text-base break-all">{file.name}</SheetTitle>
        <SheetDescription>{entry.dropbox ? `${missing ? 'Missing in Dropbox' : 'In Dropbox'}${places.length ? `, on ${plural(places.length, 'record')}` : ''}.` : `On ${plural(places.length, 'record')}.`}</SheetDescription>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {dropbox ? <DropboxPreview entry={entry} found={dropbox} onShow={onShow} /> : <Preview file={file} url={url} />}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Size</dt>
          <dd>{fileSize(file.size)}</dd>
          <dt className="text-muted-foreground">Type</dt>
          <dd className="break-all">{entry.dropbox ? kindWords(file.name, file.type) : file.type || 'Unknown'}</dd>
          <dt className="text-muted-foreground">{entry.dropbox ? 'Modified' : 'Added'}</dt>
          <dd>{file.uploaded ? fmtDate(file.uploaded) : 'Unknown'}</dd>
          {folder && (
            <>
              <dt className="text-muted-foreground">{missing ? 'Last seen in' : 'Folder'}</dt>
              <dd className="break-all">{folder}</dd>
            </>
          )}
        </dl>
        <section aria-label="Tags">
          <h3 className="mb-1.5 text-sm font-semibold">Tags</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map((t) => <TagPill key={t.id} tag={t} onRemove={() => update((d) => untagFiles(d, [subject], [t.id]))} />)}
            <TagMenu files={[entry]} label={tags.length ? 'Change' : 'Add a tag'} />
          </div>
        </section>
        {held.length > 0 && (
          <section aria-label="Attached to">
            <h3 className="mb-1.5 text-sm font-semibold">Attached to</h3>
            <PlaceList places={held} />
          </section>
        )}
        <section aria-label="Linked to">
          <h3 className="mb-1.5 text-sm font-semibold">Linked to</h3>
          {linked.length > 0 ? (
            <PlaceList places={linked} onUnlink={(p) => update((d) => unlinkFiles(d, notable, [subject], p.record))} />
          ) : (
            <p className="mb-1.5 text-sm text-muted-foreground">Link it to any job, person, company or document it belongs with.</p>
          )}
          <div className="mt-2">
            <RecordFinder skip={(r) => places.some((p) => sameRef(p.record, r))} onPick={(to) => update((d) => linkFiles(d, notable, [subject], to))} />
          </div>
        </section>
        <div className="flex flex-wrap gap-2">
          {dropbox ? (
            <DropboxButtons entry={entry} found={dropbox} />
          ) : ready ? (
            <a className="btn" href={url} download={file.name}><Download size={14} /> Download</a>
          ) : (
            <button type="button" className="btn" disabled><Download size={14} /> Download</button>
          )}
          <HistoryOf filter={{ idsStarting: { collections: [...ANNOTATIONS], prefix: annotationPrefix(entry.ref) } }} what="Every change to this file's tags and links, newest first." />
        </div>
      </div>
    </>
  );
}

function PlaceList({ places, onUnlink }: { places: Place[]; onUnlink?: (p: Place) => void }) {
  const L = useLookups();
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {places.map((p) => (
        <li key={`${p.record.collection}:${p.record.id}`} className="flex items-start gap-2">
          <div className="min-w-0 grow">
            <Link to={p.href} className="font-medium text-primary hover:underline">{p.label}</Link>
            <div className="text-xs text-muted-foreground">{[p.kind, p.jobId && p.jobId !== p.record.id && L.job.get(p.jobId)?.name].filter(Boolean).join(' · ')}</div>
          </div>
          {onUnlink && (
            <button type="button" className="btn btn-sm" aria-label={`Unlink ${p.label}`} onClick={() => onUnlink(p)}><Unlink size={14} /> Unlink</button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Preview({ file, url }: { file: StoredFile; url: string }) {
  if (url === 'missing') return <div className="card b-empty"><p>This file {MISSING_FILE}</p></div>;
  if (!url) return <div className="card b-empty"><p>Loading…</p></div>;
  if (file.type.startsWith('image/')) return <img src={url} alt={file.name} className="mx-auto max-h-[60vh] max-w-full rounded-md border bg-muted" />;
  if (file.type === 'application/pdf') return <iframe src={url} title={file.name} className="h-[60vh] w-full rounded-md border" />;
  return (
    <div className="card b-empty flex flex-col items-center gap-2">
      <FileText size={32} className="text-muted-foreground" />
      <p>No preview for this kind of file.</p>
    </div>
  );
}

/**
 * What the Files service says about a Dropbox file now: its entry, or why not (`outside` when it
 * has left the chosen folders). `checkAgain` asks again.
 */
type Found = { entry?: DropboxEntry; failure?: FilesFailure; checkAgain?: () => void };

/** A file already marked missing, until someone asks again: it was found in none of the chosen folders. */
const MARKED = new FilesFailure('outside', 'This file was found in none of the chosen Dropbox folders.');

/**
 * A Dropbox file looked up when its panel opens, refreshing its FileRef when Dropbox's facts
 * changed; undefined for a stored file. A file already marked missing isn't looked up until
 * `checkAgain`: the mark says what the lookup would.
 */
function useDropboxFile(entry: FileEntry): Found | undefined {
  const { db, update } = useStoreOf<FilesDb>();
  const id = entry.dropbox ? entry.ref.slice('dropbox:'.length) : '';
  const [asks, setAsks] = useState(0);
  const marked = !!entry.dropbox?.missing && !asks;
  const [found, setFound] = useState<Found>({});
  useEffect(() => {
    if (!id || !hasFilesService || marked) return;
    let live = true;
    askFiles({ op: 'file', id }).then(
      (r) => live && setFound({ entry: r.entry }),
      (e) => live && setFound({ failure: e instanceof FilesFailure ? e : new FilesFailure('unavailable', String(e)) }),
    );
    return () => {
      live = false;
    };
  }, [id, marked, asks]);
  useEffect(() => {
    if (found.entry?.kind !== 'file') return;
    const seen = seenChanges([found.entry]);
    if (applyChanges(db, seen) !== db) update((d) => applyChanges(d, seen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found.entry]);
  const checkAgain = () => {
    setFound({});
    setAsks((n) => n + 1);
  };
  return id ? { ...(marked ? { failure: MARKED } : found), checkAgain } : undefined;
}

function DropboxPreview({ entry, found, onShow }: { entry: FileEntry; found: Found; onShow?: (ref: string) => void }) {
  const id = entry.ref.slice('dropbox:'.length);
  const wants = found.entry?.kind === 'file' && found.entry.thumbnail;
  const thumb = useThumbnails(wants ? [id] : [], 'large')(id);
  if (!hasFilesService) return <div className="card b-empty"><p>Dropbox files open on the live app.</p></div>;
  if (found.failure?.code === 'outside') return <Gone entry={entry} onShow={onShow} onCheckAgain={found.checkAgain} />;
  if (found.failure) return <div role="alert" className="card b-empty"><p>{found.failure.message}</p></div>;
  if (!found.entry || (wants && thumb === undefined)) return <div className="card b-empty"><p>Loading…</p></div>;
  if (thumb) return <img src={thumb} alt={entry.file.name} className="mx-auto max-h-[60vh] w-full rounded-md border bg-muted object-contain" />;
  return (
    <div className="card b-empty flex flex-col items-center gap-2">
      <FileText size={32} className="text-muted-foreground" />
      <p>{kindWords(entry.file.name, entry.file.type)}. Dropbox makes previews of images only: Open shows it in a new tab.</p>
    </div>
  );
}

/** A Dropbox file in none of the chosen folders: where it was last seen, Check again, and the file now in its place when there is one. */
function Gone({ entry, onShow, onCheckAgain }: { entry: FileEntry; onShow?: (ref: string) => void; onCheckAgain?: () => void }) {
  const facts = entry.dropbox;
  const where = facts?.path ? `It was last seen in ${folderOfPath(facts.path)}.` : '';
  return (
    <div className="space-y-3">
      <div className="card b-empty flex flex-col items-center gap-2">
        <p>{facts?.missing ? '' : 'This file isn\'t in the chosen Dropbox folders any more. '}{where} It was deleted there, or moved out of the folders BuildTrack shows. Its tags and links are kept.</p>
        {onCheckAgain && <button type="button" className="btn btn-sm" onClick={onCheckAgain}><RefreshCw size={14} /> Check again</button>}
      </div>
      {facts?.missing?.candidate && <SameFile entry={entry} candidate={facts.missing.candidate} onShow={onShow} />}
    </div>
  );
}

/**
 * "Is this the same file?": the file Dropbox now has where a missing one was last seen, with its
 * name in its folder, looked up afresh (only when it is still inside the chosen folders and still
 * fits). Yes moves every tag and link to it in one change; nothing happens without the click.
 */
function SameFile({ entry, candidate, onShow }: { entry: FileEntry; candidate: string; onShow?: (ref: string) => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  const [found, setFound] = useState<DropboxEntry | null>();
  useEffect(() => {
    let live = true;
    askFiles({ op: 'file', id: candidate }).then((r) => live && setFound(r.entry), () => live && setFound(null));
    return () => {
      live = false;
    };
  }, [candidate]);
  if (found?.kind !== 'file') return null;
  const to = refOf(found);
  if (whyNotRelink(db, entry.ref, to)) return null;
  const relink = () => {
    update((d) => relinkFile(d, entry.ref, to));
    onShow?.(to.id);
  };
  return (
    <section aria-label="Is this the same file?" className="space-y-2 rounded-md border p-3 text-sm">
      <h3 className="font-semibold">Is this the same file?</h3>
      <p>Dropbox has a file called {found.name} in {folderOfPath(found.path)}, modified {fmtDate(found.modified)}, {fileSize(found.size)}. Some apps save a file as a new one, which Dropbox treats as a different file.</p>
      <button type="button" className="btn btn-sm" onClick={relink}>Yes, move its tags and links to it</button>
    </section>
  );
}

function DropboxButtons({ entry, found }: { entry: FileEntry; found: Found }) {
  const [problem, setProblem] = useState('');
  const [blocked, setBlocked] = useState('');
  const [busy, setBusy] = useState(false);
  const id = entry.ref.slice('dropbox:'.length);
  const path = found.entry?.path ?? (found.failure?.code === 'outside' ? '' : entry.dropbox?.path ?? '');
  const open = async () => {
    setBusy(true);
    setProblem('');
    try {
      setBlocked((await openFile(id)) ?? '');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="btn" disabled={!hasFilesService || busy || found.failure?.code === 'outside'} onClick={() => void open()}><ExternalLink size={14} /> {busy ? 'Opening…' : 'Open'}</button>
      {path && <a className="btn" href={dropboxWebUrl({ kind: 'file', path })} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open in Dropbox</a>}
      {blocked && <a className="btn" href={blocked} target="_blank" rel="noreferrer">Open {entry.file.name}</a>}
      {problem && <p role="alert" className="w-full text-sm text-destructive">{problem}</p>}
    </>
  );
}
