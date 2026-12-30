import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Download,
  File,
  Folder,
  Pencil,
  Play,
  RefreshCw,
  Square,
  TerminalSquare,
  Upload,
} from 'lucide-react';
import { z } from 'zod';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';
import { encodeFile } from './AgentContext';
import type { ToolRequest } from '../nativeWorkspace';

const listing = z.object({
  files: z.array(
    z.object({
      name: z.string(),
      directory: z.boolean(),
      size: z.number(),
    }),
  ),
});
const shell = z.object({ id: z.string() });
const result = z.object({ output: z.string(), exit: z.number().optional() });
const bytes = z.object({ data: z.string() });
const icon =
  'grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground';
const message = (e: unknown) => (e instanceof Error ? e.message : 'Workspace unavailable.');

export function AgentTerminal({ request }: { request: ToolRequest }) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    let active = true;
    request<{ terminal?: boolean }>('auth/me')
      .then((me) => {
        if (active) setEnabled(me.terminal === true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  if (!enabled) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && dirty.current && !confirm('Discard unsaved file changes?')) return;
        dirty.current = false;
        setOpen(next);
      }}
    >
      <DialogTrigger
        type="button"
        aria-label="Terminal and private files"
        title="Terminal and private files"
        className={icon}
      >
        <TerminalSquare className="size-4" />
      </DialogTrigger>
      <DialogContent
        data-agent-ui
        className="z-[60] max-h-[95dvh] grid-cols-1 gap-3 overflow-auto p-4 sm:max-w-6xl sm:p-6"
        onKeyDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest('.xterm')) event.preventDefault();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <div className="space-y-1 pr-7">
          <DialogTitle>Personal workspace</DialogTitle>
          <DialogDescription>
            Files in /work stay in your account across chats. Closing this window stops the shell.
          </DialogDescription>
        </div>
        {open && (
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <PrivateFiles request={request} dirty={dirty} />
            <Shell request={request} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

type Editor = { kind: 'folder' | 'new' | 'edit'; name: string; text: string };

function PrivateFiles({ request, dirty }: { request: ToolRequest; dirty: React.RefObject<boolean> }) {
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<z.infer<typeof listing>['files']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<Editor>();
  const path = (name: string) => (folder ? folder + '/' + name : name);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function load(dir = folder) {
    const { files } = listing.parse(await request('api/terminal', { action: 'list', path: dir }));
    setFolder(dir);
    setFiles(files);
  }
  useEffect(() => {
    void perform(() => load());
  }, []);

  async function write(file: globalThis.File, overwrite = false) {
    if (file.size > 12 * 1024 * 1024) throw Error('Choose a file up to 12 MiB.');
    const { data } = await encodeFile({ file });
    await request('api/terminal', { action: 'write', path: path(file.name), data, overwrite });
  }
  async function read(name: string) {
    const { data } = bytes.parse(await request('api/terminal', { action: 'read', path: path(name) }));
    const raw = atob(data);
    const array = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i);
    return array;
  }
  async function save(item: Editor) {
    if (item.name.includes('/') || !item.name.trim()) throw Error('Enter one name without slashes.');
    if (item.kind === 'folder') await request('api/terminal', { action: 'mkdir', path: path(item.name) });
    else await write(new globalThis.File([item.text], item.name), item.kind === 'edit');
    dirty.current = false;
    setEditor(undefined);
    await load();
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-lg border p-3 text-sm">
      <div className="flex items-center gap-1">
        <h3 className="mr-auto font-medium">Private files</h3>
        {!editor && (
          <>
            {folder && (
              <button
                type="button"
                aria-label="Parent folder"
                className={icon}
                onClick={() => void perform(() => load(folder.split('/').slice(0, -1).join('/')))}
              >
                <ArrowUp className="size-4" />
              </button>
            )}
            <button
              type="button"
              aria-label="Refresh files"
              title="Refresh files"
              className={icon}
              onClick={() => void perform(() => load())}
            >
              <RefreshCw className="size-4" />
            </button>
          </>
        )}
      </div>
      <p className="break-all rounded bg-muted px-2 py-1 font-mono text-xs">/work/{folder}</p>
      {editor ? (
        <>
          <label className="block">
            {editor.kind === 'folder' ? 'Folder name' : 'File name'}
            <input
              autoFocus={editor.kind !== 'edit'}
              className="mt-1 w-full rounded border bg-background p-2"
              readOnly={editor.kind === 'edit'}
              value={editor.name}
              onChange={(e) => {
                dirty.current = true;
                setEditor({ ...editor, name: e.target.value });
              }}
            />
          </label>
          {editor.kind !== 'folder' && (
            <textarea
              aria-label="File contents"
              spellCheck={false}
              value={editor.text}
              className="h-52 w-full rounded border bg-background p-2 font-mono text-sm"
              onChange={(e) => {
                dirty.current = true;
                setEditor({ ...editor, text: e.target.value });
              }}
            />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={() => void perform(() => save(editor))}>
              {editor.kind === 'folder' ? 'Create folder' : 'Save file'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                dirty.current = false;
                setEditor(undefined);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            <label className="btn cursor-pointer focus-within:ring-2">
              <Upload className="size-4" /> Upload
              <input
                type="file"
                multiple
                className="sr-only"
                aria-label="Upload private files"
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void perform(async () => {
                    try {
                      for (const file of selected) await write(file);
                    } finally {
                      await load();
                    }
                  });
                }}
              />
            </label>
            <button type="button" className="btn" onClick={() => setEditor({ kind: 'new', name: '', text: '' })}>
              New file
            </button>
            <button type="button" className="btn" onClick={() => setEditor({ kind: 'folder', name: '', text: '' })}>
              New folder
            </button>
          </div>
          <div className="max-h-[30dvh] overflow-y-auto lg:max-h-80">
            {!files.length && !busy && !error && (
              <p className="py-4 text-center text-muted-foreground">No files here yet.</p>
            )}
            {files.map(({ name, directory, size }) =>
              directory ? (
                <button
                  key={name}
                  type="button"
                  className="flex w-full items-center gap-2 rounded py-2 hover:bg-muted"
                  onClick={() => void perform(() => load(path(name)))}
                >
                  <Folder className="size-4 shrink-0 text-primary" />
                  <span className="truncate">{name}</span>
                </button>
              ) : (
                <div key={name} className="flex items-center gap-1 py-1">
                  <File className="size-4 shrink-0" />
                  <span className="mr-auto min-w-0 truncate" title={name}>
                    {name}
                    <small className="block text-muted-foreground">{size.toLocaleString()} bytes</small>
                  </span>
                  <button
                    type="button"
                    aria-label={'Edit ' + name}
                    title="Edit as text"
                    className={icon}
                    onClick={() =>
                      void perform(async () => {
                        if (size > 512 * 1024)
                          throw Error('Edit text files up to 512 KiB here. Download larger files.');
                        const data = await read(name);
                        if (data.includes(0)) throw Error('Download this binary file to open it.');
                        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
                        setEditor({ kind: 'edit', name, text });
                      })
                    }
                  >
                    <Pencil className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={'Download ' + name}
                    title="Download"
                    className={icon}
                    onClick={() =>
                      void perform(async () => {
                        const link = document.createElement('a');
                        link.download = name;
                        link.href = URL.createObjectURL(
                          new Blob([await read(name)], { type: 'application/octet-stream' }),
                        );
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
                      })
                    }
                  >
                    <Download className="size-4" />
                  </button>
                </div>
              ),
            )}
          </div>
        </>
      )}
      {busy && <p role="status">Working…</p>}
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function Shell({ request }: { request: ToolRequest }) {
  const host = useRef<HTMLDivElement>(null);
  const shellId = useRef<string | undefined>(undefined);
  const screen = useRef<import('@xterm/xterm').Terminal | undefined>(undefined);
  const [status, setStatus] = useState<'ready' | 'starting' | 'running' | 'stopping'>('ready');
  const [notice, setNotice] = useState('');
  async function stop() {
    const id = shellId.current;
    if (!id) return;
    shellId.current = undefined;
    setStatus('stopping');
    try {
      await request('api/terminal', { action: 'stop', id });
    } catch {
      setNotice('Could not confirm that the terminal stopped.');
    } finally {
      setStatus('ready');
    }
  }
  useEffect(
    () => () => {
      screen.current?.dispose();
      void stop();
    },
    [],
  );

  async function start() {
    let started: string | undefined;
    setStatus('starting');
    setNotice('');
    try {
      const { Terminal } = await import('@xterm/xterm');
      if (!host.current) return;
      const { id } = shell.parse(await request('api/terminal', { action: 'start' }));
      started = id;
      shellId.current = id;
      if (!host.current) return void stop();
      screen.current?.dispose();
      const term = new Terminal({
        cols: 80,
        rows: 24,
        fontSize: 13,
        fontFamily: 'monospace',
        cursorBlink: true,
        theme: { background: '#101820', foreground: '#e6edf3', cursor: '#93e2cd' },
      });
      screen.current = term;
      term.open(host.current);
      term.focus();
      setStatus('running');
      // Serialize input so concurrent HTTP requests cannot reorder keystrokes.
      let queue = Promise.resolve();
      term.onData((input) => {
        queue = queue
          .then(async () => {
            if (shellId.current === id) await request('api/terminal', { action: 'input', id, input });
          })
          .catch((e) => {
            if (shellId.current === id) {
              setNotice(message(e));
              void stop();
            }
          });
      });
      while (shellId.current === id) {
        const { output, exit } = result.parse(await request('api/terminal', { action: 'poll', id }));
        if (shellId.current !== id) return;
        if (output) term.write(output);
        if (exit !== undefined) {
          shellId.current = undefined;
          setStatus('ready');
          setNotice('Shell exited with status ' + exit + '.');
          return;
        }
      }
    } catch (e) {
      if (started && shellId.current !== started) return;
      setNotice(message(e));
      if (shellId.current) void stop();
      else setStatus('ready');
    }
  }
  return (
    <section className="min-w-0 space-y-2" aria-label="Terminal">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <TerminalSquare className="size-4" /> Bash
        </h3>
        {status === 'running' ? (
          <button type="button" className="btn" onClick={() => void stop()}>
            <Square className="size-3" /> Stop terminal
          </button>
        ) : (
          <button type="button" disabled={status !== 'ready'} className="btn" onClick={() => void start()}>
            <Play className="size-3" />
            {status === 'starting' ? 'Starting…' : status === 'stopping' ? 'Stopping…' : 'Start terminal'}
          </button>
        )}
      </div>
      <div className="max-h-[65dvh] overflow-auto rounded-lg bg-[#101820] p-3 text-sm text-slate-200">
        {!screen.current && (
          <div className="grid min-h-48 place-content-center gap-2 text-center lg:min-h-96">
            <TerminalSquare className="mx-auto size-8 text-emerald-300" />
            <p>Run Bash, Python and Node.js in /work</p>
            <small>Private sandbox · No network access</small>
          </div>
        )}
        <div className="w-max" ref={host} />
      </div>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </section>
  );
}
