// Files on a record (a signed copy, a bill's attachments…): storing them, showing them, and a
// list to add, open and remove them.
// An upload's bytes live in the file store (src/files.ts: the team's bucket, cached in this
// browser); the record keeps StoredFile entries. A plugin can offer files from elsewhere beside
// Attach files (`attachmentSources`: Files links Dropbox files); those stay where they are, and
// the source opens them. A plugin can also take new attachments instead of the store
// (`uploadTarget`: Files sends them to the job's Dropbox folder); a file it doesn't take is stored
// as before (./attach.ts).
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, FileText, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import { isLinked, type StoredFile } from '../data';
import { MAX_FILE_BYTES, MISSING_FILE, fileSize, getFile, putFile } from '../files';
import { fmtDate, localIso, uid } from '../model';
import { useStore } from '../store';
import { activePlugins, uploadTarget, useSlot } from '../plugins/registry';
import type { UploadPlace } from '../plugins/sdk';
import { attachFile, withAdded, withoutOne, type Attached } from './attach';

const tooBig = (file: File) => `${file.name} is ${fileSize(file.size)}. The limit is ${fileSize(MAX_FILE_BYTES)}.`;

/** Saves an uploaded file to the browser's file store and describes it for the data. */
export async function storeUpload(file: File): Promise<StoredFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error(tooBig(file));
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

/** The buttons beside Attach files that add files from elsewhere (Link from Files), from the plugins that are on. */
function AttachFrom({ onPick }: { onPick: (files: StoredFile[]) => void }) {
  return useSlot('attachmentSources').map(({ id, component: Offer }) => <Offer key={id} onPick={onPick} />);
}

/** Where a linked file is kept ('Dropbox'), from its source; '' for an upload. */
export function useLinkedSource(fileId = ''): string {
  const source = useSlot('attachmentSources').find((s) => fileId.startsWith(s.prefix));
  return isLinked(fileId) ? (source?.label ?? 'another place') : '';
}

/** A change to a record's attachments, applied to them as they are when it is saved (inside `update()`). */
export type AttachmentsChange = (current: StoredFile[]) => StoredFile[];

/**
 * `onChange` gets a change to apply to the record's attachments as they are then, not a new list:
 * an upload can take a while, and a removal, a link or another person's save made meanwhile must
 * stay. `place`: the record these files are on and its job, so a plugin can send new ones elsewhere
 * (Files: the job's Dropbox folder). Without it, files are stored in BuildTrack.
 */
export function Attachments({ files, onChange, place, hint = 'PDFs, photos or any other file, up to 25 MB each.' }: { files: StoredFile[]; onChange: (change: AttachmentsChange) => void; place?: UploadPlace; hint?: string }) {
  const { db } = useStore();
  const latest = useRef(files);
  latest.current = files;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [notes, setNotes] = useState<NonNullable<Attached['note']>[]>([]);
  // a file on its way to Dropbox isn't on the record until it arrives: the browser asks before the page goes
  useEffect(() => {
    if (!busy) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [busy]);
  const add = async (list: FileList) => {
    const chosen = Array.from(list); // before anything waits: the input is cleared once this returns
    setBusy(true);
    setNotes([]);
    const target = place ? await uploadTarget(db, place).catch(() => undefined) : undefined;
    const added: StoredFile[] = [];
    const said: NonNullable<Attached['note']>[] = [];
    const has = (id: string) => latest.current.some((f) => f.fileId === id) || added.some((f) => f.fileId === id);
    for (const file of chosen) {
      try {
        if (file.size > MAX_FILE_BYTES) throw new Error(tooBig(file));
        const got = await attachFile(file, target, storeUpload, setStatus, has);
        if (!got.duplicate) added.push(got.file);
        if (got.note) said.push(got.note);
      } catch (e) {
        said.push({ text: e instanceof Error ? e.message : `Couldn't save ${file.name}.`, problem: true });
      }
    }
    if (added.length) onChange((current) => withAdded(current, added));
    setNotes(said);
    setStatus('');
    setBusy(false);
  };
  const link = (picked: StoredFile[]) => {
    const already = picked.filter((p) => files.some((f) => f.fileId === p.fileId));
    setNotes(already.map((f) => ({ text: `${f.name} is already attached.` })));
    if (already.length < picked.length) onChange((current) => withAdded(current, picked));
  };
  const remove = (f: StoredFile, at: number) => {
    if (!window.confirm(`Remove ${f.name}?`)) return;
    onChange((current) => withoutOne(current, at, f.fileId));
  };
  return (
    <div>
      {files.length === 0 && <p className="text-sm text-muted-foreground">No files attached.</p>}
      <ul className="flex flex-col gap-1">
        {files.map((f, i) => <AttachedFile key={`${i}:${f.fileId}`} file={f} onRemove={() => remove(f, i)} />)}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) add(e.target.files); e.target.value = ''; }} />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}><Paperclip size={14} /> {busy ? 'Saving…' : 'Attach files'}</button>
        <AttachFrom onPick={link} />
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      {busy && status && <p role="status" className="mt-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{status}</p>}
      {notes.map((n, i) => <p key={i} role={n.problem ? 'alert' : 'status'} className={`mt-2 text-sm [overflow-wrap:anywhere] ${n.problem ? 'text-destructive' : 'text-muted-foreground'}`}>{n.text}</p>)}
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
