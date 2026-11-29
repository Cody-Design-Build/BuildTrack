// Files on a record (a signed copy, a bill's attachments…): storing them, showing them, and a
// list to add, open and remove them.
// An upload's bytes live in the file store (src/files.ts: the team's bucket, cached in this
// browser); the record keeps StoredFile entries. A plugin can offer files from elsewhere beside
// Attach files (`attachmentSources`: Files links Dropbox files); those stay where they are, and
// the source opens them.
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, FileText, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import { isLinked, type StoredFile } from '../data';
import { MAX_FILE_BYTES, MISSING_FILE, fileSize, getFile, putFile } from '../files';
import { fmtDate, localIso, uid } from '../model';
import { activePlugins, useSlot } from '../plugins/registry';

/** Saves an uploaded file to the browser's file store and describes it for the data. */
export async function storeUpload(file: File): Promise<StoredFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error(`That file is ${fileSize(file.size)}. The limit is ${fileSize(MAX_FILE_BYTES)}.`);
  const fileId = uid('f');
  await putFile(fileId, file);
  return { fileId, name: file.name, type: file.type || 'application/octet-stream', size: file.size, uploaded: localIso() };
}

/** A temporary address for a stored file, or 'missing' if it can't be found. */
export function useFileUrl(fileId?: string): string | 'missing' | '' {
  const [url, setUrl] = useState<string>('');
  useEffect(() => {
    if (!fileId) return setUrl('');
    let live = true;
    let made = '';
    getFile(fileId)
      .then((blob) => {
        if (!live) return;
        if (!blob) return setUrl('missing');
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => live && setUrl('missing'));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [fileId]);
  return url;
}

/** The source a linked file comes from, while its plugin is on. */
const sourceOf = (f: StoredFile) => activePlugins().flatMap((p) => p.attachmentSources ?? []).find((s) => f.fileId.startsWith(s.prefix));

/** Opens a linked file from its source: a short-lived address in a new tab, or why it can't open. */
async function openLinked(f: StoredFile) {
  const source = sourceOf(f);
  if (!source) return window.alert(`${f.name} is kept outside BuildTrack, and the plugin that opens it is turned off.`);
  const tab = window.open('', '_blank');
  try {
    const url = await source.url(f);
    if (!tab) return window.alert(`The browser blocked the new tab. Allow pop-ups for BuildTrack, then open ${f.name} again.`);
    tab.opener = null;
    tab.location.href = url;
  } catch (e) {
    tab?.close();
    window.alert(e instanceof Error ? e.message : String(e));
  }
}

/** Opens a file on a record in a new tab: an upload from the file store, a linked file from its source. */
export async function openFile(f: StoredFile) {
  if (isLinked(f.fileId)) return openLinked(f);
  const tab = window.open('', '_blank'); // open synchronously so the browser doesn't block it
  const blob = await getFile(f.fileId).catch(() => undefined);
  if (!blob) {
    tab?.close();
    window.alert(`${f.name} ${MISSING_FILE}`);
    return;
  }
  const url = URL.createObjectURL(blob);
  if (tab) tab.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The buttons beside an upload control that add files from elsewhere (Link from Files), from the plugins that are on. */
export function AttachFrom({ multiple, onPick }: { multiple: boolean; onPick: (files: StoredFile[]) => void }) {
  return useSlot('attachmentSources').map(({ id, component: Offer }) => <Offer key={id} multiple={multiple} onPick={onPick} />);
}

/** Where a linked file is kept ('Dropbox'), from its source; '' for an upload. */
export function useLinkedSource(fileId = ''): string {
  const source = useSlot('attachmentSources').find((s) => fileId.startsWith(s.prefix));
  return isLinked(fileId) ? (source?.label ?? 'another place') : '';
}

export function Attachments({ files, onChange, hint = 'PDFs, photos or any other file, up to 25 MB each.' }: { files: StoredFile[]; onChange: (next: StoredFile[]) => void; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const add = async (list: FileList) => {
    setBusy(true);
    setError('');
    const added: StoredFile[] = [];
    for (const file of Array.from(list)) {
      try {
        added.push(await storeUpload(file));
      } catch (e) {
        setError(e instanceof Error ? e.message : `Couldn't save ${file.name}.`);
      }
    }
    if (added.length) onChange([...files, ...added]);
    setBusy(false);
  };
  const link = (picked: StoredFile[]) => {
    const fresh = picked.filter((p) => !files.some((f) => f.fileId === p.fileId));
    if (fresh.length) onChange([...files, ...fresh]);
  };
  const remove = (f: StoredFile) => {
    if (!window.confirm(`Remove ${f.name}?`)) return;
    onChange(files.filter((x) => x.fileId !== f.fileId));
  };
  return (
    <div>
      {files.length === 0 && <p className="text-sm text-muted-foreground">No files attached.</p>}
      <ul className="flex flex-col gap-1">
        {files.map((f) => <AttachedFile key={f.fileId} file={f} onRemove={() => remove(f)} />)}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) add(e.target.files); e.target.value = ''; }} />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}><Paperclip size={14} /> {busy ? 'Saving…' : 'Attach files'}</button>
        <AttachFrom multiple onPick={link} />
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}

function AttachedFile({ file: f, onRemove }: { file: StoredFile; onRemove: () => void }) {
  const Icon = f.type.startsWith('image/') ? ImageIcon : FileText;
  const from = useLinkedSource(f.fileId);
  return (
    <li className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <button type="button" className="min-w-0 truncate text-left font-medium text-primary hover:underline" onClick={() => openFile(f)} title="Open in a new tab">
        {f.name}
      </button>
      <span className="whitespace-nowrap text-xs text-muted-foreground">{from && `In ${from} · `}{fileSize(f.size)} · {fmtDate(f.uploaded)}</span>
      <span className="grow" />
      <button type="button" className="icon-btn" title="Open" aria-label={`Open ${f.name}`} onClick={() => openFile(f)}><ExternalLink size={14} /></button>
      <button type="button" className="icon-btn" title="Remove" aria-label={`Remove ${f.name}`} onClick={onRemove}><Trash2 size={14} /></button>
    </li>
  );
}
