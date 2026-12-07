// Browser cloud sync driver for per-user private mail metadata (`public.user_mail_state`).
// Syncs deterministic mail rules, explicit thread-to-record links, and triage watermarks across
// a signed-in user's own Local Companion installs without ever uploading raw email content.
import { useEffect, useSyncExternalStore } from 'react';
import { cloud, currentCompany } from './cloud';
import {
  MAIL_STATE_SYNC_EVENT_SOURCE,
  syncUserMailStateOnce,
  type ImportMailStateResult,
  type MailStateCloudClient,
  type SyncUserMailStateOnceResult,
} from './core/mail-state-sync';
import { desktop } from './desktop';
import { useDesktopBridge } from './useDesktop';

export {
  MAIL_STATE_SYNC_EVENT_SOURCE,
  syncUserMailStateOnce,
  type SyncUserMailStateOnceResult,
};

const TRIAGE_CHANGED_EVENT = 'buildtrack:triage-changed';
const FOCUS_THROTTLE_MS = 10_000;
const TRIAGE_DEBOUNCE_MS = 400;
const BACKGROUND_INTERVAL_MS = 60_000;

export type MailStateSyncPhase =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'local-only'
  | 'migration-pending'
  | 'error';

export interface MailStateSyncSummary {
  pushed: number;
  applied: number;
  rulesAdded: number;
  rulesDeleted: number;
  linksAdded: number;
  linksRemoved: number;
  watermarksApplied: number;
}

export interface MailStateSyncSnapshot {
  phase: MailStateSyncPhase;
  lastSyncedAt: string | null;
  lastSummary: MailStateSyncSummary | null;
  error: string | null;
}

let snapshot: MailStateSyncSnapshot = {
  phase: cloud ? 'idle' : 'local-only',
  lastSyncedAt: null,
  lastSummary: null,
  error: null,
};

const listeners = new Set<() => void>();
let inFlight: Promise<MailStateSyncSnapshot> | null = null;
let lastSyncFinishedAt = 0;
let autoPausedReason: 'migration-pending' | 'companion-outdated' | null = null;

function setSnapshot(next: MailStateSyncSnapshot): void {
  snapshot = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

function summarize(pushed: number, applied: number, importResult: ImportMailStateResult): MailStateSyncSummary {
  return {
    pushed,
    applied,
    rulesAdded: importResult.rulesAdded,
    rulesDeleted: importResult.rulesDeleted,
    linksAdded: importResult.linksAdded,
    linksRemoved: importResult.linksRemoved,
    watermarksApplied: importResult.watermarksApplied,
  };
}

async function resolveCurrentUserId(): Promise<string | null> {
  if (!cloud) return null;
  try {
    const { data: sessionData } = await cloud.auth.getSession();
    const fromSession = sessionData.session?.user?.id;
    if (fromSession) return fromSession;
    const { data: userData } = await cloud.auth.getUser();
    return userData.user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Triggers a two-way mail metadata sync pass between Local Companion and Supabase.
 * Deduplicates concurrent calls; when `force` is false, respects backoff if the database
 * migration is pending or Local Companion is an older build without mail-state RPCs.
 */
export async function triggerMailStateSync(force = false): Promise<MailStateSyncSnapshot> {
  if (inFlight) return inFlight;

  const bridge = desktop();
  const companyId = currentCompany();
  if (!cloud || !companyId) {
    setSnapshot({
      ...snapshot,
      phase: 'local-only',
      error: null,
    });
    return snapshot;
  }

  if (!bridge) {
    return snapshot;
  }

  if (!force && autoPausedReason !== null) {
    return snapshot;
  }

  const run = (async (): Promise<MailStateSyncSnapshot> => {
    const userId = await resolveCurrentUserId();
    if (!userId) {
      setSnapshot({
        ...snapshot,
        phase: 'local-only',
        error: null,
      });
      return snapshot;
    }

    setSnapshot({
      ...snapshot,
      phase: 'syncing',
      error: null,
    });

    try {
      const result = await syncUserMailStateOnce({
        cloud: cloud as unknown as MailStateCloudClient,
        companyId,
        userId,
        bridge,
      });

      if (result.status === 'migration-pending') {
        autoPausedReason = 'migration-pending';
        setSnapshot({
          phase: 'migration-pending',
          lastSyncedAt: snapshot.lastSyncedAt,
          lastSummary: snapshot.lastSummary,
          error: result.error,
        });
        return snapshot;
      }

      if (result.status === 'companion-outdated') {
        autoPausedReason = 'companion-outdated';
        setSnapshot({
          phase: 'local-only',
          lastSyncedAt: snapshot.lastSyncedAt,
          lastSummary: snapshot.lastSummary,
          error: result.error,
        });
        return snapshot;
      }

      autoPausedReason = null;
      lastSyncFinishedAt = Date.now();
      setSnapshot({
        phase: 'synced',
        lastSyncedAt: result.syncedAt,
        lastSummary: summarize(result.pushed, result.applied, result.importResult),
        error: null,
      });
      return snapshot;
    } catch (err) {
      lastSyncFinishedAt = Date.now();
      const message = err instanceof Error ? err.message : String(err);
      setSnapshot({
        phase: 'error',
        lastSyncedAt: snapshot.lastSyncedAt,
        lastSummary: snapshot.lastSummary,
        error: message || 'Could not sync mail rules.',
      });
      return snapshot;
    } finally {
      inFlight = null;
    }
  })();

  inFlight = run;
  return run;
}

/** Reactive subscription to cross-computer mail metadata sync status. */
export function useMailStateSyncStatus(): MailStateSyncSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
    () => snapshot,
  );
}

/**
 * Mounts automatic cross-computer mail metadata sync in the app shell when both cloud and
 * Local Companion are connected:
 * - runs on initial connect / company switch;
 * - runs on window focus (throttled to at most once every 10 seconds);
 * - runs on `buildtrack:triage-changed` (debounced 400ms, skipping self-dispatched sync events);
 * - runs every 60 seconds in the background while the tab is visible.
 */
export function useAutoMailStateSync(): void {
  const bridge = useDesktopBridge();
  const companyId = currentCompany();

  useEffect(() => {
    if (!cloud || !companyId || !bridge) {
      if (!cloud || !companyId) {
        setSnapshot({
          phase: 'local-only',
          lastSyncedAt: null,
          lastSummary: null,
          error: null,
        });
      }
      return;
    }

    autoPausedReason = null;
    void triggerMailStateSync(false);

    let debounceTimer: number | undefined;

    const scheduleDebouncedSync = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void triggerMailStateSync(false);
      }, TRIAGE_DEBOUNCE_MS);
    };

    const onTriageChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      if (detail?.source === MAIL_STATE_SYNC_EVENT_SOURCE) return;
      scheduleDebouncedSync();
    };

    const onFocus = () => {
      if (Date.now() - lastSyncFinishedAt < FOCUS_THROTTLE_MS) return;
      void triggerMailStateSync(false);
    };

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void triggerMailStateSync(false);
    }, BACKGROUND_INTERVAL_MS);

    window.addEventListener(TRIAGE_CHANGED_EVENT, onTriageChanged);
    window.addEventListener('focus', onFocus);

    return () => {
      window.clearTimeout(debounceTimer);
      window.clearInterval(intervalId);
      window.removeEventListener(TRIAGE_CHANGED_EVENT, onTriageChanged);
      window.removeEventListener('focus', onFocus);
    };
  }, [bridge, companyId]);
}
