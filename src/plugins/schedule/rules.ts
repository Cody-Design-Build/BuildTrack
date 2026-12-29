// Pure domain rules for the Schedule plugin: UTC date math, Gantt bar dragging/resizing,
// Finish-to-Start dependency cascading (Free / Push / Shift), collapsible groups,
// theme-aware status/group color slots, and per-job line-item reordering (zero React imports).
import type { Slot } from '../../colors';
import type { ScheduleItem } from './items';
import type { ScheduleEntry } from './types';

export const DAY_MS = 86_400_000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export type BarDragMode = 'move' | 'resize-start' | 'resize-end';
export type DragDependencyMode = 'free' | 'push' | 'shift';

/** Harmonious theme color slots used for schedule groups (each theme defines its own shades in CSS). */
export const GROUP_COLOR_SLOTS: readonly Slot[] = [
  'blue',
  'teal',
  'purple',
  'orange',
  'cyan',
  'amber',
  'pink',
] as const;

export function parseYmd(s: string): number {
  if (!YMD_RE.test(s)) return NaN;
  const ms = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

export function formatYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function hasScheduleDates(entry: Pick<ScheduleEntry, 'start' | 'end'>): boolean {
  return Number.isFinite(parseYmd(entry.start)) && Number.isFinite(parseYmd(entry.end));
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const ms = parseYmd(ymd);
  if (!Number.isFinite(ms)) return ymd;
  return formatYmd(ms + Math.round(deltaDays) * DAY_MS);
}

/**
 * Computes updated `{ start, end }` after moving or resizing a Gantt bar by `deltaDays`.
 * Always preserves `start <= end` (minimum 1-day duration) and exact duration during `move`.
 */
export function applyBarDrag(
  entry: Pick<ScheduleEntry, 'start' | 'end'>,
  mode: BarDragMode,
  deltaDays: number,
): { start: string; end: string } {
  const delta = Math.round(deltaDays);
  if (delta === 0 || !hasScheduleDates(entry)) {
    return { start: entry.start, end: entry.end };
  }
  const startMs = parseYmd(entry.start);
  const endMs = Math.max(startMs, parseYmd(entry.end));

  if (mode === 'move') {
    return {
      start: formatYmd(startMs + delta * DAY_MS),
      end: formatYmd(endMs + delta * DAY_MS),
    };
  }
  if (mode === 'resize-start') {
    const nextStart = Math.min(endMs, startMs + delta * DAY_MS);
    return {
      start: formatYmd(nextStart),
      end: formatYmd(endMs),
    };
  }
  // resize-end
  const nextEnd = Math.max(startMs, endMs + delta * DAY_MS);
  return {
    start: formatYmd(startMs),
    end: formatYmd(nextEnd),
  };
}

export function isEditableEntry(item: Pick<ScheduleItem, 'itemKind'>): boolean {
  return !item.itemKind || item.itemKind === 'entry';
}

export function cleanGroupName(raw?: string): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ');
}

function compareByDateThenName(a: Pick<ScheduleEntry, 'start' | 'name'>, b: Pick<ScheduleEntry, 'start' | 'name'>): number {
  return a.start.localeCompare(b.start) || a.name.localeCompare(b.name);
}

/**
 * Orders a job's schedule items deterministically:
 * - When no schedule entry on the job has a custom `sort`, everything sorts chronologically (`start`, `name`).
 * - Once the user has reordered entries (`sort` defined on at least one entry), schedule entries render
 *   in ascending `sort` order first (with any unsorted entries trailing chronologically), followed by
 *   any overlaid read-only Projects/Tasks in chronological order.
 */
