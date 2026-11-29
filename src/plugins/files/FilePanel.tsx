// The side panel for one file: a preview, what it is, the records it's on, and Download.
import { Link } from 'react-router-dom';
import { Download, FileText } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useFileUrl } from '../../components/Attachments';
import { useLookups } from '../../lookups';
import { MISSING_FILE, fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import type { StoredFile } from '../../data';
import type { FileUse } from '../sdk';

export function FilePanel({ file, uses, open, onOpenChange }: { file?: StoredFile; uses: FileUse[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 pb-[var(--tabs-h)] sm:max-w-lg sm:pb-0">
        {file && <FileDetails key={file.fileId} file={file} uses={uses} />}
      </SheetContent>
    </Sheet>
  );
}

function FileDetails({ file, uses }: { file: StoredFile; uses: FileUse[] }) {
  const url = useFileUrl(file.fileId);
  const L = useLookups();
  const ready = url !== '' && url !== 'missing';
  return (
    <>
      <div className="space-y-1 border-b p-5 pr-12">
        <SheetTitle className="text-base break-all">{file.name}</SheetTitle>
        <SheetDescription>Attached to {plural(uses.length, 'record')}.</SheetDescription>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <Preview file={file} url={url} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Size</dt>
          <dd>{fileSize(file.size)}</dd>
          <dt className="text-muted-foreground">Type</dt>
          <dd className="break-all">{file.type || 'Unknown'}</dd>
          <dt className="text-muted-foreground">Added</dt>
          <dd>{fmtDate(file.uploaded)}</dd>
        </dl>
        <section>
          <h3 className="mb-1.5 text-sm font-semibold">Used on</h3>
          <ul className="flex flex-col gap-1.5 text-sm">
            {uses.map((u) => (
              <li key={`${u.record.collection}:${u.record.id}`}>
                <Link to={u.href} className="font-medium text-primary hover:underline">{u.label}</Link>
                <div className="text-xs text-muted-foreground">{[u.kind, u.jobId && L.job.get(u.jobId)?.name].filter(Boolean).join(' · ')}</div>
              </li>
            ))}
          </ul>
        </section>
        {ready ? (
          <a className="btn" href={url} download={file.name}><Download size={14} /> Download</a>
        ) : (
          <button type="button" className="btn" disabled><Download size={14} /> Download</button>
        )}
      </div>
    </>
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
