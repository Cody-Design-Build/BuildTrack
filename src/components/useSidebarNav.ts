// Live reactive hook binding per-user sidebar preferences (src/sidebarNav.ts) to React components.
import { useMemo, useSyncExternalStore } from 'react';
import { useFilesAccess } from '../useFilesAccess';
import { useStore } from '../store';
import { meOf } from '../model';
import { usePlugins } from '../plugins/registry';
import type { PluginNavItem } from '../plugins/sdk';
import {
  defaultSidebarPreferences,
  readSidebarPreferences,
  reconcileSidebarPreferences,
  resolveRenderedSidebar,
  resolveVisibleSidebarItems,
  sameSidebarPreferences,
  sidebarStorageKey,
  writeSidebarPreferences,
  type ResolvedSidebarEntry,
  type SidebarPreferences,
} from '../sidebarNav';

const listeners = new Set<() => void>();
let revision = 0;

function emit() {
  revision += 1;
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key.startsWith('buildtrack.sidebar.nav:')) {
      emit();
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getRevision() {
  return revision;
}

export function saveUserSidebarPreferences(userId: string, prefs: SidebarPreferences | null) {
  writeSidebarPreferences(userId, prefs);
  emit();
}

export function useCurrentUserId(): string {
  const { db } = useStore();
  return meOf(db)?.id || 'local';
}

export function useAvailableSidebarItems(): PluginNavItem[] {
  const plugins = usePlugins();
  const access = useFilesAccess();
  return useMemo(
    () => plugins.flatMap((p) => p.nav ?? []).filter(item => item.to !== '/files' || access === 'team' || access === 'pilot').sort((a, b) => a.order - b.order),
    [plugins, access],
  );
}

/** Full reconciled per-user sidebar preferences for the Settings → Navigation editor. */
export function useSidebarPreferences() {
  const userId = useCurrentUserId();
  const available = useAvailableSidebarItems();
  const rev = useSyncExternalStore(subscribe, getRevision, getRevision);

  const saved = useMemo(() => readSidebarPreferences(userId), [userId, rev]);
  const defaults = useMemo(() => defaultSidebarPreferences(available), [available]);
  const preferences = useMemo(
    () => reconcileSidebarPreferences(saved, available),
    [saved, available],
  );
  const isDefault = useMemo(
    () => sameSidebarPreferences(preferences, defaults),
    [preferences, defaults],
  );

  const setPreferences = (next: SidebarPreferences) => {
    // Preserve any hidden/saved entries for currently inactive plugins when saving, or store clean reconciled state.
    if (sameSidebarPreferences(next, defaults)) {
      saveUserSidebarPreferences(userId, null);
    } else {
      saveUserSidebarPreferences(userId, next);
    }
  };

  const resetPreferences = () => {
    saveUserSidebarPreferences(userId, null);
  };

  return {
    userId,
    storageKey: sidebarStorageKey(userId),
    available,
    preferences,
    isDefault,
    setPreferences,
    resetPreferences,
  };
}

/** Rendered sidebar entries (visible items + collapsed non-redundant dividers) for SidebarBody. */
export function useRenderedSidebar(): ResolvedSidebarEntry<PluginNavItem>[] {
  const userId = useCurrentUserId();
  const available = useAvailableSidebarItems();
  const rev = useSyncExternalStore(subscribe, getRevision, getRevision);

  return useMemo(() => {
    const saved = readSidebarPreferences(userId);
    return resolveRenderedSidebar(saved, available);
  }, [userId, available, rev]);
}

/** Ordered visible nav items (without dividers) for mobile BottomTabs. */
export function useVisibleSidebarItems(): PluginNavItem[] {
  const userId = useCurrentUserId();
  const available = useAvailableSidebarItems();
  const rev = useSyncExternalStore(subscribe, getRevision, getRevision);

  return useMemo(() => {
    const saved = readSidebarPreferences(userId);
    return resolveVisibleSidebarItems(saved, available);
  }, [userId, available, rev]);
}