export function sortScheduleItems<T extends ScheduleItem>(items: readonly T[]): T[] {
  const hasCustomOrder = items.some((i) => isEditableEntry(i) && typeof i.sort === 'number');
  if (!hasCustomOrder) {
    return [...items].sort(compareByDateThenName);
  }
  const entries = items
    .filter((i) => isEditableEntry(i))
    .sort((a, b) => {
      const sa = typeof a.sort === 'number' ? a.sort : Number.POSITIVE_INFINITY;
      const sb = typeof b.sort === 'number' ? b.sort : Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      return compareByDateThenName(a, b);
    });
  const overlays = items.filter((i) => !isEditableEntry(i)).sort(compareByDateThenName);
  return [...entries, ...overlays];
}

/**
 * Reorders `fromEntryId` to the position of `toEntryId` within `jobId`, assigning clean sequential
 * `sort` values (0, 1, 2, …) to every schedule entry on that job.
 * When dragging an entry onto another entry in a different group, also updates its `group` to match
 * the target row so cross-group drag-and-drop works intuitively.
 */
export function reorderScheduleEntries(
  allEntries: readonly ScheduleEntry[],
  jobId: string,
  fromEntryId: string,
  toEntryId: string,
): ScheduleEntry[] {
  if (fromEntryId === toEntryId) return [...allEntries];
  const jobEntries = sortScheduleItems(allEntries.filter((e) => e.jobId === jobId));
  const fromIdx = jobEntries.findIndex((e) => e.id === fromEntryId);
  const toIdx = jobEntries.findIndex((e) => e.id === toEntryId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return [...allEntries];

  const targetGroup = cleanGroupName(jobEntries[toIdx].group);
  const reordered = [...jobEntries];
  const [moved] = reordered.splice(fromIdx, 1);
  reordered.splice(toIdx, 0, moved);

  const sortById = new Map(reordered.map((e, i) => [e.id, i] as const));
  let changed = false;
  const next = allEntries.map((entry) => {
    const nextSort = sortById.get(entry.id);
    if (nextSort === undefined) return entry;
    const isMoved = entry.id === fromEntryId;
    const currentGroup = cleanGroupName(entry.group);
    const groupChanged = isMoved && currentGroup !== targetGroup;
    if (entry.sort === nextSort && !groupChanged) return entry;
    changed = true;
    const updated: ScheduleEntry = { ...entry, sort: nextSort };
    if (groupChanged) {
      if (targetGroup) updated.group = targetGroup;
      else delete updated.group;
    }
    return updated;
  });
  return changed ? next : [...allEntries];
}

/** Moves one schedule entry up (`delta = -1`) or down (`delta = +1`) within its job (or within its group when grouped). */
export function moveScheduleEntryBy(
  allEntries: readonly ScheduleEntry[],
  jobId: string,
  entryId: string,
  delta: -1 | 1,
): ScheduleEntry[] {
  const jobEntries = sortScheduleItems(allEntries.filter((e) => e.jobId === jobId));
  const current = jobEntries.find((e) => e.id === entryId);
  if (!current) return [...allEntries];
  const myGroup = cleanGroupName(current.group);
  const hasGroups = jobEntries.some((e) => cleanGroupName(e.group) !== '');
  const scope = hasGroups ? jobEntries.filter((e) => cleanGroupName(e.group) === myGroup) : jobEntries;
  const idx = scope.findIndex((e) => e.id === entryId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= scope.length) return [...allEntries];
  return reorderScheduleEntries(allEntries, jobId, entryId, scope[targetIdx].id);
}

/** Renames a group across every entry on `jobId`. Passing empty `newName` ungroups them. */
export function renameScheduleGroup(
  allEntries: readonly ScheduleEntry[],
  jobId: string,
  oldName: string,
  newName: string,
): ScheduleEntry[] {
  const from = cleanGroupName(oldName);
  const to = cleanGroupName(newName);
  if (!from || from === to) return [...allEntries];
  return allEntries.map((e) => {
    if (e.jobId !== jobId || cleanGroupName(e.group) !== from) return e;
    const next = { ...e };
    if (to) next.group = to;
    else delete next.group;
    return next;
  });
}

/** Returns existing distinct group names on a job in display order. */
export function jobScheduleGroupNames(entries: readonly ScheduleEntry[], jobId: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of sortScheduleItems(entries.filter((x) => x.jobId === jobId))) {
    const g = cleanGroupName(e.group);
    if (g && !seen.has(g)) {
      seen.add(g);
      out.push(g);
    }
  }
  return out;
}

