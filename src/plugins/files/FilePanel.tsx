// The side panel for one stored file: a preview, what it is, its tags, the records it's on and
// linked to (with Unlink and a finder to link another), its History, and Download.
import { Link } from 'react-router-dom';
import { Download, FileText, Unlink } from 'lucide-react';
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
import { ANNOTATIONS, annotationPrefix, linkFiles, subjectOf, unlinkFiles, untagFiles, type FileEntry, type Place } from './files';
import type { FilesDb } from './types';
import { RecordFinder, TagMenu, TagPill } from './Tagging';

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
  const url = useFileUrl(file.fileId);
  const subject = subjectOf(entry);
  const ready = url !== '' && url !== 'missing';
  const held = places.filter((p) => !p.link);
  const linked = places.filter((p) => p.link);
  return (
    <>
      <div className="space-y-1 border-b p-5 pr-12">
        <SheetTitle className="text-base break-all">{file.name}</SheetTitle>
        <SheetDescription>On {plural(places.length, 'record')}.</SheetDescription>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <Preview file={file} url={url} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Size</dt>
          <dd>{fileSize(file.size)}</dd>
          <dt className="text-muted-foreground">Type</dt>
          <dd className="break-all">{file.type || 'Unknown'}</dd>
          <dt className="text-muted-foreground">Added</dt>
          <dd>{file.uploaded ? fmtDate(file.uploaded) : 'Unknown'}</dd>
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
          {ready ? (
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
