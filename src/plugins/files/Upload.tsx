// Upload files and New folder, in Files → Dropbox → Folders while a folder is open. Files are
// chosen with Upload files or dropped anywhere on the page; each gets a row with its progress,
// Cancel, and the name Dropbox saved it under. They go one at a time (./transfer.ts) into the
// folder that was open when they were added, and keep going while the person browses elsewhere in
// Folders; when one is saved, the open folder's list is read again. Leaving Folders, or the page,
// cancels the one under way (the browser asks first).
import { useEffect, useRef, useState } from 'react';
import { FolderPlus, Upload as UploadIcon, X } from 'lucide-react';
import { Field } from '../../components/Page';
import { fileSize } from '../../files';
import { UPLOAD_DIRECT_MAX, type DropboxFile, type Folder } from '../../files-server/api';
import { nameProblem } from '../../files-server/names';
import { askFiles, FilesFailure } from './client';
import { sendFile, type Progress } from './transfer';

/** One upload's state: a row draws from it, and only the runner moves it on. */
type State =
  | { at: 'queued' }
  | ({ at: 'running' } & Progress)
  | { at: 'saved'; entry: DropboxFile; renamed: boolean }
  | { at: 'failed'; message: string }
  | { at: 'cancelled'; maybeSaved: boolean };

/** `damaged`: a copy Dropbox saved with the wrong bytes on an earlier try, still in the folder for the person to remove. */
interface Item { key: number; file: File; folder: Folder; state: State; damaged?: string }

const isFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
const reason = (e: unknown) => (e instanceof FilesFailure || e instanceof Error ? e.message : String(e));

/** `folder`: the open folder, which uploads and new folders go into (none at the top). `onChanged`: read its list again. */
export function FolderActions({ folder, onChanged }: { folder?: Folder; onChanged: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const [making, setMaking] = useState(false);
  const [note, setNote] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const running = useRef<{ key: number; abort: AbortController } | undefined>(undefined);
  const next = useRef(0);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const set = (key: number, state: State, damaged?: string) => setItems((all) => all.map((i) => (i.key === key ? { ...i, state, damaged: damaged ?? i.damaged } : i)));
  const add = (into: Folder, files: File[]) => setItems((all) => [...all, ...files.map((file) => ({ key: next.current++, file, folder: into, state: { at: 'queued' } as State }))]);
  const live = items.some((i) => i.state.at === 'queued' || i.state.at === 'running');

  // leaving cancels the upload under way; the browser asks before the page goes
  useEffect(() => () => running.current?.abort.abort(), []);
  useEffect(() => {
    if (!live) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [live]);

  // drop anywhere on the page while a folder is open
  useEffect(() => {
    if (!folder) return;
    let depth = 0;
    const enter = (e: DragEvent) => isFiles(e) && (depth++, setDragging(true));
    const leave = (e: DragEvent) => isFiles(e) && --depth <= 0 && (depth = 0, setDragging(false));
    const over = (e: DragEvent) => isFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      add(folder, Array.from(e.dataTransfer!.files));
    };
    const events = [['dragenter', enter], ['dragleave', leave], ['dragover', over], ['drop', drop]] as const;
    for (const [name, fn] of events) document.addEventListener(name, fn);
    return () => events.forEach(([name, fn]) => document.removeEventListener(name, fn));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder?.id]);

  // one upload at a time, in the order they were added
  useEffect(() => {
    if (running.current) return;
    const item = items.find((i) => i.state.at === 'queued');
    if (!item) return;
    const problem = nameProblem(item.file.name);
    if (problem) return set(item.key, { at: 'failed', message: `${problem} Rename the file and add it again.` });
    const abort = new AbortController();
    running.current = { key: item.key, abort };
    let sending = false;
    sendFile(item.file, item.folder.id, item.file.name, abort.signal, (p) => {
      sending ||= p.step === 'sending';
      set(item.key, { at: 'running', ...p });
    }).then(
      (saved) => {
        set(item.key, { at: 'saved', entry: saved.entry, renamed: saved.renamed });
        changed.current();
      },
      (e) => set(item.key, abort.signal.aborted ? { at: 'cancelled', maybeSaved: sending && item.file.size <= UPLOAD_DIRECT_MAX } : { at: 'failed', message: reason(e) }, e instanceof FilesFailure ? e.damaged : undefined),
    ).finally(() => {
      running.current = undefined;
      setItems((all) => [...all]); // wake the runner for the next one
    });
  }, [items]);

  const cancel = (i: Item) => (running.current?.key === i.key ? running.current.abort.abort() : set(i.key, { at: 'cancelled', maybeSaved: false }));
  const finished = items.filter((i) => ['saved', 'failed', 'cancelled'].includes(i.state.at));

  return (
    <section aria-label="Add to this folder" className="mt-4">
      {folder && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-sm" onClick={() => picker.current?.click()}><UploadIcon size={14} /> Upload files</button>
          <input ref={picker} type="file" multiple hidden aria-label={`Files to upload to ${folder.name}`} onChange={(e) => (add(folder, Array.from(e.target.files ?? [])), (e.target.value = ''))} />
          <button type="button" className="btn btn-sm" aria-expanded={making} onClick={() => (setMaking((m) => !m), setNote(''))}><FolderPlus size={14} /> New folder</button>
          <span className="hidden text-xs text-muted-foreground sm:inline">or drop files anywhere on this page</span>
        </div>
      )}
      {folder && making && <NewFolder key={folder.id} folder={folder} onDone={(made) => (setMaking(false), made && (setNote(made), changed.current()))} />}
      {note && !making && <p role="status" className="mt-2 text-sm text-muted-foreground">{note}</p>}
      {items.length > 0 && (
        <div className="card mt-3 p-3">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-sm font-semibold">Uploads to Dropbox</h2>
            {finished.length > 0 && <button type="button" className="btn btn-sm ml-auto" onClick={() => setItems((all) => all.filter((i) => !finished.includes(i)))}>Clear finished</button>}
          </div>
          <ul aria-label="Uploads" className="flex flex-col divide-y">
            {items.map((i) => <UploadRow key={i.key} item={i} onCancel={() => cancel(i)} onAgain={() => set(i.key, { at: 'queued' })} />)}
          </ul>
        </div>
      )}
      {folder && dragging && (
        <div aria-hidden className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4">
          <p className="rounded-lg border-2 border-dashed border-[var(--primary)] bg-background px-6 py-8 text-center text-base font-medium">Drop to upload to {folder.name}</p>
        </div>
      )}
    </section>
  );
}