/**
 * Returns the `sort` value for a newly created entry on `jobId` when custom ordering is active,
 * or `undefined` when the job still uses pure date order.
 */
export function nextScheduleSort(allEntries: readonly ScheduleEntry[], jobId: string): number | undefined {
  const jobEntries = allEntries.filter((e) => e.jobId === jobId);
  const numbered = jobEntries.filter((e) => typeof e.sort === 'number');
  if (numbered.length === 0) return undefined;
  return Math.max(...numbered.map((e) => e.sort!)) + 1;
}

// ── Finish-to-Start Dependencies ─────────────────────────────────────────────────────────────

/** Returns true if adding `entryId depends on predecessorId` would create a cycle (or self-loop). */
export function wouldCreateDependencyCycle(
  jobEntries: readonly Pick<ScheduleEntry, 'id' | 'dependsOn'>[],
  entryId: string,
  predecessorId: string,
): boolean {
  if (!entryId || !predecessorId || entryId === predecessorId) return true;
  const byId = new Map(jobEntries.map((e) => [e.id, e] as const));
  // If `entryId` is already an ancestor of `predecessorId`, linking entryId -> predecessorId makes a cycle.
  const visited = new Set<string>();
  const stack = [predecessorId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === entryId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = byId.get(cur);
    for (const dep of node?.dependsOn ?? []) {
      if (!visited.has(dep)) stack.push(dep);
    }
  }
  return false;
}

/** Keeps only valid, non-cyclic predecessor IDs on the same job. */
export function sanitizeDependencies(
  jobEntries: readonly Pick<ScheduleEntry, 'id' | 'dependsOn'>[],
  entryId: string,
  candidateIds: readonly string[],
): string[] {
  const validIds = new Set(jobEntries.map((e) => e.id));
  const out: string[] = [];
  const seen = new Set<string>();
  // Simulate incrementally so multiple new edges can't form a cycle together
  const simulated = jobEntries.map((e) =>
    e.id === entryId ? { ...e, dependsOn: [] as string[] } : e,
  );
  if (!validIds.has(entryId)) {
    simulated.push({ id: entryId, dependsOn: [] });
  }
  for (const rawId of candidateIds) {
    const id = rawId.trim();
    if (!id || id === entryId || seen.has(id) || !validIds.has(id)) continue;
    if (wouldCreateDependencyCycle(simulated, entryId, id)) continue;
    seen.add(id);
    out.push(id);
    const self = simulated.find((e) => e.id === entryId);
    if (self) self.dependsOn = [...out];
  }
  return out;
}

/** Deletes a schedule entry and cleans its ID out of any other entry's `dependsOn` list. */
export function removeScheduleEntry(allEntries: readonly ScheduleEntry[], entryId: string): ScheduleEntry[] {
  return allEntries
    .filter((e) => e.id !== entryId)
    .map((e) => {
      if (!e.dependsOn?.includes(entryId)) return e;
      const filtered = e.dependsOn.filter((d) => d !== entryId);
      const next = { ...e };
      if (filtered.length > 0) next.dependsOn = filtered;
      else delete next.dependsOn;
      return next;
    });
}

export type LinkValidationReason = 'missing' | 'cross-job' | 'self' | 'duplicate' | 'cycle';

export type LinkValidation = { ok: true } | { ok: false; reason: LinkValidationReason };

