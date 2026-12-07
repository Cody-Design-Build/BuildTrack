// The status corner in the top bar: which version is running, whether the shared
// data is connected, and whether a newer web build or Local Companion release is available.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Globe, Laptop, Loader2, RefreshCw, Settings } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCloudStatus, type CloudStatus } from '../cloud';
import { type DesktopBridge, type DesktopUpdateState } from '../desktop';
import { useDesktopBridge } from '../useDesktop';
import { cn } from '@/lib/utils';
import { DEMO } from '../demo';
import { DemoLinks } from './DemoNotice';
import { useMailSyncProgress } from './MailSyncStatus';

const CHECK_EVERY = 5 * 60 * 1000;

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

/** Notices when the server has a different build from the one running here. */
function useUpdateAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (__BUILD__.env === 'local' && import.meta.env.DEV) return; // the dev server reloads by itself
    let stop = false;
    const check = async () => {
      try {
        const res = await fetch('/version.json', { cache: 'no-store' });
        if (!res.ok) return;
        const live = (await res.json()) as typeof __BUILD__;
        if (!stop && live.commit !== __BUILD__.commit) setAvailable(true);
      } catch {
        /* offline: try again later */
      }
    };
    const timer = window.setInterval(check, CHECK_EVERY);
    const onFocus = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onFocus);
    check();
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
  return available;
}

/** Tracks BuildTrack Local Companion's release updater when supported by the installed helper. */
function useDesktopUpdateState(bridge: DesktopBridge | undefined): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    if (!bridge?.getDesktopUpdateState) {
      setState(null);
      return;
    }
    let stop = false;
    void bridge
      .getDesktopUpdateState()
      .then((initial) => {
        if (!stop) setState(initial);
      })
      .catch(() => {});
    const unsubscribe = bridge.onDesktopUpdateState?.((next) => {
      if (!stop) setState(next);
    });
    return () => {
      stop = true;
      unsubscribe?.();
    };
  }, [bridge]);
  return state;
}

