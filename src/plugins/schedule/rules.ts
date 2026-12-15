// Pure domain rules for the Schedule plugin: UTC date math, Gantt bar dragging/resizing,
// timeline bounds, and per-job line-item reordering (zero React imports).
import type { ScheduleItem } from './items';
import type { ScheduleEntry } from './types';

export const DAY_MS = 86_400_000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export type BarDragMode = 'move' | 'resize-start' | 'resize-end';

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
 * Untouched entries on other jobs keep their exact object references.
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

  const reordered = [...jobEntries];
  const [moved] = reordered.splice(fromIdx, 1);
  reordered.splice(toIdx, 0, moved);

  const sortById = new Map(reordered.map((e, i) => [e.id, i] as const));
  let changed = false;
  const next = allEntries.map((entry) => {
    const nextSort = sortById.get(entry.id);
    if (nextSort === undefined || entry.sort === nextSort) return entry;
    changed = true;
    return { ...entry, sort: nextSort };
  });
  return changed ? next : [...allEntries];
}

/** Moves one schedule entry up (`delta = -1`) or down (`delta = +1`) within its job. */
export function moveScheduleEntryBy(
  allEntries: readonly ScheduleEntry[],
  jobId: string,
  entryId: string,
  delta: -1 | 1,
): ScheduleEntry[] {
  const jobEntries = sortScheduleItems(allEntries.filter((e) => e.jobId === jobId));
  const idx = jobEntries.findIndex((e) => e.id === entryId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= jobEntries.length) return [...allEntries];
  return reorderScheduleEntries(allEntries, jobId, entryId, jobEntries[targetIdx].id);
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
    ? Math.max(...dated.map((e) => parseYmd(e.end))) + 14 * DAY_MS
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