/** Checks whether adding `successorId` follows `predecessorId` (Finish-to-Start) is valid on the same job. */
export function canLinkScheduleEntries(
  allEntries: readonly Pick<ScheduleEntry, 'id' | 'jobId' | 'dependsOn'>[],
  predecessorId: string,
  successorId: string,
): LinkValidation {
  if (!predecessorId || !successorId) return { ok: false, reason: 'missing' };
  if (predecessorId === successorId) return { ok: false, reason: 'self' };
  const pred = allEntries.find((e) => e.id === predecessorId);
  const succ = allEntries.find((e) => e.id === successorId);
  if (!pred || !succ) return { ok: false, reason: 'missing' };
  if (!pred.jobId || pred.jobId !== succ.jobId) return { ok: false, reason: 'cross-job' };
  if (succ.dependsOn?.includes(predecessorId)) return { ok: false, reason: 'duplicate' };
  const sameJob = allEntries.filter((e) => e.jobId === pred.jobId);
  if (wouldCreateDependencyCycle(sameJob, successorId, predecessorId)) {
    return { ok: false, reason: 'cycle' };
  }
  return { ok: true };
}

/**
 * Adds a Finish-to-Start dependency (`successorId` follows `predecessorId`) immutably without altering dates.
 * Returns the original array items unchanged when invalid (missing, cross-job, self, duplicate, or cycle).
 */
export function addScheduleDependency(
  allEntries: readonly ScheduleEntry[],
  predecessorId: string,
  successorId: string,
): ScheduleEntry[] {
  const verdict = canLinkScheduleEntries(allEntries, predecessorId, successorId);
  if (!verdict.ok) return [...allEntries];
  return allEntries.map((e) => {
    if (e.id !== successorId) return e;
    return {
      ...e,
      dependsOn: [...(e.dependsOn ?? []), predecessorId],
    };
  });
}

/** Removes a Finish-to-Start dependency (`successorId` no longer follows `predecessorId`) immutably. */
export function removeScheduleDependency(
  allEntries: readonly ScheduleEntry[],
  predecessorId: string,
  successorId: string,
): ScheduleEntry[] {
  let changed = false;
  const next = allEntries.map((e) => {
    if (e.id !== successorId || !e.dependsOn?.includes(predecessorId)) return e;
    changed = true;
    const filtered = e.dependsOn.filter((id) => id !== predecessorId);
    const updated = { ...e };
    if (filtered.length > 0) updated.dependsOn = filtered;
    else delete updated.dependsOn;
    return updated;
  });
  return changed ? next : [...allEntries];
}

/**
 * Computes date overrides `{ start, end }` for the dragged bar AND any downstream linked entries
 * according to the global `depMode` (`'free' | 'push' | 'shift'`).
 */
export function computeDragCascade(
  jobEntries: readonly ScheduleEntry[],
  entryId: string,
  mode: BarDragMode,
  deltaDays: number,
  depMode: DragDependencyMode,
): Map<string, { start: string; end: string }> {
  const overrides = new Map<string, { start: string; end: string }>();
  const target = jobEntries.find((e) => e.id === entryId);
  if (!target || !hasScheduleDates(target)) return overrides;

  const moved = applyBarDrag(target, mode, deltaDays);
  overrides.set(entryId, moved);

  if (depMode === 'free' || (moved.start === target.start && moved.end === target.end)) {
    return overrides;
  }

  // Build adjacency: predecessorId -> dependent entries
  const childrenOf = new Map<string, ScheduleEntry[]>();
  for (const e of jobEntries) {
    for (const pred of e.dependsOn ?? []) {
      const list = childrenOf.get(pred) ?? [];
      list.push(e);
      childrenOf.set(pred, list);
    }
  }

  if (depMode === 'shift') {
    const shiftDelta = Math.round((parseYmd(moved.end) - parseYmd(target.end)) / DAY_MS);
    if (shiftDelta === 0) return overrides;
    const visited = new Set<string>([entryId]);
    const queue: string[] = [entryId];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      for (const child of childrenOf.get(curId) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        if (hasScheduleDates(child)) {
          overrides.set(child.id, applyBarDrag(child, 'move', shiftDelta));
        }
        queue.push(child.id);
      }
    }
    return overrides;
  }

  // depMode === 'push': push overlapping downstream dependents forward (Finish-to-Start, next day)
  const queue: string[] = [entryId];
  const maxSteps = Math.max(20, jobEntries.length * jobEntries.length + 10);
  let steps = 0;

  while (queue.length > 0 && steps < maxSteps) {
    steps += 1;
    const parentId = queue.shift()!;
    const parentOrig = jobEntries.find((e) => e.id === parentId);
    if (!parentOrig) continue;
    const parentDates = overrides.get(parentId) ?? { start: parentOrig.start, end: parentOrig.end };
    if (!hasScheduleDates(parentDates)) continue;
    const minChildStartMs = parseYmd(parentDates.end) + DAY_MS;

    for (const child of childrenOf.get(parentId) ?? []) {
      if (child.id === entryId || !hasScheduleDates(child)) continue;
      const curDates = overrides.get(child.id) ?? { start: child.start, end: child.end };
      const curStartMs = parseYmd(curDates.start);
      if (curStartMs < minChildStartMs) {
        const pushDays = Math.round((minChildStartMs - curStartMs) / DAY_MS);
        overrides.set(child.id, applyBarDrag(curDates, 'move', pushDays));
        queue.push(child.id);
      }
    }
  }

  return overrides;
}