function UploadRow({ item, onCancel, onAgain }: { item: Item; onCancel: () => void; onAgain: () => void }) {
  const { file, state } = item;
  const sent = state.at === 'running' && state.step === 'sending' ? state.sent : state.at === 'saved' || (state.at === 'running' && state.step === 'saving') ? file.size : 0;
  const pct = file.size ? Math.floor((sent / file.size) * 100) : state.at === 'saved' ? 100 : 0;
  const words = (() => {
    switch (state.at) {
      case 'queued': return 'Waiting';
      case 'running':
        if (state.step === 'hashing') return 'Reading the file…';
        if (state.step === 'waiting') return `Waiting ${state.seconds} s: too many requests right now`;
        if (state.step === 'saving') return 'Saving in Dropbox…';
        return `${pct}% of ${fileSize(file.size)}`;
      case 'saved': {
        const said = state.renamed ? `Saved as “${state.entry.name}”: a file called “${file.name}” was already there` : `Saved in ${item.folder.name}`;
        return item.damaged && item.damaged !== state.entry.name ? `${said}. The damaged copy “${item.damaged}” is still in ${item.folder.name}: remove it in Dropbox.` : said;
      }
      case 'failed': return state.message;
      case 'cancelled': return state.maybeSaved ? 'Cancelled. If it had already reached Dropbox, it is in the folder.' : 'Cancelled. Nothing was saved.';
    }
  })();
  const live = state.at === 'queued' || state.at === 'running';
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <span className="min-w-0 grow basis-48 break-all font-medium">{file.name}</span>
      {live && (
        <div role="progressbar" aria-label={`Uploading ${file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 w-28 overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-[var(--primary)] transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      )}
      <span role={state.at === 'failed' ? 'alert' : 'status'} className={`basis-full text-xs sm:basis-auto ${state.at === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{words}</span>
      {live && <button type="button" className="btn btn-sm" aria-label={`Cancel ${file.name}`} onClick={onCancel}><X size={14} /> Cancel</button>}
      {(state.at === 'failed' || state.at === 'cancelled') && <button type="button" className="btn btn-sm" aria-label={`Upload ${file.name} again`} onClick={onAgain}>Try again</button>}
    </li>
  );
}

/** Name a new folder inside `folder`. `onDone` says what happened when one was made or one of that name found, and nothing when cancelled. */
function NewFolder({ folder, onDone }: { folder: Folder; onDone: (made?: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const problem = name ? nameProblem(name) : undefined;
  const submit = async () => {
    if (!name || problem || busy) return;
    setBusy(true);
    try {
      const made = await askFiles({ op: 'mkdir', folder: folder.id, name });
      onDone(made.existed ? `A folder called “${made.entry.name}” is already in ${folder.name}.` : `Made the folder “${made.entry.name}” in ${folder.name}.`);
    } catch (e) {
      setFailure(reason(e));
      setBusy(false);
    }
  };
  return (
    <>
      <form
        aria-label={`New folder in ${folder.name}`}
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => (e.preventDefault(), void submit())}
        onKeyDown={(e) => e.key === 'Escape' && onDone()}
      >
        <div className="min-w-0 grow basis-56">
          <Field label="Folder name">
            <input value={name} autoFocus maxLength={255} onChange={(e) => (setName(e.target.value), setFailure(''))} />
          </Field>
        </div>
        <button type="button" className="btn" onClick={() => onDone()}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!name || !!problem || busy}>{busy ? 'Making…' : 'Make folder'}</button>
      </form>
      {problem && <p className="mt-1 text-xs text-destructive" role="status">{problem}</p>}
      {failure && <p className="mt-1 text-xs text-destructive" role="alert">{failure}</p>}
    </>
  );
}
