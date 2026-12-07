// Desktop-only watched-folders Local Files browser (/local-files).
// Strictly confined to user-chosen watched folders and optional ~/BuildTrack/ mirror.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ChevronRight,
  Eye,
  File,
  FileCode,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Laptop,
  Lock,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { Empty, SearchInput } from '../../components/Detail';
import { Page, PageHeader } from '../../components/Layout';
import {
  desktop,
  type LocalDirListing,
  type LocalFileEntry,
  type LocalFilePreview,
  type LocalFileRoot,
} from '../../desktop';
import { useDesktopBridge } from '../../useDesktop';
import { fileSize } from '../../files';
import { fmtDate } from '../../model';
import { useStore } from '../../store';
import { LocalFilePreviewPane } from './LocalFilePreviewPane';

function EntryIcon({ entry }: { entry: LocalFileEntry }) {
  if (entry.isDir) return <Folder className="size-4 shrink-0 text-primary" />;
  if (entry.kind === 'image') return <ImageIcon className="size-4 shrink-0 text-muted-foreground" />;
  if (entry.kind === 'markdown' || entry.kind === 'pdf') return <FileText className="size-4 shrink-0 text-muted-foreground" />;
  if (entry.kind === 'text') return <FileCode className="size-4 shrink-0 text-muted-foreground" />;
  return <File className="size-4 shrink-0 text-muted-foreground" />;
}

function LocalFilesOnlyBadge() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title="Watched folders on this computer only"
        >
          <Lock className="size-3.5 shrink-0 text-primary" />
          <span>Local only</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 text-xs leading-relaxed">
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div className="space-y-1">
            <div className="font-semibold text-foreground">Restricted to your watched folders</div>
            <p className="text-muted-foreground">
              BuildTrack Local Companion can only browse the folders you explicitly watch here. Nothing leaves your
              computer unless you click <strong className="text-foreground">Attach to BuildTrack</strong>.
            </p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DesktopOnlyState() {
  return (
    <Page title="Local Files" narrow>
      <Card className="items-start gap-4 p-6">
        <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Laptop className="size-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">
            Local Files requires BuildTrack Local Companion
          </h2>
          <p className="text-sm text-muted-foreground">
            Browse your local BuildTrack Mirror and chosen folders on your computer, preview Markdown and
            job plans instantly, and attach selected files into BuildTrack when needed.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild>
            <a href="/desktop">Get Local Companion</a>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/settings?section=companion">
              <Settings className="size-4" />
              Local Companion settings
            </Link>
          </Button>
        </div>
      </Card>
    </Page>
  );
}

function DesktopUpdateRequiredState() {
  return (
    <Page title="Local Files" narrow>
      <Card className="items-start gap-4 p-6">
        <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Laptop className="size-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">
            Update BuildTrack Local Companion to use Local Files
          </h2>
          <p className="text-sm text-muted-foreground">
            Your installed version of BuildTrack Local Companion predates the Local Files browser and watched-folder
            picker. Download the latest installer to enable watching local folders.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild>
            <a href="/desktop">Download latest Local Companion</a>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/settings?section=companion">
              <Settings className="size-4" />
              Local Companion settings
            </Link>
          </Button>
        </div>
      </Card>
    </Page>
  );
}

export function LocalFilesPage() {
  const bridge = useDesktopBridge();
  if (!bridge) return <DesktopOnlyState />;
  if (typeof bridge.listLocalRoots !== 'function' || typeof bridge.pickAndAddLocalRoot !== 'function') {
    return <DesktopUpdateRequiredState />;
  }
  return <DesktopLocalFilesWorkspace />;
}

