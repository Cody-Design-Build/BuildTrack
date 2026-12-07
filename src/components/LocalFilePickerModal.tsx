// Reusable kernel modal to browse watched Local Companion folders, upload a chosen file into
// BuildTrack storage via putFile(), and hand back a StoredFile. Zero plugin imports so any
// plugin (e.g. Packet Builder) can import it cleanly.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  File,
  FileCode,
  FileText,
  Folder,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Modal } from './Page';
import { Empty, SearchInput } from './Detail';
import {
  desktop,
  type LocalDirListing,
  type LocalFileEntry,
  type LocalFileRoot,
} from '../desktop';
import { fileSize, MAX_FILE_BYTES, putFile } from '../files';
import { fmtDate, uid } from '../model';
import type { StoredFile } from '../data';

const PDF_IMAGE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic']);

function matchesAccept(entry: LocalFileEntry, accept: 'all' | 'pdf-image'): boolean {
  if (entry.isDir || accept === 'all') return true;
  if (entry.kind === 'pdf' || entry.kind === 'image') return true;
  return PDF_IMAGE_EXTS.has((entry.ext || '').toLowerCase());
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

function EntryIcon({ entry }: { entry: LocalFileEntry }) {
  if (entry.isDir) return <Folder className="size-4 shrink-0 text-primary" />;
  if (entry.kind === 'image') return <ImageIcon className="size-4 shrink-0 text-muted-foreground" />;
  if (entry.kind === 'markdown' || entry.kind === 'pdf') return <FileText className="size-4 shrink-0 text-muted-foreground" />;
  if (entry.kind === 'text') return <FileCode className="size-4 shrink-0 text-muted-foreground" />;
  return <File className="size-4 shrink-0 text-muted-foreground" />;
}

export function LocalFilePickerModal({
  accept = 'all',
  title = 'Pick from Local Files',
  confirmLabel = 'Add file',
  onPick,
  onClose,
}: {
  accept?: 'all' | 'pdf-image';
  title?: string;
  confirmLabel?: string;
  onPick: (file: StoredFile) => void;
  onClose: () => void;
}) {
  const [roots, setRoots] = useState<LocalFileRoot[]>([]);
  const [activeRootId, setActiveRootId] = useState('');
  const [currentDir, setCurrentDir] = useState('');
  const [listing, setListing] = useState<LocalDirListing | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<LocalFileEntry | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeRoot = useMemo(
    () => roots.find((r) => r.id === activeRootId) ?? roots[0] ?? null,
    [roots, activeRootId],
  );

  useEffect(() => {
    const bridge = desktop();
    if (!bridge || typeof bridge.listLocalRoots !== 'function') {
      setError('Local Companion is not connected.');
      return;
    }
    let cancelled = false;
    void bridge
      .listLocalRoots()
      .then((nextRoots) => {
        if (cancelled) return;
        setRoots(nextRoots);
        setActiveRootId(nextRoots[0]?.id ?? '');
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load watched folders.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeRoot) {
      setCurrentDir('');
      setListing(null);
      setSelected(null);
      return;
    }
    setCurrentDir(activeRoot.path);
    setSelected(null);
    setFilter('');
  }, [activeRoot?.id, activeRoot?.path]);

  const loadDir = useCallback(async (dirPath: string) => {
    const bridge = desktop();
    if (!bridge || !dirPath) return;
    setLoadingDir(true);
    setError(null);
    try {
      const res = await bridge.listLocalDir({ dirPath, showHidden: false });
      setListing(res);
    } catch (err) {
      setListing(null);
      setError(err instanceof Error ? err.message : 'Could not read folder.');
    } finally {
      setLoadingDir(false);
    }
  }, []);

  useEffect(() => {
    if (currentDir) void loadDir(currentDir);
  }, [currentDir, loadDir]);

  const breadcrumbs = useMemo(() => {
    if (!activeRoot || !listing) return [];
    const parts = listing.relativePath ? listing.relativePath.split('/').filter(Boolean) : [];
    const sep = listing.rootPath.includes('\\') ? '\\' : '/';
    const base = listing.rootPath.replace(/[\\/]+$/, '');
    return [
      { label: activeRoot.label, path: listing.rootPath },
      ...parts.map((part, idx) => ({
        label: part,
        path: `${base}${sep}${parts.slice(0, idx + 1).join(sep)}`,
      })),
    ];
  }, [activeRoot, listing]);

  const entries = useMemo(() => {
    const all = (listing?.entries ?? []).filter((e) => matchesAccept(e, accept));
    const q = filter.trim().toLowerCase();
    return q ? all.filter((e) => e.name.toLowerCase().includes(q)) : all;
  }, [listing, accept, filter]);

  const tooLarge = !!selected && selected.size > MAX_FILE_BYTES;

  const confirmPick = async (entry: LocalFileEntry) => {
    const bridge = desktop();
    if (!bridge || entry.isDir || uploading) return;
    if (entry.size > MAX_FILE_BYTES) {
      setError(`This file is ${fileSize(entry.size)}, which exceeds BuildTrack's ${fileSize(MAX_FILE_BYTES)} limit.`);
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const payload = await bridge.readLocalFileBytes(entry.path);
      if (payload.size > MAX_FILE_BYTES) {
        setError(`This file is ${fileSize(payload.size)}, which exceeds BuildTrack's ${fileSize(MAX_FILE_BYTES)} limit.`);
        return;
      }
      const blob = base64ToBlob(payload.base64, payload.mimeType);
      const fileId = uid('file');
      await putFile(fileId, blob);
      const stored: StoredFile = {
        fileId,
        name: payload.name,
        type: payload.mimeType || 'application/octet-stream',
        size: payload.size,
        uploaded: new Date().toISOString(),
      };
      onPick(stored);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read or upload that file.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {accept === 'pdf-image' && (
          <p className="text-xs text-muted-foreground">
            Showing folders, PDFs, and images from your watched Local Files folders.
          </p>
        )}

        {roots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {roots.map((root) => {
              const active = root.id === activeRoot?.id;
              return (
                <button
                  key={root.id}
                  type="button"
                  title={root.path}
                  onClick={() => setActiveRootId(root.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors',
                    active
                      ? 'border-primary/40 bg-primary/10 font-medium text-foreground'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                  )}
                >
                  {root.kind === 'mirror' ? (
                    <HardDrive className="size-3.5 text-primary" />
                  ) : (
                    <Folder className="size-3.5 text-muted-foreground" />
                  )}
                  <span>{root.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {roots.length === 0 && !error ? (
          <div className="rounded-lg border border-border bg-muted/30 p-6 text-center text-xs text-muted-foreground">
            No watched local folders configured. Add one on the Local Files page first.
          </div>
        ) : (
          <div className="flex flex-col overflow-hidden rounded-lg border border-border">
            <div className="flex flex-col gap-2 border-b border-border bg-muted/30 p-2.5">
              {breadcrumbs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 text-xs">
                  {breadcrumbs.map((c, idx) => (
                    <span key={c.path} className="inline-flex items-center gap-1">
                      {idx > 0 && <ChevronRight className="size-3 text-muted-foreground" />}
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentDir(c.path);
                          setSelected(null);
                        }}
                        className={cn(
                          'max-w-36 truncate rounded px-1 py-0.5 hover:bg-muted',
                          idx === breadcrumbs.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {c.label}
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <SearchInput compact value={filter} onChange={setFilter} placeholder="Filter this folder…" />
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="size-8 shrink-0"
                  aria-label="Refresh folder"
                  disabled={loadingDir}
                  onClick={() => currentDir && void loadDir(currentDir)}
                >
                  <RefreshCw className={loadingDir ? 'size-3.5 animate-spin' : 'size-3.5'} />
                </Button>
              </div>
            </div>

            <div className="max-h-64 min-h-40 overflow-y-auto">
              {entries.length === 0 && !loadingDir ? (
                <div className="p-5">
                  <Empty>
                    {filter
                      ? 'No matching files in this folder.'
                      : accept === 'pdf-image'
                        ? 'No PDFs, images, or subfolders here.'
                        : 'This folder is empty.'}
                  </Empty>
                </div>
              ) : (
                entries.map((entry) => {
                  const active = !entry.isDir && selected?.path === entry.path;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => {
                        if (entry.isDir) {
                          setCurrentDir(entry.path);
                          setSelected(null);
                          setFilter('');
                        } else {
                          setSelected(entry);
                          setError(null);
                        }
                      }}
                      onDoubleClick={() => {
                        if (!entry.isDir) void confirmPick(entry);
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 border-b border-border px-3 py-2 text-left text-sm transition-colors last:border-b-0',
                        active ? 'bg-primary/10 font-medium text-foreground' : 'hover:bg-muted/50',
                      )}
                    >
                      <EntryIcon entry={entry} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm">{entry.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {entry.isDir ? 'Folder' : `${fileSize(entry.size)} · ${fmtDate(entry.modifiedAt)}`}
                        </div>
                      </div>
                      {entry.isDir && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {tooLarge && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {selected.name} is {fileSize(selected.size)}, which exceeds BuildTrack&apos;s {fileSize(MAX_FILE_BYTES)} upload limit.
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={uploading}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!selected || tooLarge || uploading}
            onClick={() => selected && void confirmPick(selected)}
          >
            {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
            {uploading ? 'Uploading…' : confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
