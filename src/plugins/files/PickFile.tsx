// Link from Files: the button beside Attach files (Files' attachment source) and its picker over
// the chosen Dropbox folders: browse them, search them, choose files. The record keeps each as a
// StoredFile whose id is the Dropbox file's ('dropbox:id:…', linkedFile), so nothing is copied, and
// opening one asks the Files service for a temporary link, which only a file still inside the
// chosen folders gets.
import { useEffect, useState } from 'react';
import { ChevronRight, FolderOpen } from 'lucide-react';
import { Modal } from '../../components/Page';
import { SearchInput } from '../../components/Detail';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import type { StoredFile } from '../../data';
import type { DropboxEntry, DropboxFile, Folder } from '../../files-server/api';
import type { AttachmentSource } from '../sdk';
import { askFiles, FilesFailure, hasFilesService, useListing, useSearch } from './client';
import { Thumb, useThumbnails } from './dropbox';
import { linkedFile } from './files';

const PREFIX = 'dropbox:';
const isFile = (e: DropboxEntry): e is DropboxFile => e.kind === 'file';

/** How long one answer to "is Dropbox connected?" serves every Link from Files button. */
const STATUS_FOR = 60_000;
let asked: { at: number; usable: Promise<boolean> } | undefined;

/** Whether Dropbox is connected and the connection works (or only had passing trouble): asked once a minute at most. */
function dropboxUsable(): Promise<boolean> {
  if (!asked || Date.now() - asked.at > STATUS_FOR) {
    const usable = askFiles({ op: 'status' }).then((s) => s.configured && !!s.connection && (!s.problem || s.problem.fix === 'retry'), () => false);
    asked = { at: Date.now(), usable };
  }
  return asked.usable;
}

/** Link from Files. On the live app it shows only while Dropbox is connected; where there is no Files service it says where Dropbox works. */
function LinkFromFiles({ multiple, onPick }: { multiple: boolean; onPick: (files: StoredFile[]) => void }) {
  const [usable, setUsable] = useState(!hasFilesService);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!hasFilesService) return;
    let live = true;
    void dropboxUsable().then((u) => live && setUsable(u));
    return () => {
      live = false;
    };
  }, []);
  if (!usable) return null;
  const title = multiple ? 'Link files from Dropbox' : 'Link a file from Dropbox';
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}><FolderOpen size={14} /> Link from Files</button>
      {open && (
        <Modal title={title} wide onClose={() => setOpen(false)}>
          {hasFilesService ? (
            <Picker multiple={multiple} onPick={(files) => (onPick(files.map(linkedFile)), setOpen(false))} />
          ) : (
            <p className="text-sm text-muted-foreground">Connect Dropbox on the live app. Files linked from it stay in Dropbox, and BuildTrack keeps no copy.</p>
          )}
        </Modal>
      )}
    </>
  );
}

