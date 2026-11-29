// Files → Dropbox → Folders: the chosen Dropbox folders, browsed by id with a breadcrumb; folders,
// then files with thumbnails, size and date, each with Open in Dropbox; search across the chosen
// folders; files chosen to tag or link like stored ones; and the side panel. Everything comes from
// the Files service, which shows only what is inside the chosen folders. A job's Files tab shows
// the same view starting at the job's folder (`home`).
import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { useStoreOf } from '../../store';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import type { DropboxEntry, DropboxFile, Folder, ListReply } from '../../files-server/api';
import type { FilesFailure } from './client';
import { Link } from 'react-router-dom';
import { stopWarming, useFilesAdmin, useListing, useSearch, warmListing } from './client';
import { applyChanges, dropboxEntry, seenChanges, type FileEntry } from './files';
import { useFileEntries } from './useFileEntries';
import type { FilesDb } from './types';
import { FilePanel } from './FilePanel';
import { ChosenFiles, TagPill } from './Tagging';
import { dropboxWebUrl, Thumb, useThumbnails } from './dropbox';
import { FolderActions } from './Upload';

/** Rows drawn per group until Show all. */
const GROUP_ROWS = 50;
const isFile = (e: DropboxEntry): e is DropboxFile => e.kind === 'file';
/** Dropbox's own id of a listed file ('id:…'). */
const dropboxId = (e: FileEntry) => e.ref.slice('dropbox:'.length);

/**
 * `account` names the Dropbox account in the notice for a folder it can't reach; `clearSearch`
 * empties the page's search box. `home`: start at this folder instead of the chosen ones, and go no
 * higher; its listing, or why it failed, goes to `onHome`, which shows a failure there itself.
 */