export function StatusCorner() {
  const { status, error } = useCloudStatus();
  const webUpdate = useUpdateAvailable();
  const bridge = useDesktopBridge();
  const companionConnected = bridge !== undefined;
  const desktopUpdate = useDesktopUpdateState(bridge);
  const hasDesktopUpdater = Boolean(bridge?.checkDesktopUpdate && bridge?.installDesktopUpdate);
  const mailProgress = useMailSyncProgress();
  const modeLabel = companionConnected ? 'Connected on this computer' : 'Browser only';
  const mailSyncPillLabel =
    companionConnected && mailProgress.active
      ? mailProgress.total > 0
        ? `Syncing mail ${mailProgress.processed}/${mailProgress.total}`
        : 'Syncing mail…'
      : null;
  const env = DEMO ? 'Demo' : ENV[__BUILD__.env] ?? __BUILD__.env;
  const displayVersion = desktopUpdate?.currentVersion ?? __BUILD__.version;

  const desktopUpdateBusy =
    desktopUpdate?.phase === 'downloading' || desktopUpdate?.phase === 'installing';
  const desktopUpdateAvailable = desktopUpdate?.phase === 'available';

  const triggerDesktopUpdate = () => {
    void bridge?.installDesktopUpdate?.().catch(() => {});
  };
  const triggerDesktopCheck = () => {
    void bridge?.checkDesktopUpdate?.().catch(() => {});
  };

  return (
    <div className="ml-auto flex items-center gap-2">
      <DemoLinks />
      {companionConnected && (desktopUpdateAvailable || desktopUpdateBusy) ? (
        <button
          type="button"
          disabled={desktopUpdateBusy}
          onClick={triggerDesktopUpdate}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-75"
        >
          {desktopUpdateBusy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Download className="size-3.5" />
          )}
          {desktopUpdate?.phase === 'downloading'
            ? desktopUpdate.percent !== null
              ? `Updating ${desktopUpdate.percent}%`
              : 'Downloading…'
            : desktopUpdate?.phase === 'installing'
              ? desktopUpdate.installMode === 'self-replace'
                ? 'Restarting…'
                : 'Opening installer…'
              : desktopUpdate?.latestVersion
                ? `Update Companion v${desktopUpdate.latestVersion}`
                : 'Update Companion'}
        </button>
      ) : (
        webUpdate && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90"
          >
            <RefreshCw className="size-3.5" /> Update
          </button>
        )
      )}
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Version ${displayVersion}, ${mailSyncPillLabel ?? modeLabel}, ${LABEL[status]}`}
            className="inline-flex h-8 items-center gap-2 rounded-md border bg-card px-2.5 text-xs text-muted-foreground shadow-xs hover:text-foreground"
          >
            <span className={cn('size-2 rounded-full', DOT[status])} />
            <span
              title={modeLabel}
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
                companionConnected ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
              )}
            >
              {mailSyncPillLabel ? (
                <>
                  <Loader2 className="size-3 animate-spin" />
                  <span className="hidden sm:inline">{mailSyncPillLabel}</span>
                </>
              ) : companionConnected ? (
                <Laptop className="size-3" />
              ) : (
                <Globe className="size-3" />
              )}
            </span>
            <span className="hidden font-mono sm:inline">v{displayVersion}</span>
            {(DEMO || __BUILD__.env !== 'production') && (
              <span className="rounded bg-muted px-1 font-medium uppercase tracking-wide text-[10px]">{env}</span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted-foreground">Mode</dt>
            <dd className="flex items-center gap-1.5 font-medium text-foreground">
              {companionConnected ? <Laptop className="size-3.5 text-primary" /> : <Globe className="size-3.5 text-muted-foreground" />}
              {modeLabel}
            </dd>
            {companionConnected && (
              <>
                <dt className="text-muted-foreground">Companion</dt>
                <dd className="font-mono">v{displayVersion}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Web build</dt>
            <dd className="font-mono">
              {__BUILD__.commit}
              {__BUILD__.branch && __BUILD__.branch !== 'main' ? ` · ${__BUILD__.branch}` : ''}
            </dd>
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

          {companionConnected && hasDesktopUpdater ? (
            <div className="mt-3 space-y-2 border-t pt-2.5 text-xs">
              {desktopUpdate?.phase === 'available' && (
                <p className="text-foreground">
                  Local Companion <span className="font-mono font-medium">v{desktopUpdate.latestVersion}</span> is ready to install.
                </p>
              )}
              {desktopUpdate?.phase === 'downloading' && (
                <p className="text-muted-foreground">
                  Downloading {desktopUpdate.assetName ?? 'update'}
                  {desktopUpdate.percent !== null ? ` (${desktopUpdate.percent}%)` : '…'}
                </p>
              )}
              {desktopUpdate?.phase === 'installing' && (
                <p className="text-muted-foreground">
                  {desktopUpdate.installMode === 'self-replace'
                    ? 'Replacing AppImage and restarting BuildTrack Companion…'
                    : 'Opening installer…'}
                </p>
              )}
              {desktopUpdate?.phase === 'downloaded' && (
                <p className="text-foreground">
                  Opened <span className="font-mono">{desktopUpdate.assetName}</span>. Finish installing to switch to{' '}
                  <span className="font-mono">v{desktopUpdate.latestVersion}</span>.
                </p>
              )}
              {desktopUpdate?.phase === 'error' && desktopUpdate.error && (
                <p className="break-words text-destructive">{desktopUpdate.error}</p>
              )}
              {desktopUpdate?.phase === 'up-to-date' && (
                <p className="text-muted-foreground">
                  {webUpdate ? 'A newer web build is live. Click Update to reload.' : 'BuildTrack Local Companion is up to date.'}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {desktopUpdate?.phase === 'available' || desktopUpdate?.phase === 'error' ? (
                  <button
                    type="button"
                    onClick={triggerDesktopUpdate}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    <Download className="size-3" />
                    {desktopUpdate.phase === 'error'
                      ? 'Retry Companion update'
                      : `Install v${desktopUpdate.latestVersion}`}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={desktopUpdate?.phase === 'checking' || desktopUpdateBusy}
                    onClick={triggerDesktopCheck}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    {desktopUpdate?.phase === 'checking' ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RefreshCw className="size-3" />
                    )}
                    {desktopUpdate?.phase === 'checking' ? 'Checking…' : 'Check for updates'}
                  </button>
                )}
                <Link
                  to="/settings?section=companion"
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <Settings className="size-3" />
                  Settings
                </Link>
              </div>
            </div>
          ) : companionConnected ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {webUpdate ? 'A newer web build is live. Click Update to reload. ' : ''}
              Update BuildTrack Local Companion from{' '}
              <a href="/desktop" className="underline hover:text-foreground">/desktop</a> to enable 1-click updates.
            </p>
          ) : (
            <div className="mt-3 space-y-1.5 border-t pt-2.5 text-xs text-muted-foreground">
              <p>{webUpdate ? 'A newer version is live. Click Update to load it.' : 'You’re on the latest version.'}</p>
              <p>
                Need local email or files?{' '}
                <a href="/desktop" className="font-medium text-foreground underline underline-offset-2">
                  Get Local Companion
                </a>
              </p>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