/** Applies a drag + dependency cascade immutably onto `allEntries`. */
export function applyDragCascadeToEntries(
  allEntries: readonly ScheduleEntry[],
  jobId: string,
  entryId: string,
  mode: BarDragMode,
  deltaDays: number,
  depMode: DragDependencyMode,
): ScheduleEntry[] {
  const jobEntries = allEntries.filter((e) => e.jobId === jobId);
  const overrides = computeDragCascade(jobEntries, entryId, mode, deltaDays, depMode);
  if (overrides.size === 0) return [...allEntries];
  let changed = false;
  const next = allEntries.map((e) => {
    const patch = overrides.get(e.id);
    if (!patch || (e.start === patch.start && e.end === patch.end)) return e;
    changed = true;
    return { ...e, start: patch.start, end: patch.end };
  });
  return changed ? next : [...allEntries];
}

// ── Collapsible Group Sections & Theme-Aware Colors ──────────────────────────────────────────

export interface ScheduleGroupSection {
  key: string;
  name: string;
  grouped: boolean;
  colorSlot: Slot;
  items: ScheduleItem[];
  start: string;
  end: string;
  progress: number;
}

export function groupColorSlot(groupIndex: number): Slot {
  return GROUP_COLOR_SLOTS[groupIndex % GROUP_COLOR_SLOTS.length];
}

/**
 * Organizes a job's ordered schedule items into collapsible phase sections.
 * - If no entry uses `group`, returns a single flat ungrouped section (`grouped: false`).
 * - If any entry uses `group`, groups entries by group name (preserving first-seen order),
 *   assigns each group a theme-aware color slot, and places any ungrouped entries/overlays
 *   into a clean trailing section if present.
 */