export function FoldersView({ q, account, clearSearch, home, onHome }: { q: string; account: string; clearSearch: () => void; home?: Folder; onHome?: (l: { reply?: ListReply; failure?: FilesFailure }) => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  const admin = useFilesAdmin();
  const { entries } = useFileEntries();
  const annotated = useMemo(() => new Map(entries.filter((e) => e.dropbox).map((e) => [e.ref, e])), [entries]);
  const [trail, setTrail] = useState<Folder[]>([]);
  const at = trail[trail.length - 1] ?? home;
  const atHome = !!home && !trail.length;
  const [tries, setTries] = useState(0);
  const listing = useListing(at?.id ?? '', tries);
  useEffect(() => {
    if (atHome && listing && (listing.reply || listing.failure)) onHome?.(listing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing]);
  const query = q.trim();
  const found = useSearch(query);
  const [chosen, setChosen] = useState<string[]>([]);
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState<string[]>([]);

  useEffect(() => {
    setChosen([]);
    setWhole([]);
  }, [at?.id, tries]);

  const searching = query.length >= 2;
  const now = searching ? found : listing;
  const items = now?.reply?.entries ?? [];
  const folders = items.filter((e) => e.kind === 'folder');
  const files = useMemo(() => items.filter(isFile).map((f) => dropboxEntry(annotated, f)), [items, annotated]);

  // the facts of tagged and linked files, refreshed when they are shown
  useEffect(() => {
    const seen = seenChanges(items.filter(isFile));
    if (seen.length && applyChanges(db, seen) !== db) update((d) => applyChanges(d, seen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now?.reply]);

  const fileRows = whole.includes('files') ? files : files.slice(0, GROUP_ROWS);
  const canThumb = new Set(items.flatMap((i) => (isFile(i) && i.thumbnail ? [i.id] : [])));
  const thumb = useThumbnails(fileRows.map(dropboxId).filter((id) => canThumb.has(id)), 'small');
  const selected = files.filter((e) => chosen.includes(e.ref));
  const panel = files.find((e) => e.ref === shown) ?? annotated.get(shown);
  const go = (to: Folder[]) => {
    clearSearch();
    setTrail(to);
  };
  const choose = (ref: string, on: boolean) => setChosen((c) => (on ? [...c, ref] : c.filter((x) => x !== ref)));

  return (
    <>
      {!searching && (
        <nav aria-label="Folder path" className="mt-4 flex flex-wrap items-center gap-1 text-sm">
          <button type="button" className="btn btn-sm" aria-current={trail.length === 0 ? 'page' : undefined} onClick={() => go([])}>{home ? home.name : 'Dropbox'}</button>
          {trail.map((f, i) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight size={14} className="text-muted-foreground" />
              <button type="button" className="btn btn-sm" aria-current={i === trail.length - 1 ? 'page' : undefined} onClick={() => go(trail.slice(0, i + 1))}>{f.name}</button>
            </span>
          ))}
        </nav>
      )}
      {!home && listing?.reply?.roots.filter((r) => !r.reachable).map((r) => (
        <div key={r.kind} role="alert" className="mt-4 space-y-1 rounded-md border border-[var(--warning)] p-3 text-sm">
          <p>{r.folder.name} can no longer be reached by {account || 'the connected Dropbox account'}. {listing.reply!.roots.some((x) => x.reachable) ? 'The other folders still show.' : ''}</p>
          {admin ? <Link className="text-primary hover:underline" to="/settings?section=files">Choose another folder in Settings → Files</Link> : <p className="text-muted-foreground">An owner or admin can choose another folder in Settings → Files.</p>}
        </div>
      ))}
      <FolderActions folder={searching ? undefined : at} onChanged={() => setTries((n) => n + 1)} />
      {selected.length > 0 && <ChosenFiles files={selected} onClear={() => setChosen([])} />}

      {!now?.reply && !now?.failure && <p role="status" className="mt-4 text-sm text-muted-foreground">{searching ? `Searching Dropbox for “${query}”…` : 'Loading from Dropbox…'}</p>}
      {now?.failure && !(atHome && !searching) && (
        <div role="alert" className="card mt-4 space-y-2 p-4 text-sm">
          <p>{now.failure.message}</p>
          {now.failure.code !== 'outside' && !searching && <button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>Try again</button>}
          {now.failure.code === 'outside' && <button type="button" className="btn btn-sm" onClick={() => go([])}>{home ? `Back to ${home.name}` : 'Back to the chosen folders'}</button>}
        </div>
      )}

      {!searching && listing?.reply && !at && <ChosenFolders reply={listing.reply} account={account} onOpen={(f) => go([f])} />}

      {now?.reply && (searching || at) && (
        <>
          {searching && (
            <p className="mt-4 text-sm text-muted-foreground" role="status">
              {items.length ? `${plural(items.length, 'match', 'matches')} in the chosen folders${found?.reply?.more ? ', the first ones Dropbox found' : ''}` : `Nothing in the chosen folders matches “${query}”.`}
            </p>
          )}
          {!searching && !items.length && <div className="card b-empty mt-4"><p>This folder is empty.</p></div>}
          {folders.length > 0 && (
            <Group id="folders" label="Folders" count={folders.length} whole={whole} onWhole={setWhole}>
              {(whole.includes('folders') ? folders : folders.slice(0, GROUP_ROWS)).map((f) => (
                <tr key={f.id}>
                  <td />
                  <td className="bt-wrap">
                    <button type="button" className="inline-flex max-w-full items-center gap-2 text-left font-medium text-primary hover:underline" onPointerEnter={() => warmListing({ op: 'list', folder: f.id })} onPointerLeave={stopWarming} onFocus={() => warmListing({ op: 'list', folder: f.id })} onClick={() => go(searching ? [{ id: f.id, name: f.name, path: f.path }] : [...trail, { id: f.id, name: f.name, path: f.path }])}>
                      <Thumb kind="folder" />
                      <span className="min-w-0 break-all">{f.name}</span>
                    </button>
                    {searching && <div className="text-xs text-muted-foreground break-all">{parentOf(f.path)}</div>}
                  </td>
                  <td /><td /><td />
                  <td><OpenInDropbox item={f} /></td>
                </tr>
              ))}
            </Group>
          )}
          {files.length > 0 && (
            <Group id="files" label="Files" count={files.length} whole={whole} onWhole={setWhole}>
              {fileRows.map((e) => (
                <tr key={e.ref}>
                  <td><input type="checkbox" checked={chosen.includes(e.ref)} onChange={(ev) => choose(e.ref, ev.target.checked)} aria-label={`Choose ${e.file.name}`} /></td>
                  <td className="bt-wrap">
                    <button type="button" className="inline-flex max-w-full items-center gap-2 text-left font-medium text-primary hover:underline" onClick={() => (setShown(e.ref), setOpen(true))}>
                      <Thumb kind="file" type={e.file.type} src={thumb(dropboxId(e))} />
                      <span className="min-w-0 break-all">{e.file.name}</span>
                    </button>
                    {searching && <div className="text-xs text-muted-foreground break-all">{parentOf(e.dropbox!.path)}</div>}
                  </td>
                  <td><span className="flex max-w-[8rem] flex-wrap gap-1">{e.tags.map((t) => <TagPill key={t.id} tag={t} />)}</span></td>
                  <td className="num whitespace-nowrap">{fileSize(e.file.size)}</td>
                  <td className="whitespace-nowrap">{e.file.uploaded ? fmtDate(e.file.uploaded) : ''}</td>
                  <td><OpenInDropbox item={{ kind: 'file', name: e.file.name, path: e.dropbox!.path }} /></td>
                </tr>
              ))}
            </Group>
          )}
        </>
      )}
      <FilePanel entry={panel} open={open && !!panel} onOpenChange={setOpen} onShow={setShown} />
    </>
  );
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

function OpenInDropbox({ item }: { item: { kind: 'file' | 'folder'; name: string; path: string } }) {
  return (
    <a className="btn btn-sm" href={dropboxWebUrl(item)} target="_blank" rel="noreferrer" aria-label={`Open ${item.name} in Dropbox`} title="Open in Dropbox">
      <ExternalLink size={14} />
    </a>
  );
}

/** The top: the folders an owner or admin chose, each to open, or why it can't be. */
function ChosenFolders({ reply, account, onOpen }: { reply: ListReply; account: string; onOpen: (f: Folder) => void }) {
  if (!reply.roots.length) return <div className="card b-empty mt-4"><p>No Dropbox folders are chosen yet. An owner or admin chooses them in Settings → Files.</p></div>;
  return (
    <ul aria-label="Chosen folders" className="card mt-4 flex flex-col divide-y">
      {reply.roots.map((r) => (
        <li key={r.kind} className="flex items-center gap-3 px-4 py-2.5">
          <Thumb kind="folder" />
          <div className="min-w-0 grow">
            {r.reachable ? (
              <button type="button" className="font-medium text-primary hover:underline" onPointerEnter={() => warmListing({ op: 'list', folder: r.folder.id })} onPointerLeave={stopWarming} onClick={() => onOpen(r.folder)}>{r.folder.name}</button>
            ) : (
              <span className="font-medium">{r.folder.name}</span>
            )}
            <div className="text-xs text-muted-foreground break-all">{r.reachable ? r.folder.path : `Can no longer be reached by ${account || 'the connected account'}`}</div>
          </div>
          <span className="text-xs text-muted-foreground">{r.kind[0].toUpperCase() + r.kind.slice(1)}</span>
          {r.reachable && <OpenInDropbox item={{ kind: 'folder', name: r.folder.name, path: r.folder.path }} />}
        </li>
      ))}
    </ul>
  );
}

function Group({ id, label, count, whole, onWhole, children }: { id: string; label: string; count: number; whole: string[]; onWhole: (w: string[]) => void; children: React.ReactNode }) {
  return (
    <section aria-label={label}>
      <div className="toolbar b-toolbar mt-6">
        <h2 className="text-base font-semibold">{label}</h2>
        <span className="muted small-text">{count}</span>
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table table-fixed">
          <colgroup>
            <col className="w-10" />
            <col className="w-[44%]" />
            <col className="w-[9rem]" />
            <col className="w-[6rem]" />
            <col className="w-[8rem]" />
            <col className="w-[4rem]" />
          </colgroup>
          <thead>
            <tr>
              <th><span className="sr-only">Choose</span></th>
              <th>Name</th>
              <th>Tags</th>
              <th className="num">Size</th>
              <th>Modified</th>
              <th><span className="sr-only">Open in Dropbox</span></th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {count > GROUP_ROWS && !whole.includes(id) && <button type="button" className="btn btn-sm mt-2" onClick={() => onWhole([...whole, id])}>Show all {count}</button>}
    </section>
  );
}
