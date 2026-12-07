// Live mail sync progress hook and progress bar card shared across Local Companion settings,
// sidebar, status corner, and Email Triage.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import type { MailSyncProgress } from '../desktop';
import { useDesktopBridge } from '../useDesktop';

const TRIAGE_CHANGED_EVENT = 'buildtrack:triage-changed';

export const IDLE_MAIL_SYNC_PROGRESS: MailSyncProgress = {
  active: false,
  provider: null,
  phase: 'idle',
  folder: null,
  processed: 0,
  total: 0,
  messagesSynced: 0,
  threadsSynced: 0,
  ignoredSkipped: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
};

function progressPercent(processed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((processed / total) * 100)));
}

function activePhaseHeadline(progress: MailSyncProgress): string {
  switch (progress.phase) {
    case 'testing':
      return 'Checking IMAP & SMTP credentials…';
    case 'connecting':
      return 'Connecting to your mailbox…';
    case 'scanning':
      return `Scanning ${progress.folder || 'mailbox'} headers…`;
    case 'downloading': {
      const folder = progress.folder || 'mail';
      if (progress.total > 0) {
        const pct = progressPercent(progress.processed, progress.total);
        return `Downloading ${folder} · ${progress.processed} of ${progress.total} messages (${pct}%)`;
      }
      return `Downloading ${folder}…`;
    }
    case 'saving': {
      const count = progress.total || progress.processed;
      return count > 0 ? `Saving ${count} messages locally…` : 'Saving messages locally…';
    }
    default:
      return 'Syncing mail…';
  }
}

export function useMailSyncProgress(): MailSyncProgress {
  const bridge = useDesktopBridge();
  const [progress, setProgress] = useState<MailSyncProgress>(IDLE_MAIL_SYNC_PROGRESS);
  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (!bridge) {
      setProgress(IDLE_MAIL_SYNC_PROGRESS);
      return;
    }
    let mounted = true;

    const applyProgress = (next: MailSyncProgress) => {
      if (!mounted || !next) return;
      if (wasActiveRef.current && !next.active && next.phase === 'done') {
        window.dispatchEvent(new Event(TRIAGE_CHANGED_EVENT));
      }
      wasActiveRef.current = next.active;
      setProgress(next);
    };

    if (typeof bridge.getMailSyncProgress === 'function') {
      void bridge
        .getMailSyncProgress()
        .then(applyProgress)
        .catch(() => {});
    }

    const unsubscribe =
      typeof bridge.onMailSyncProgress === 'function'
        ? bridge.onMailSyncProgress(applyProgress)
        : undefined;

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [bridge]);

  useEffect(() => {
    if (
      !bridge ||
      !progress.active ||
      typeof bridge.onMailSyncProgress === 'function' ||
      typeof bridge.getMailSyncProgress !== 'function'
    ) {
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => {
      void bridge
        .getMailSyncProgress()
        .then((next) => {
          if (cancelled || !next) return;
          if (wasActiveRef.current && !next.active && next.phase === 'done') {
            window.dispatchEvent(new Event(TRIAGE_CHANGED_EVENT));
          }
          wasActiveRef.current = next.active;
          setProgress(next);
        })
        .catch(() => {});
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [bridge, progress.active]);

  return progress;
}

export function MailSyncProgressCard({
  progress,
  compact = false,
  showTriageLink = false,
}: {
  progress: MailSyncProgress;
  compact?: boolean;
  showTriageLink?: boolean;
}) {
  if (!progress.active && progress.phase === 'idle') return null;

  if (progress.active) {
    const determinate =
      (progress.phase === 'downloading' || progress.phase === 'saving') && progress.total > 0;
    const pct = progressPercent(progress.processed, progress.total);

    return (
      <div
        role="status"
        aria-live="polite"
        className={
          compact
            ? 'space-y-2 rounded-lg border bg-muted/40 px-3.5 py-2.5'
            : 'space-y-2.5 rounded-lg border bg-muted/40 px-3.5 py-3'
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--primary)]" />
            <span className="truncate">{activePhaseHeadline(progress)}</span>
          </div>
          {progress.ignoredSkipped > 0 && (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              Skipped {progress.ignoredSkipped} muted
            </span>
          )}
        </div>

        <div
          role="progressbar"
          aria-label="Mail sync progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={determinate ? pct : undefined}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          {determinate ? (
            <div
              className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200"
              style={{ width: `${pct}%` }}
            />
          ) : (
            <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--primary)]" />
          )}
        </div>

        {!compact && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            First sync downloads recent mail (last 30 days, up to 500 per folder) and usually takes
            15–60 seconds. You can leave this page and keep working — syncing continues in the
            background.
          </p>
        )}
      </div>
    );
  }

  if (progress.phase === 'done') {
    const summary =
      progress.messagesSynced > 0
        ? `Mail synced · ${progress.messagesSynced} new ${progress.messagesSynced === 1 ? 'message' : 'messages'} across ${progress.threadsSynced} ${progress.threadsSynced === 1 ? 'thread' : 'threads'}`
        : 'Inbox up to date';

    return (
      <div
        role="status"
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-xs"
      >
        <div className="flex min-w-0 items-center gap-2 text-[var(--success-strong)]">
          <CheckCircle2 className="size-4 shrink-0" />
          <span className="font-medium">{summary}</span>
          {progress.ignoredSkipped > 0 && (
            <span className="text-muted-foreground">
              · Skipped {progress.ignoredSkipped} muted
            </span>
          )}
        </div>
        {showTriageLink && (
          <Link
            to="/email"
            className="shrink-0 font-medium text-[var(--primary)] underline underline-offset-4 hover:opacity-80"
          >
            Open Email →
          </Link>
        )}
      </div>
    );
  }

  if (progress.phase === 'error' && progress.error) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
      >
        <AlertCircle className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 break-words">{progress.error}</span>
      </div>
    );
  }

  return null;
}
