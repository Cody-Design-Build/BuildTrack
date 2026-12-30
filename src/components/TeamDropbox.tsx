import { useEffect, useRef, useState } from 'react';
import { ChevronRight, FileText, Folder, RefreshCw } from 'lucide-react';
import type { ContextAction } from './AgentContext';

type Entry = { name: string; folder: boolean };
export function TeamDropbox({
  load,
  add,
  busy,
  copy,
  download = false,
}: {
  load: (path: ContextAction, body: object) => Promise<unknown>;
  add: (file: File) => void;
  busy: boolean;
  copy?: (file: File) => void;
  download?: boolean;
}) {
  const activePanel = useRef(false);
  useEffect(() => {
    activePanel.current = true;
    return () => {
      activePanel.current = false;
    };
  }, []);
  const [parts, navigate] = useState<string[]>([]);
  const [entries, list] = useState<Entry[]>();
  const [error, fail] = useState('');
  const [reading, read] = useState('');
  const [query, search] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    list(undefined);
    fail('');
    search('');
    load('api/dropbox', { parts })
      .then((data) => {
        if (active) list(data as Entry[]);
      })
      .catch(() => {
        if (active)
          fail(
            download
              ? 'Team files unavailable. Check your Agent sign-in, team mount and folder access.'
              : 'Could not open this folder. Try refreshing.',
          );
      });
    return () => {
      active = false;
    };
  }, [parts, revision]);
  async function attach(file: string, action = add) {
    read(file);
    fail('');
    try {
      const data = (await load('api/dropbox', { parts, file })) as Blob;
      if (activePanel.current) {
        try {
          action(
            new File([data], file, {
              type: /\.pdf$/i.test(file)
                ? 'application/pdf'
                : /\.png$/i.test(file)
                  ? 'image/png'
                  : /\.jpe?g$/i.test(file)
                    ? 'image/jpeg'
                    : 'application/octet-stream',
            }),
          );
        } catch (e) {
          fail((e as Error).message || 'Try again once the session is ready.');
        }
      }
    } catch {
      fail('Could not read this file. Check access and the 12 MiB limit.');
    } finally {
      read('');
    }
  }
  const rows = entries?.filter((e) => e.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className="space-y-3 text-sm">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Dropbox</h2>
        <button aria-label="Refresh folder" onClick={() => refresh((n) => n + 1)}>
          <RefreshCw className="size-4" />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1 break-all">
        {['Team files', ...parts].map((name, i) => (
          <button
            key={i}
            className="flex max-w-full items-center text-left hover:underline"
            onClick={() => navigate(parts.slice(0, i))}
          >
            {!!i && <ChevronRight className="size-4 shrink-0" />}
            {name}
          </button>
        ))}
      </div>
      <input
        className="w-full rounded border bg-background p-2"
        type="search"
        placeholder="Filter this folder"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        Read only ·{' '}
        {copy
          ? 'Select a PDF or photo up to 12 MiB to download. A library copy is shared with your workspace.'
          : download ? 'Select a PDF or photo up to 12 MiB to download.' : 'Select a PDF or photo to attach it to your draft.'}
      </p>
      {error && <p role="alert">{error}</p>}
      {!entries && !error && <p>Loading…</p>}
      {rows?.length === 0 && <p>{query ? 'No matches' : 'Empty folder'}</p>}
      <div>
        {rows?.map(({ name, folder }) => {
          const Icon = folder ? Folder : FileText;
          const supported = folder || /\.(pdf|jpe?g|png|heic|heif)$/i.test(name);
          return (
            <div key={name} className="flex items-center gap-2">
              <button
                disabled={!supported || !!reading || busy}
                title={supported ? name : 'Unsupported attachment type'}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-2 text-left hover:bg-muted disabled:opacity-50"
                onClick={() => (folder ? navigate([...parts, name]) : void attach(name))}
              >
                <Icon className="size-4 shrink-0" />
                <span className="break-all">{name}</span>
                {reading === name ? (
                  '…'
                ) : folder ? (
                  <ChevronRight className="ml-auto size-4 shrink-0" />
                ) : null}
              </button>
              {copy && !folder && supported && (
                <button
                  className="btn btn-sm"
                  disabled={!!reading || busy}
                  onClick={() => void attach(name, copy)}
                >
                  Copy to library
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