/** The chosen folders, a breadcrumb, folders and files, and search; files chosen here (from any folder) are linked together. */
function Picker({ multiple, onPick }: { multiple: boolean; onPick: (files: DropboxFile[]) => void }) {
  const [trail, setTrail] = useState<Folder[]>([]);
  const at = trail[trail.length - 1];
  const [q, setQ] = useState('');
  const [tries, setTries] = useState(0);
  const [chosen, setChosen] = useState<DropboxFile[]>([]);
  const listing = useListing(at?.id ?? '', tries);
  const query = q.trim();
  const found = useSearch(query);
  const searching = query.length >= 2;
  const now = searching ? found : listing;
  const items = now?.reply?.entries ?? [];
  const folders = items.filter((e) => e.kind === 'folder');
  const files = items.filter(isFile);
  const thumb = useThumbnails(files.filter((f) => f.thumbnail).map((f) => f.id), 'small');
  const go = (to: Folder[]) => (setQ(''), setTrail(to));
  const choose = (f: DropboxFile, on: boolean) => setChosen((c) => (!on ? c.filter((x) => x.id !== f.id) : multiple ? [...c, f] : [f]));
  const roots = !searching && !at ? (listing?.reply?.roots ?? []) : [];

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Linked files stay in Dropbox, and BuildTrack keeps no copy. They open from Dropbox while they are in the chosen folders.</p>
      <SearchInput compact value={q} onChange={setQ} placeholder="Search Dropbox" className="[&_input]:w-full" />
      {!searching && (
        <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
          <button type="button" className="btn btn-sm" aria-current={trail.length === 0 ? 'page' : undefined} onClick={() => go([])}>Dropbox</button>
          {trail.map((f, i) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight size={14} className="text-muted-foreground" />
              <button type="button" className="btn btn-sm" aria-current={i === trail.length - 1 ? 'page' : undefined} onClick={() => go(trail.slice(0, i + 1))}>{f.name}</button>
            </span>
          ))}
        </nav>
      )}
      {!now?.reply && !now?.failure && <p role="status" className="text-sm text-muted-foreground">{searching ? `Searching Dropbox for “${query}”…` : 'Loading from Dropbox…'}</p>}
      {now?.failure && (
        <div role="alert" className="space-y-2 text-sm">
          <p>{now.failure.message}</p>
          {now.failure.code === 'outside' ? (
            <button type="button" className="btn btn-sm" onClick={() => go([])}>Back to the chosen folders</button>
          ) : (
            !searching && <button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>Try again</button>
          )}
        </div>
      )}
      {listing?.reply && !searching && !at && !roots.length && <p className="text-sm text-muted-foreground">No Dropbox folders are chosen yet. An owner or admin chooses them in Settings → Files.</p>}
      {now?.reply && (searching || at) && !items.length && <p className="text-sm text-muted-foreground">{searching ? `Nothing in the chosen folders matches “${query}”.` : 'This folder is empty.'}</p>}
      {(roots.length > 0 || folders.length > 0 || files.length > 0) && (
        <ul aria-label="Dropbox files" className="flex max-h-[50vh] flex-col overflow-y-auto rounded-md border p-1 [contain:inline-size]">
          {roots.map((r) => (
            <li key={r.kind}>
              <button type="button" disabled={!r.reachable} aria-label={r.folder.name} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60" onClick={() => go([r.folder])}>
                <Thumb kind="folder" />
                <span className="min-w-0 grow truncate font-medium">{r.folder.name}</span>
                <span className="shrink-0 truncate text-xs text-muted-foreground">{r.reachable ? r.folder.path : "Can't be reached"}</span>
              </button>
            </li>
          ))}
          {folders.map((f) => (
            <li key={f.id}>
              <button type="button" aria-label={f.name} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => go(searching ? [{ id: f.id, name: f.name, path: f.path }] : [...trail, { id: f.id, name: f.name, path: f.path }])}>
                <Thumb kind="folder" />
                <span className="min-w-0 grow">
                  <span className="block truncate font-medium">{f.name}</span>
                  {searching && <span className="block truncate text-xs text-muted-foreground">{parentOf(f.path)}</span>}
                </span>
              </button>
            </li>
          ))}
          {files.map((f) => (
            <li key={f.id}>
              <label className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
                <input type={multiple ? 'checkbox' : 'radio'} name="dropbox-file" checked={chosen.some((x) => x.id === f.id)} onChange={(e) => choose(f, e.target.checked)} aria-label={`Choose ${f.name}`} />
                <Thumb kind="file" type={linkedFile(f).type} src={thumb(f.id)} />
                <span className="min-w-0 grow">
                  <span className="block truncate font-medium">{f.name}</span>
                  {searching && <span className="block truncate text-xs text-muted-foreground">{parentOf(f.path)}</span>}
                </span>
                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{fileSize(f.size)} · {fmtDate(f.modified)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="row-end items-center gap-3">
        {chosen.length > 0 && <span className="min-w-0 truncate text-sm text-muted-foreground">{multiple ? plural(chosen.length, 'file') + ' chosen' : chosen[0].name}</span>}
        <button type="button" className="btn primary" disabled={!chosen.length} onClick={() => onPick(chosen)}>
          {chosen.length > 1 ? `Link ${chosen.length} files` : 'Link file'}
        </button>
      </div>
    </div>
  );
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

/** A temporary link to a linked file, from the Files service, which gives one only while the file is inside the chosen folders. */
async function linkedUrl(f: StoredFile): Promise<string> {
  if (!hasFilesService) throw new Error(`${f.name} is in Dropbox. Dropbox files open on the live app.`);
  try {
    return (await askFiles({ op: 'link', id: f.fileId.slice(PREFIX.length) })).url;
  } catch (e) {
    if (e instanceof FilesFailure && e.code === 'outside') throw new Error(`${f.name} isn't in the chosen Dropbox folders any more. It may have been moved out of them or deleted in Dropbox.`);
    throw new Error(`Couldn't open ${f.name}. ${e instanceof Error ? e.message : String(e)}`);
  }
}

export const dropboxSource: AttachmentSource = { id: 'dropbox', order: 10, prefix: PREFIX, label: 'Dropbox', component: LinkFromFiles, url: linkedUrl };
