// The status corner in the sidebar footer: which build is running, whether the shared
// data is connected, and whether a newer web build is available.
import { createContext, useContext, type ReactNode, useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCloudStatus, type CloudStatus } from '../cloud';
import { cn } from '@/lib/utils';
import { DEMO } from '../demo';


const CHECK_EVERY = 60 * 1000;

const DOT: Record<CloudStatus, string> = {
  local: 'bg-muted-foreground/50',
  connecting: 'bg-amber-500',
  online: 'bg-emerald-500',
  saving: 'bg-sky-500 animate-pulse',
  offline: 'bg-amber-500',
  error: 'bg-red-500',
  outdated: 'bg-red-500',
};
const LABEL: Record<CloudStatus, string> = {
  local: 'This browser only',
  connecting: 'Connecting…',
  online: 'Connected',
  saving: 'Saving…',
  offline: 'Offline — saves when back online',
  error: 'Couldn’t save — retrying',
  outdated: 'Couldn’t save — the database needs an update',
};
const ENV: Record<string, string> = { production: 'Live', preview: 'Preview', development: 'Development', local: 'Local' };

function formatBuildDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}.${m}.${day}`;
}

/** Notices when the server has a different build from the one running here. */
function useUpdateAvailable() {
  const [available, setAvailable] = useState(false);
  const [checking, setChecking] = useState(false);

  const checkNow = useCallback(async () => {
    if (__BUILD__.env === 'local' && import.meta.env.DEV) return;
    setChecking(true);
    try {
      const res = await fetch('/version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const live = (await res.json()) as typeof __BUILD__;
      if (live.commit) setAvailable(live.commit !== __BUILD__.commit);
    } catch {
      /* offline: try again later */
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (__BUILD__.env === 'local' && import.meta.env.DEV) return; // the dev server reloads by itself
    const timer = window.setInterval(() => void checkNow(), CHECK_EVERY);
    const onFocus = () => {
      if (document.visibilityState === 'visible') void checkNow();
    };
    document.addEventListener('visibilitychange', onFocus);
    void checkNow();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [checkNow]);

  return { available, checking, checkNow };
}

const UpdateContext = createContext<ReturnType<typeof useUpdateAvailable> | null>(null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const update = useUpdateAvailable();
  return <UpdateContext.Provider value={update}>{children}</UpdateContext.Provider>;
}

export function UpdateButton({ compact, className }: { compact?: boolean; className?: string }) {
  const update = useContext(UpdateContext);
  if (!update?.available) return null;
  return (
    <button
      type="button"
      aria-label="Update" title="Update" onClick={() => window.location.reload()}
      className={cn('inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90', className)}
    >
      <RefreshCw className="size-3.5" /> {!compact && 'Update'}
    </button>
  );
}

export function StatusCorner({ collapsed }: { collapsed: boolean }) {
  const { status, error } = useCloudStatus();
  const update = useContext(UpdateContext);
  if (!update) return null;
  const { available: webUpdate, checking, checkNow } = update;
  const env = DEMO ? 'Demo' : ENV[__BUILD__.env] ?? __BUILD__.env;
  const buildDate = formatBuildDate(__BUILD__.built);
  const hasCommit = !!__BUILD__.commit && __BUILD__.commit !== 'unknown';
  const badgeLabel = hasCommit
    ? (buildDate ? `${buildDate} · ${__BUILD__.commit}` : __BUILD__.commit)
    : `v${__BUILD__.version}`;

  return (
    <div className={cn('flex items-center gap-1', collapsed ? 'flex-col' : 'min-w-0 flex-1 flex-row-reverse justify-between')}>
      <UpdateButton compact={collapsed} />
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Build ${badgeLabel}, ${LABEL[status]}`}
            title={badgeLabel + ' · ' + LABEL[status]}
            className="inline-flex min-w-0 h-8 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          >
            <span className={cn('size-2 shrink-0 rounded-full', DOT[status])} />
            {!collapsed && <span className="truncate font-mono">{webUpdate ? __BUILD__.commit : badgeLabel}</span>}
            {!collapsed && !webUpdate && (DEMO || __BUILD__.env !== 'production') && (
              <span className="rounded bg-muted px-1 font-medium uppercase tracking-wide text-[10px]">{env}</span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-80 max-w-[95vw] text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted-foreground">Build</dt>
            <dd className="font-mono">
              {__BUILD__.commit}
              {__BUILD__.branch && __BUILD__.branch !== 'main' ? ` · ${__BUILD__.branch}` : ''}
            </dd>
            {__BUILD__.message && (
              <>
                <dt className="text-muted-foreground">Latest</dt>
                <dd className="text-xs leading-snug text-foreground">{__BUILD__.message}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Built</dt>
            <dd>{new Date(__BUILD__.built).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</dd>
            <dt className="text-muted-foreground">Running</dt>
            <dd>{env}</dd>
            <dt className="text-muted-foreground">Data</dt>
            <dd className="flex items-center gap-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', DOT[status])} />
              {status === 'local' ? (DEMO ? 'Sample data, this browser only' : 'This browser only') : `Shared · ${LABEL[status]}`}
            </dd>
          </dl>
          {(status === 'error' || status === 'outdated') && error && <p className="mt-2 break-words text-xs text-destructive">{error}</p>}
          <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-xs text-muted-foreground">
            <span>{webUpdate ? 'A newer build is live.' : 'You’re on the latest build.'}</span>
            {webUpdate ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="font-medium text-primary hover:underline"
              >
                Reload
              </button>
            ) : (
              !(__BUILD__.env === 'local' && import.meta.env.DEV) && (
                <button
                  type="button"
                  disabled={checking}
                  onClick={() => void checkNow()}
                  className="font-medium text-primary hover:underline disabled:opacity-50"
                >
                  {checking ? 'Checking…' : 'Check now'}
                </button>
              )
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