function DesktopLocalFilesWorkspace() {
  const { db } = useStore();
  const [searchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';
  const [roots, setRoots] = useState<LocalFileRoot[]>([]);
  const [activeRootId, setActiveRootId] = useState<string>('');
  const [currentDir, setCurrentDir] = useState<string>('');
  const [listing, setListing] = useState<LocalDirListing | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const [filter, setFilter] = useState(initialQuery);
  const [showHidden, setShowHidden] = useState(false);

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [preview, setPreview] = useState<LocalFilePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [syncingMirror, setSyncingMirror] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const activeRoot = useMemo(
    () => roots.find((r) => r.id === activeRootId) ?? roots[0] ?? null,
    [roots, activeRootId],
  );

  const loadRoots = useCallback(async (preferredRootId?: string) => {
    const bridge = desktop();
    if (!bridge) return;
    try {
      const nextRoots = await bridge.listLocalRoots();
      setRoots(nextRoots);
      setActiveRootId((prev) => {
        const wanted = preferredRootId ?? prev;
        if (wanted && nextRoots.some((r) => r.id === wanted)) return wanted;
        return nextRoots[0]?.id ?? '';
      });
    } catch (err) {
      setDirError(err instanceof Error ? err.message : 'Failed to load watched folders.');
    }
  }, []);

  useEffect(() => {
    void loadRoots();
  }, [loadRoots]);

  useEffect(() => {
    if (!activeRoot) {
      setCurrentDir('');
      setListing(null);
      setSelectedFilePath(null);
      setPreview(null);
      return;
    }
    setCurrentDir(activeRoot.path);
    setSelectedFilePath(null);
    setPreview(null);
    setFilter(initialQuery);
  }, [activeRoot?.id, activeRoot?.path, initialQuery]);

  const loadDirectory = useCallback(async (dirPath: string, hidden: boolean) => {
    const bridge = desktop();
    if (!bridge || !dirPath) return;
    setLoadingDir(true);
    setDirError(null);
    try {
      const res = await bridge.listLocalDir({ dirPath, showHidden: hidden });
      setListing(res);
    } catch (err) {
      setListing(null);
      setDirError(err instanceof Error ? err.message : 'Could not read folder.');
    } finally {
      setLoadingDir(false);
    }
  }, []);

  useEffect(() => {
    if (!currentDir) return;
    void loadDirectory(currentDir, showHidden);
  }, [currentDir, showHidden, loadDirectory]);

  useEffect(() => {
    const bridge = desktop();
    if (!bridge || !selectedFilePath) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setLoadingPreview(true);
    setPreviewError(null);
    void bridge
      .readLocalFilePreview(selectedFilePath)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : 'Could not preview file.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFilePath]);

  const handleAddFolder = async () => {
    const bridge = desktop();
    if (!bridge || pickingFolder) return;
    setPickingFolder(true);
    setNotice(null);
    setDirError(null);
    try {
      const res = await bridge.pickAndAddLocalRoot();
      setRoots(res.roots);
      if (!res.canceled && res.root) {
        setActiveRootId(res.root.id);
        setNotice(`Watching ${res.root.label} (${res.root.path})`);
      }
    } catch (err) {
      setDirError(err instanceof Error ? err.message : 'Could not add watched folder.');
    } finally {
      setPickingFolder(false);
    }
  };

  const handleRemoveRoot = async (root: LocalFileRoot) => {
    const bridge = desktop();
    if (!bridge) return;
    setNotice(null);
    try {
      const res = await bridge.removeLocalRoot(root.id);
      setRoots(res.roots);
      if (activeRootId === root.id) {
        setActiveRootId(res.roots[0]?.id ?? '');
      }
    } catch (err) {
      setDirError(err instanceof Error ? err.message : 'Could not remove watched folder.');
    }
  };

  const handleSyncMirror = async () => {
    const bridge = desktop();
    if (!bridge || syncingMirror) return;
    setSyncingMirror(true);
    setNotice(null);
    try {
      const res = await bridge.syncMirrorNow({ db });
      setNotice(`Mirror updated: ${res.written} written, ${res.unchanged} unchanged.`);
      await loadRoots('mirror');
      if (currentDir) await loadDirectory(currentDir, showHidden);
    } catch (err) {
      setDirError(err instanceof Error ? err.message : 'Mirror sync failed.');
    } finally {
      setSyncingMirror(false);
    }
  };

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

  const filteredEntries = useMemo(() => {
    const all = listing?.entries ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return all;
    return all.filter((e) => e.name.toLowerCase().includes(q));
  }, [listing, filter]);

  return (
    <div className="page scroll job-page">
      <PageHeader
        crumb="On this computer"
        title="Local Files"
        actions={
          <>
            <LocalFilesOnlyBadge />
            {activeRoot?.kind === 'mirror' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={syncingMirror}
                onClick={() => void handleSyncMirror()}
              >
                <RefreshCw className={syncingMirror ? 'size-3.5 animate-spin' : 'size-3.5'} />
                {syncingMirror ? 'Syncing mirror…' : 'Sync mirror'}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pickingFolder}
              onClick={() => void handleAddFolder()}
            >
              <FolderPlus className="size-3.5" />
              {pickingFolder ? 'Choosing folder…' : 'Watch folder'}
            </Button>
          </>
        }
      />

      <div className="detail flex flex-col gap-3">
        {/* Watched folder pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {roots.map((root) => {
            const active = root.id === activeRoot?.id;
            return (
              <div
                key={root.id}
                title={root.path}
                className={cn(
                  'inline-flex items-center rounded-md border text-xs transition-colors',
                  active
                    ? 'border-primary/40 bg-primary/10 font-medium text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                )}
              >
                <button
                  type="button"
                  onClick={() => setActiveRootId(root.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5"
                >
                  {root.kind === 'mirror' ? (
                    <HardDrive className="size-3.5 text-primary" />
                  ) : (
                    <Folder className="size-3.5 text-muted-foreground" />
                  )}
                  <span>{root.label}</span>
                  {!root.exists && (
                    <span className="text-[10px] text-destructive">(missing)</span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Stop watching ${root.label}`}
                  onClick={() => void handleRemoveRoot(root)}
                  className="mr-1 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
        </div>

        {notice && (
          <div className="rounded-lg border border-border bg-muted/60 px-3.5 py-2 text-xs text-foreground">
            {notice}
          </div>
        )}

        {dirError && roots.length === 0 && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2 text-xs text-destructive">
            {dirError}
          </div>
        )}

        {roots.length === 0 ? (
          <Card className="items-center gap-3 p-8 text-center">
            <HardDrive className="size-8 text-muted-foreground" />
            <div className="space-y-1">
              <div className="text-sm font-semibold text-foreground">No watched folders yet</div>
              <p className="max-w-md text-xs text-muted-foreground">
                Pick specific folders on your computer (such as your BuildTrack Mirror, local Dropbox Jobs
                folder, or Downloads) so BuildTrack only sees what you allow.
              </p>
            </div>
            <Button type="button" size="sm" disabled={pickingFolder} onClick={() => void handleAddFolder()}>
              <FolderPlus className="size-4" />
              {pickingFolder ? 'Choosing folder…' : 'Watch a folder'}
            </Button>
          </Card>
        ) : (
          <Card className="grid min-h-[560px] grid-cols-1 gap-0 overflow-hidden py-0 lg:grid-cols-[360px_1fr]">
            {/* Left pane: breadcrumbs + filter + directory entries */}
            <div className="flex max-h-[460px] flex-col border-b border-border lg:max-h-[calc(100svh-210px)] lg:border-r lg:border-b-0">
              <div className="flex flex-col gap-2 border-b border-border bg-muted/30 p-3">
                <div className="flex flex-wrap items-center gap-1 text-xs">
                  {breadcrumbs.map((crumb, idx) => (
                    <span key={crumb.path} className="inline-flex items-center gap-1">
                      {idx > 0 && <ChevronRight className="size-3 text-muted-foreground" />}
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentDir(crumb.path);
                          setSelectedFilePath(null);
                        }}
                        className={cn(
                          'max-w-36 truncate rounded px-1 py-0.5 hover:bg-muted',
                          idx === breadcrumbs.length - 1
                            ? 'font-medium text-foreground'
                            : 'text-muted-foreground',
                        )}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="min-w-0 flex-1">
                    <SearchInput
                      value={filter}
                      onChange={setFilter}
                      placeholder="Filter this folder…"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={showHidden ? 'secondary' : 'outline'}
                    className="h-8 shrink-0 gap-1 px-2 text-xs"
                    title="Show hidden files and folders (e.g. .agents/skills)"
                    onClick={() => setShowHidden((v) => !v)}
                  >
                    <Eye className="size-3.5" />
                    Hidden
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="size-8 shrink-0"
                    aria-label="Refresh folder"
                    disabled={loadingDir}
                    onClick={() => currentDir && void loadDirectory(currentDir, showHidden)}
                  >
                    <RefreshCw className={loadingDir ? 'size-3.5 animate-spin' : 'size-3.5'} />
                  </Button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {dirError ? (
                  <div className="p-4 text-xs text-destructive">{dirError}</div>
                ) : filteredEntries.length === 0 && !loadingDir ? (
                  <div className="p-6">
                    <Empty>
                      {filter ? 'No files match this filter.' : 'This folder is empty.'}
                    </Empty>
                  </div>
                ) : (
                  filteredEntries.map((entry) => {
                    const selected = !entry.isDir && entry.path === selectedFilePath;
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          if (entry.isDir) {
                            setCurrentDir(entry.path);
                            setSelectedFilePath(null);
                            setFilter('');
                          } else {
                            setSelectedFilePath(entry.path);
                          }
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 border-b border-border px-3.5 py-2.5 text-left transition-colors',
                          selected ? 'bg-primary/10' : 'hover:bg-muted/50',
                        )}
                      >
                        <EntryIcon entry={entry} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground">{entry.name}</div>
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

            {/* Right pane: file preview + workflow actions */}
            <LocalFilePreviewPane
              preview={preview}
              loading={loadingPreview}
              error={previewError}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
