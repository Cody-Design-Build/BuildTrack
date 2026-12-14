// Per-user left sidebar customization: ordering, visibility, and user-managed dividing lines.
// Pure domain & storage helpers (zero React imports) so both UI and Node tests share one source of truth.

export type SidebarNavGroup = 'operations' | 'financials' | 'insights';

export interface SidebarNavDescriptor {
  to: string;
  group: SidebarNavGroup;
  order: number;
}

export type SidebarEntry =
  | { kind: 'item'; to: string }
  | { kind: 'divider'; id: string };

export interface SidebarPreferences {
  entries: SidebarEntry[];
  hidden: string[];
}

export type ResolvedSidebarEntry<T extends SidebarNavDescriptor> =
  | { kind: 'item'; item: T }
  | { kind: 'divider'; id: string };

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_PREFIX = 'buildtrack.sidebar.nav:';
const DEFAULT_DIVIDER_ID = 'divider-default';

export function sidebarStorageKey(userId: string): string {
  const clean = userId.trim();
  return `${STORAGE_PREFIX}${clean || 'local'}`;
}

/**
 * BuildTrack's default left sidebar layout:
 * - Operations items (Home, Jobs, Tasks, Contacts, Procurement, Schedule)
 * - Financials items (Financials) — above the dividing line
 * - Dividing line
 * - Insights items (Reports, Changes) — below the dividing line
 */
export function defaultSidebarPreferences(available: readonly SidebarNavDescriptor[]): SidebarPreferences {
  const sorted = [...available].sort((a, b) => a.order - b.order);
  const above = [
    ...sorted.filter((i) => i.group === 'operations'),
    ...sorted.filter((i) => i.group === 'financials'),
  ];
  const below = sorted.filter((i) => i.group === 'insights');

  const entries: SidebarEntry[] = above.map((i) => ({ kind: 'item', to: i.to }));
  if (above.length > 0 && below.length > 0) {
    entries.push({ kind: 'divider', id: DEFAULT_DIVIDER_ID });
  }
  for (const item of below) {
    entries.push({ kind: 'item', to: item.to });
  }

  return { entries, hidden: [] };
}

/**
 * Reconciles saved user preferences against the currently available plugin nav items:
 * - Drops items whose plugin is currently off without crashing.
 * - Deduplicates entries and divider IDs.
 * - Inserts any newly-enabled items (operations/financials before the last divider, insights at the end).
 * - Preserves all user dividers in the editor so they can be moved or removed.
 */
export function reconcileSidebarPreferences(
  saved: SidebarPreferences | null | undefined,
  available: readonly SidebarNavDescriptor[],
): SidebarPreferences {
  if (!saved) return defaultSidebarPreferences(available);

  const byPath = new Map(available.map((i) => [i.to, i] as const));
  const seenItems = new Set<string>();
  const seenDividers = new Set<string>();
  const entries: SidebarEntry[] = [];

  for (const entry of saved.entries) {
    if (entry.kind === 'item') {
      if (!byPath.has(entry.to) || seenItems.has(entry.to)) continue;
      seenItems.add(entry.to);
      entries.push({ kind: 'item', to: entry.to });
    } else if (entry.kind === 'divider') {
      const id = entry.id.trim();
      if (!id || seenDividers.has(id)) continue;
      seenDividers.add(id);
      entries.push({ kind: 'divider', id });
    }
  }

  // Append any newly-available plugin nav items not yet in the saved layout.
  const defaults = defaultSidebarPreferences(available);
  const missingPrimary: SidebarNavDescriptor[] = [];
  const missingInsights: SidebarNavDescriptor[] = [];
  for (const e of defaults.entries) {
    if (e.kind !== 'item' || seenItems.has(e.to)) continue;
    const desc = byPath.get(e.to);
    if (!desc) continue;
    if (desc.group === 'insights') missingInsights.push(desc);
    else missingPrimary.push(desc);
  }

  if (missingPrimary.length > 0) {
    let lastDivider = -1;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].kind === 'divider') {
        lastDivider = i;
        break;
      }
    }
    const toInsert: SidebarEntry[] = missingPrimary.map((i) => ({ kind: 'item', to: i.to }));
    if (lastDivider >= 0) {
      entries.splice(lastDivider, 0, ...toInsert);
    } else {
      entries.push(...toInsert);
    }
  }

  for (const item of missingInsights) {
    entries.push({ kind: 'item', to: item.to });
  }

  const hidden = [...new Set(saved.hidden.filter((to) => byPath.has(to)))];
  return { entries, hidden };
}

/**
 * Resolves the exact list to render in the left sidebar:
 * hides turned-off items and collapses any leading, trailing, or back-to-back dividers.
 */
