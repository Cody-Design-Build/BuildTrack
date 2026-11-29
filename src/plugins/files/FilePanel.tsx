// The side panel for one file: a preview, what it is, its tags, the records it's on and linked
// to (with Unlink and a finder to link another), its History, and Download. A Dropbox file is
// looked up afresh when it opens (its facts refreshed when they changed), previews as a large
// thumbnail when it is an image, and offers Open (a temporary link in a new tab) and Open in
// Dropbox instead of Download.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, FileText, Unlink } from 'lucide-react';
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
import { ANNOTATIONS, annotationPrefix, linkFiles, refOf, refreshRefs, subjectOf, unlinkFiles, untagFiles, type FileEntry, type Place } from './files';
import type { FilesDb } from './types';
import { RecordFinder, TagMenu, TagPill } from './Tagging';
import { askFiles, FilesFailure, hasFilesService } from './client';
import { dropboxWebUrl, kindWords, openFile, useThumbnails } from './dropbox';

export function FilePanel({ entry, open, onOpenChange }: { entry?: FileEntry; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 pb-[var(--tabs-h)] sm:max-w-lg sm:pb-0">
        {entry && <FileDetails key={entry.ref} entry={entry} />}
      </SheetContent>
    </Sheet>
  );
}

function FileDetails({ entry }: { entry: FileEntry }) {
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
  const folder = path && (path.slice(0, path.lastIndexOf('/')) || '/');
  return (
    <>
      <div className="space-y-1 border-b p-5 pr-12">
        <SheetTitle className="text-base break-all">{file.name}</SheetTitle>
        <SheetDescription>{entry.dropbox ? `In Dropbox${places.length ? `, on ${plural(places.length, 'record')}` : ''}.` : `On ${plural(places.length, 'record')}.`}</SheetDescription>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {dropbox ? <DropboxPreview entry={entry} found={dropbox} /> : <Preview file={file} url={url} />}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Size</dt>
          <dd>{fileSize(file.size)}</dd>
          <dt className="text-muted-foreground">Type</dt>
          <dd className="break-all">{entry.dropbox ? kindWords(file.name, file.type) : file.type || 'Unknown'}</dd>
          <dt className="text-muted-foreground">{entry.dropbox ? 'Modified' : 'Added'}</dt>
          <dd>{file.uploaded ? fmtDate(file.uploaded) : 'Unknown'}</dd>
          {folder && (
            <>
              <dt className="text-muted-foreground">Folder</dt>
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

/** What the Files service says about a Dropbox file now: its entry, or why not (`outside` when it has left the chosen folders). */
type Found = { entry?: DropboxEntry; failure?: FilesFailure };

/** A Dropbox file looked up when its panel opens, refreshing its FileRef when Dropbox's facts changed; undefined for a stored file. */
function useDropboxFile(entry: FileEntry): Found | undefined {
  const { db, update } = useStoreOf<FilesDb>();
  const id = entry.dropbox ? entry.ref.slice('dropbox:'.length) : '';
  const [found, setFound] = useState<Found>({});
  useEffect(() => {
    if (!id || !hasFilesService) return;
    let live = true;
    askFiles({ op: 'file', id }).then(
      (r) => live && setFound({ entry: r.entry }),
      (e) => live && setFound({ failure: e instanceof FilesFailure ? e : new FilesFailure('unavailable', String(e)) }),
    );
    return () => {
      live = false;
    };
  }, [id]);
  useEffect(() => {
    if (found.entry?.kind !== 'file') return;
    const seen = [refOf(found.entry)];
    if (refreshRefs(db, seen) !== db) update((d) => refreshRefs(d, seen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found.entry]);
  return id ? found : undefined;
}

function DropboxPreview({ entry, found }: { entry: FileEntry; found: Found }) {
  const id = entry.ref.slice('dropbox:'.length);
  const wants = found.entry?.kind === 'file' && found.entry.thumbnail;
  const thumb = useThumbnails(wants ? [id] : [], 'large')(id);
  if (!hasFilesService) return <div className="card b-empty"><p>Dropbox files open on the live app.</p></div>;
  if (found.failure?.code === 'outside') return <div className="card b-empty"><p>This file isn't in the chosen Dropbox folders any more. It was last seen at {entry.dropbox?.path || 'an unknown place'}.</p></div>;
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

function DropboxButtons({ entry, found }: { entry: FileEntry; found: Found }) {
  const [problem, setProblem] = useState('');
  const [blocked, setBlocked] = useState('');
  const [busy, setBusy] = useState(false);
  const id = entry.ref.slice('dropbox:'.length);
  const path = found.entry?.path ?? entry.dropbox?.path ?? '';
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