export function buildJobScheduleSections(
  orderedItems: readonly ScheduleItem[],
  dateOverrides?: ReadonlyMap<string, { start: string; end: string }>,
): ScheduleGroupSection[] {
  const hasAnyGroup = orderedItems.some((i) => isEditableEntry(i) && cleanGroupName(i.group) !== '');
  const spanOf = (items: readonly ScheduleItem[]) => {
    let start = '';
    let end = '';
    for (const item of items) {
      const dates = dateOverrides?.get(item.id) ?? item;
      if (!hasScheduleDates(dates)) continue;
      if (!start || dates.start < start) start = dates.start;
      if (!end || dates.end > end) end = dates.end;
    }
    const progress = items.length ? Math.round(items.reduce((s, i) => s + i.progress, 0) / items.length) : 0;
    return { start, end, progress };
  };

  if (!hasAnyGroup) {
    return [
      {
        key: '__all__',
        name: '',
        grouped: false,
        colorSlot: 'blue',
        items: [...orderedItems],
        ...spanOf(orderedItems),
      },
    ];
  }

  const byGroup = new Map<string, ScheduleItem[]>();
  const ungrouped: ScheduleItem[] = [];
  const overlays: ScheduleItem[] = [];

  for (const item of orderedItems) {
    if (!isEditableEntry(item)) {
      overlays.push(item);
      continue;
    }
    const g = cleanGroupName(item.group);
    if (!g) {
      ungrouped.push(item);
      continue;
    }
    const list = byGroup.get(g) ?? [];
    list.push(item);
    byGroup.set(g, list);
  }

  const sections: ScheduleGroupSection[] = [];
  let idx = 0;
  for (const [name, items] of byGroup.entries()) {
    sections.push({
      key: `group:${name}`,
      name,
      grouped: true,
      colorSlot: groupColorSlot(idx),
      items,
      ...spanOf(items),
    });
    idx += 1;
  }

  if (ungrouped.length > 0) {
    sections.push({
      key: '__ungrouped__',
      name: 'General',
      grouped: true,
      colorSlot: 'gray',
      items: ungrouped,
      ...spanOf(ungrouped),
    });
  }

  if (overlays.length > 0) {
    sections.push({
      key: '__overlays__',
      name: 'Projects & Tasks',
      grouped: true,
      colorSlot: 'purple',
      items: overlays,
      ...spanOf(overlays),
    });
  }

  return sections;
}

export type ScheduleBarState = 'done' | 'late' | 'active' | 'project' | 'task-open' | 'task-done';

export function scheduleBarState(
  item: Pick<ScheduleItem, 'itemKind' | 'progress' | 'start' | 'end'>,
  today: string,
): ScheduleBarState {
  if (item.itemKind === 'project') return 'project';
  if (item.itemKind === 'task') return item.progress === 100 ? 'task-done' : 'task-open';
  if (item.progress === 100) return 'done';
  if (hasScheduleDates(item) && today && item.end < today) return 'late';
  return 'active';
}

/**
 * Picks the theme-aware color slot (`var(--c-<slot>)`) for a schedule bar:
 * - Done (100%): green
 * - Late (incomplete & past finish date): red
 * - Active / scheduled: group's theme color slot when grouped, else blue
 * - Projects: purple · Tasks: amber (open) / green (done)
 */
export function scheduleBarColorSlot(
  item: Pick<ScheduleItem, 'itemKind' | 'progress' | 'start' | 'end'>,
  today: string,
  groupSlot?: Slot,
): Slot {
  const state = scheduleBarState(item, today);
  if (state === 'done' || state === 'task-done') return 'green';
  if (state === 'late') return 'red';
  if (state === 'project') return 'purple';
  if (state === 'task-open') return 'amber';
  return groupSlot && groupSlot !== 'gray' ? groupSlot : 'blue';
}

/** Computes timeline start/end epoch ms and day list for a set of items. */
export function timelineBounds(
  items: readonly Pick<ScheduleEntry, 'start' | 'end'>[],
  fallbackStartYmd: string,
  minDays = 45,
): { from: number; to: number; days: Date[]; months: { label: string; count: number }[] } {
  const dated = items.filter(hasScheduleDates);
  const fallback = parseYmd(fallbackStartYmd);
  const baseFrom = Number.isFinite(fallback) ? fallback - 7 * DAY_MS : parseYmd('2026-11-01');
  const from = dated.length
    ? Math.min(...dated.map((e) => parseYmd(e.start))) - 3 * DAY_MS
    : baseFrom;
  const to = dated.length
    ? Math.max(...dated.map((e) => parseYmd(e.end))) + 18 * DAY_MS
    : from + 60 * DAY_MS;
  const count = Math.max(minDays, Math.round((to - from) / DAY_MS));
  const days = Array.from({ length: count }, (_, i) => new Date(from + i * DAY_MS));
  const months: { label: string; count: number }[] = [];
  for (const d of days) {
    const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
    const last = months[months.length - 1];
    if (last && last.label === label) last.count += 1;
    else months.push({ label, count: 1 });
  }
  return { from, to, days, months };
}