export function resolveRenderedSidebar<T extends SidebarNavDescriptor>(
  saved: SidebarPreferences | null | undefined,
  available: readonly T[],
): ResolvedSidebarEntry<T>[] {
  const reconciled = reconcileSidebarPreferences(saved, available);
  const byPath = new Map(available.map((i) => [i.to, i] as const));
  const hiddenSet = new Set(reconciled.hidden);

  const raw: ResolvedSidebarEntry<T>[] = [];
  for (const entry of reconciled.entries) {
    if (entry.kind === 'item') {
      if (hiddenSet.has(entry.to)) continue;
      const item = byPath.get(entry.to);
      if (item) raw.push({ kind: 'item', item });
    } else {
      raw.push({ kind: 'divider', id: entry.id });
    }
  }

  // Strip leading, trailing, and consecutive dividers so the sidebar never shows awkward double lines.
  const clean: ResolvedSidebarEntry<T>[] = [];
  for (const entry of raw) {
    if (entry.kind === 'divider') {
      if (clean.length === 0 || clean[clean.length - 1].kind === 'divider') continue;
    }
    clean.push(entry);
  }
  while (clean.length > 0 && clean[clean.length - 1].kind === 'divider') {
    clean.pop();
  }
  return clean;
}

/** Ordered visible nav items (no dividers), used by mobile bottom tabs. */
export function resolveVisibleSidebarItems<T extends SidebarNavDescriptor>(
  saved: SidebarPreferences | null | undefined,
  available: readonly T[],
): T[] {
  return resolveRenderedSidebar(saved, available)
    .filter((e): e is { kind: 'item'; item: T } => e.kind === 'item')
    .map((e) => e.item);
}

/** Moves an entry (item or divider) from `fromIndex` to `toIndex`. */
export function moveSidebarEntry(
  prefs: SidebarPreferences,
  fromIndex: number,
  toIndex: number,
): SidebarPreferences {
  const len = prefs.entries.length;
  if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
    return prefs;
  }
  const entries = [...prefs.entries];
  const [moved] = entries.splice(fromIndex, 1);
  entries.splice(toIndex, 0, moved);
  return { ...prefs, entries };
}

/** Turns a sidebar item on (`visible = true`) or off (`visible = false`). */
export function toggleSidebarItem(
  prefs: SidebarPreferences,
  to: string,
  visible: boolean,
): SidebarPreferences {
  const hidden = visible
    ? prefs.hidden.filter((x) => x !== to)
    : [...new Set([...prefs.hidden, to])];
  return { ...prefs, hidden };
}

/** Generates a unique divider id not already present in `prefs.entries`. */
export function nextDividerId(prefs: SidebarPreferences): string {
  const used = new Set(
    prefs.entries
      .filter((e): e is { kind: 'divider'; id: string } => e.kind === 'divider')
      .map((e) => e.id),
  );
  let n = 1;
  while (used.has(`divider-${n}`)) n += 1;
  return `divider-${n}`;
}

/** Adds a new dividing line at `insertIndex` (defaults to the end of the list). */
export function addSidebarDivider(
  prefs: SidebarPreferences,
  insertIndex?: number,
): { prefs: SidebarPreferences; id: string } {
  const id = nextDividerId(prefs);
  const entries = [...prefs.entries];
  const idx =
    insertIndex === undefined
      ? entries.length
      : Math.max(0, Math.min(entries.length, insertIndex));
  entries.splice(idx, 0, { kind: 'divider', id });
  return { prefs: { ...prefs, entries }, id };
}

/** Removes a dividing line by its id. */
export function removeSidebarDivider(prefs: SidebarPreferences, dividerId: string): SidebarPreferences {
  const entries = prefs.entries.filter((e) => !(e.kind === 'divider' && e.id === dividerId));
  if (entries.length === prefs.entries.length) return prefs;
  return { ...prefs, entries };
}

/** Structural comparison (divider ids ignored so a re-added divider in the exact default spot counts as matching). */
export function sameSidebarPreferences(a: SidebarPreferences, b: SidebarPreferences): boolean {
  if (a.entries.length !== b.entries.length) return false;
  for (let i = 0; i < a.entries.length; i += 1) {
    const ea = a.entries[i];
    const eb = b.entries[i];
    if (ea.kind !== eb.kind) return false;
    if (ea.kind === 'item' && eb.kind === 'item' && ea.to !== eb.to) return false;
  }
  if (a.hidden.length !== b.hidden.length) return false;
  const hiddenB = new Set(b.hidden);
  return a.hidden.every((x) => hiddenB.has(x));
}

function parsePreferences(raw: string | null): SidebarPreferences | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.entries)) return null;
    const entries: SidebarEntry[] = [];
    for (const item of obj.entries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      if (e.kind === 'item' && typeof e.to === 'string' && e.to.trim()) {
        entries.push({ kind: 'item', to: e.to });
      } else if (e.kind === 'divider' && typeof e.id === 'string' && e.id.trim()) {
        entries.push({ kind: 'divider', id: e.id });
      }
    }
    const hidden = Array.isArray(obj.hidden)
      ? obj.hidden.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    return { entries, hidden };
  } catch {
    return null;
  }
}

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readSidebarPreferences(
  userId: string,
  storage: StorageLike | null = browserStorage(),
): SidebarPreferences | null {
  if (!storage) return null;
  try {
    return parsePreferences(storage.getItem(sidebarStorageKey(userId)));
  } catch {
    return null;
  }
}

export function writeSidebarPreferences(
  userId: string,
  prefs: SidebarPreferences | null,
  storage: StorageLike | null = browserStorage(),
): void {
  if (!storage) return;
  const key = sidebarStorageKey(userId);
  try {
    if (prefs === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(prefs));
    }
  } catch {
    /* storage unavailable or quota exceeded */
  }
}
