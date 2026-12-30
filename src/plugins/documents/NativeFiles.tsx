import { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Download,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Modal } from '../../components/Layout';
import { fileSize } from '../../files';
import { saveDownload, type NativeEntry, type NativeStorage } from './native-storage';

type Dialog =
  | { op: 'folder' }
  | { op: 'rename' | 'move' | 'trash'; item: NativeEntry }
  | { op: 'preview'; item: NativeEntry; blob: Blob };
const input = 'rounded-md border bg-background px-3 py-2 text-sm min-w-0 w-full';
const button = 'btn btn-sm inline-flex items-center gap-2';
function Preview({ blob, name }: { blob: Blob; name: string }) {
  const [view, set] = useState<{ url: string; pdf: boolean } | null>();
  useEffect(() => {
    let active = true,
      url = '';
    void blob
      .slice(0, 8)
      .arrayBuffer()
      .then((data) => {
        if (!active) return;
        const magic = String.fromCharCode(...new Uint8Array(data));
        const type = magic.startsWith('%PDF-')
          ? 'application/pdf'
          : magic.startsWith('\x89PNG\r\n\x1a\n')
            ? 'image/png'
            : magic.startsWith('\xff\xd8\xff')
              ? 'image/jpeg'
              : '';
        if (!type) return set(null);
        url = URL.createObjectURL(blob.slice(0, blob.size, type));
        set({ url, pdf: type === 'application/pdf' });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [blob]);
  return (
    <div className="space-y-4">
      {view ? (
        view.pdf ? (
          <iframe className="h-[58vh] w-full" src={view.url} title={name} />
        ) : (
          <img src={view.url} className="max-h-[60vh] mx-auto object-contain" alt={name} />
        )
      ) : view === null ? (
        <p>Download this file to open it on your device.</p>
      ) : null}
      <button className={button} onClick={() => saveDownload(blob, name)}>
        <Download size={15} />
        Download
      </button>
    </div>
  );
}

export function NativeFiles({ storage, pilot }: { storage: NativeStorage; pilot: boolean }) {
  const [rows, setRows] = useState<NativeEntry[]>(),
    [folder, open] = useState<string | null>(null),
    [trash, showTrash] = useState(false);
  const [query, search] = useState(''),
    [dialog, show] = useState<Dialog>(),
    [busy, setBusy] = useState(''),
    [error, fail] = useState('');
  const [drag, highlight] = useState(false);
  const picker = useRef<HTMLInputElement>(null),
    generation = useRef(0);
  async function refresh() {
    const request = ++generation.current;
    try {
      const data = await storage.list();
      if (request === generation.current) {
        setRows(data);
        fail('');
      }
    } catch {
      if (request === generation.current) {
        setRows(undefined);
        fail('Unable to read storage. Check your connection and access.');
        show(undefined);
      }
    }
  }
  useEffect(() => {
    void refresh();
    const reload = () => {
      void refresh();
    };
    window.addEventListener('focus', reload);
    return () => {
      generation.current++;
      window.removeEventListener('focus', reload);
    };
  }, [storage]);
  const all = rows ?? [];
  const folders = all.filter((n) => n.kind === 'folder' && !n.trash);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path = (id: string | null) => {
    const chain: NativeEntry[] = [];
    while (id) {
      const f = byId.get(id);
      if (!f) break;
      chain.unshift(f);
      id = f.parent;
    }
    return chain;
  };
  const missing = folder !== null && !byId.has(folder);
  const term = query.trim().toLowerCase();
  const visible = all
    .filter(
      (n) => n.trash === trash && (term ? n.name.toLowerCase().includes(term) : trash || n.parent === folder),
    )
    .sort(
      (a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
  const root = pilot ? 'Pilot files' : 'Company files';
  function go(id: string | null) {
    open(id);
    showTrash(false);
    search('');
    fail('');
  }
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    fail('');
    try {
      await action();
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not complete this action.');
    } finally {
      setBusy('');
    }
  }
  async function change(command: Parameters<NativeStorage['change']>[0]) {
    await storage.change(command);
    show(undefined);
    search('');
    await refresh();
  }
  function upload(files: File[]) {
    if (!files.length || busy || missing || trash || !rows || term) return;
    void run('Uploading…', async () => {
      let done = 0;
      try {
        for (const file of files) {
          setBusy('Uploading ' + (done + 1) + ' of ' + files.length);
          await storage.upload(folder, file);
          done++;
        }
      } catch (e) {
        await refresh();
        throw Error(
          done +
            ' of ' +
            files.length +
            ' uploaded. ' +
            files[done].name +
            ': ' +
            (e instanceof Error ? e.message : 'Upload failed.'),
        );
      }
      await refresh();
    });
  }
  function edit(d: Dialog) {
    fail('');
    show(d);
  }
  const available = !!rows && !busy && !missing && !trash && !term;
  const alert = error && (
    <p className="break-words text-sm text-destructive" role="alert">
      {error}
    </p>
  );
  return (
    <section
      className={'space-y-4 min-h-60 ' + (drag ? 'outline-2 outline-dashed outline-primary' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        highlight(available);
      }}
      onDragLeave={() => highlight(false)}
      onDrop={(e) => {
        e.preventDefault();
        highlight(false);
        if (available) upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-52">
          <Search className="absolute left-3 top-2.5 text-muted-foreground" size={16} />
          <input
            type="search"
            className={input + ' pl-9'}
            placeholder={trash ? 'Search trash' : 'Search all folders'}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <button
          className={button}
          disabled={!!busy}
          aria-label="Refresh files"
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} />
        </button>
        <button
          className={button}
          disabled={!!busy}
          aria-pressed={trash}
          onClick={() => {
            go(null);
            showTrash(!trash);
          }}
        >
          <Trash2 size={15} />
          {trash ? 'Exit trash' : 'Trash'}
        </button>
        {!trash && (
          <>
            <button className={button} disabled={!available} onClick={() => edit({ op: 'folder' })}>
              <FolderPlus size={15} />
              New folder
            </button>
            <button
              className={button + ' btn-primary'}
              disabled={!available}
              onClick={() => picker.current?.click()}
            >
              <Upload size={15} />
              Upload
            </button>
            <input
              ref={picker}
              hidden
              type="file"
              multiple
              onChange={(e) => {
                upload(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="Folder path">
        <button className="font-semibold hover:underline" onClick={() => go(null)}>
          {root}
        </button>
        {trash ? (
          <span> / Trash</span>
        ) : (
          path(folder).map((f) => (
            <span key={f.id} className="inline-flex items-center gap-1 min-w-0">
              <ChevronRight size={14} />
              <button className="truncate hover:underline" onClick={() => go(f.id)}>
                {f.name}
              </button>
            </span>
          ))
        )}
      </nav>
      <p className="text-xs text-muted-foreground">
        {trash
          ? 'Restore items to their original folder. Restore the parent folder first.'
          : term
            ? 'Searching across folders. Clear search to upload.'
            : pilot
              ? 'Private pilot · Stored on the server · Drop files here, up to 25 MiB each.'
              : 'Shared with workspace members · Drop files here, up to 25 MiB each.'}
      </p>
      {!dialog && alert}
      {busy && <p role="status">{busy}</p>}
      {!rows ? (
        !error && <p role="status">Loading files…</p>
      ) : missing ? (
        <p>
          Folder unavailable.{' '}
          <button className="underline" onClick={() => go(null)}>
            Return to files
          </button>
        </p>
      ) : !visible.length ? (
        <div className="rounded-lg border border-dashed text-center p-10 text-sm text-muted-foreground">
          <Folder className="mx-auto mb-3" size={32} />
          {term ? 'No matches' : trash ? 'Trash is empty' : 'This folder is empty'}
        </div>
      ) : (
        <ul className="divide-y rounded-lg border">
          {visible.map((n) => {
            const ref = { id: n.id, revision: n.revision };
            return (
              <li key={n.id} className="flex items-center gap-3 p-3 text-sm">
                {n.kind === 'folder' ? (
                  <Folder className="shrink-0 text-primary" size={20} />
                ) : (
                  <FileText className="shrink-0 text-muted-foreground" size={20} />
                )}
                <div className="min-w-0 flex-1">
                  <button
                    className="block max-w-full text-left truncate font-medium enabled:hover:underline"
                    title={n.name}
                    disabled={!!busy || trash}
                    onClick={() =>
                      n.kind === 'folder'
                        ? go(n.id)
                        : void run('Opening…', async () =>
                            edit({ op: 'preview', item: n, blob: await storage.download(n.id) }),
                          )
                    }
                  >
                    {n.name}
                  </button>
                  {(term || trash) && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {[root, ...path(n.parent).map((f) => f.name)].join(' / ')}
                    </span>
                  )}
                </div>
                <span className="hidden sm:inline text-muted-foreground">
                  {new Date(n.changed).toLocaleDateString()}
                </span>
                <span className="text-xs text-muted-foreground">
                  {n.kind === 'file' ? fileSize(n.bytes) : ''}
                </span>
                {trash ? (
                  <button
                    className={button}
                    disabled={!!busy}
                    onClick={() => void run('Restoring…', () => change({ op: 'restore', ...ref }))}
                  >
                    Restore
                  </button>
                ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={'Actions for ' + n.name}
                      className="p-2"
                      disabled={!!busy}
                    >
                      <Ellipsis size={17} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {n.kind === 'file' && (
                        <DropdownMenuItem
                          onSelect={() =>
                            void run('Downloading…', async () =>
                              saveDownload(await storage.download(n.id), n.name),
                            )
                          }
                        >
                          Download
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => edit({ op: 'rename', item: n })}>
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => edit({ op: 'move', item: n })}>Move</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => edit({ op: 'trash', item: n })}>
                        Move to trash
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {dialog && (
        <Modal
          title={
            dialog.op === 'folder'
              ? 'New folder'
              : dialog.op === 'preview'
                ? dialog.item.name
                : dialog.op === 'trash'
                  ? 'Move to trash?'
                  : dialog.op === 'rename'
                    ? 'Rename'
                    : 'Move'
          }
          wide={dialog.op === 'preview'}
          onClose={() => {
            if (!busy) {
              show(undefined);
              fail('');
            }
          }}
        >
          {dialog.op === 'preview' ? (
            <Preview name={dialog.item.name} blob={dialog.blob} />
          ) : (
            <form
              className="space-y-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                const name = String(form.get('name') ?? '').trim();
                void run('Saving…', async () => {
                  if (dialog.op === 'folder' || dialog.op === 'rename') {
                    if (!name || /[/\\\x00-\x1f]/.test(name) || name === '.' || name === '..')
                      throw Error('Choose a name without slashes or control characters.');
                    if (dialog.op === 'folder') return change({ op: 'folder', name, parent: folder });
                  }
                  const ref = { id: dialog.item.id, revision: dialog.item.revision };
                  if (dialog.op === 'rename') return change({ op: 'rename', name, ...ref });
                  if (dialog.op === 'trash') return change({ op: 'trash', ...ref });
                  return change({
                    op: 'move',
                    parent: String(form.get('destination') ?? '') || null,
                    ...ref,
                  });
                });
              }}
            >
              {dialog.op === 'folder' || dialog.op === 'rename' ? (
                <label className="block">
                  Name
                  <input
                    autoFocus
                    required
                    maxLength={160}
                    className={input}
                    name="name"
                    defaultValue={dialog.op === 'rename' ? dialog.item.name : ''}
                  />
                </label>
              ) : dialog.op === 'move' ? (
                <label>
                  Destination
                  <select name="destination" className={input} defaultValue={dialog.item.parent ?? ''}>
                    <option value="">{root}</option>
                    {folders
                      .filter((f) => !path(f.id).some((a) => a.id === dialog.item.id))
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {path(f.id)
                            .map((a) => a.name)
                            .join(' / ')}
                        </option>
                      ))}
                  </select>
                </label>
              ) : (
                <p className="break-words">Move {dialog.item.name} to trash? You can restore it later.</p>
              )}
              {alert}
              <div className="flex justify-end gap-2">
                <button
                  className={button}
                  type="button"
                  onClick={() => {
                    show(undefined);
                    fail('');
                  }}
                  disabled={!!busy}
                >
                  Cancel
                </button>
                <button className={button + ' btn-primary'} disabled={!!busy}>
                  {dialog.op === 'folder'
                    ? 'Create folder'
                    : dialog.op === 'trash'
                      ? 'Move to trash'
                      : 'Save'}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </section>
  );
}
