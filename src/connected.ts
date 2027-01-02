import type { Collection, CollectionRow, FieldDefinition } from './custom-collections';
import { z } from 'zod';
export const taskAction = z.enum(['complete', 'assign', 'edit', 'create', 'agent']);
export const connectedWidgetSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  source: z.enum(['jobs', 'tasks', 'contacts', 'banking', 'procurement', 'custom', 'invoices', 'bills', 'expenses']),
  actions: z
    .array(taskAction)
    .min(1)
    .max(taskAction.options.length)
    .refine((actions) => new Set(actions).size === actions.length, 'Choose each action once.')
    .optional(),
  collection: z.uuid().optional(),
  kind: z.enum(['metric', 'bar', 'table']),
  measure: z.enum([
    'count',
    'sum',
    'average',
    'completion',
    'overdue',
    'duration',
    'unassigned',
    'budget',
    'actual',
    'remaining',
  ]),
  groupBy: z.enum(['job', 'status', 'month', 'week', 'vendor', 'assignee']).optional(),
  status: z.string().trim().min(1).max(80).optional(),
});
export type ConnectedWidget = z.infer<typeof connectedWidgetSchema>;
export type ConnectedRow = {
  id: string;
  name: string;
  status: string;
  date?: string;
  jobIds: string[];
  restrictedJob?: boolean;
  vendor?: string;
  assignees?: string[];
  assigneeIds?: string[];
  statuses?: string[];
  amount?: number;
  currency?: string;
  duration?: number;
  budget?: number;
  actual?: number;
  overdue?: boolean;
  detail?: string;
  href?: string;
};
export type CollectionData = {
  collection: Collection;
  items: Map<string, CollectionRow>;
  display: (index: number, value: string) => string;
};
export type ConnectedResult =
  { custom?: CollectionData; rows: ConnectedRow[]; warning?: string; jobLinks?: boolean } | { error: string };
export type ConnectedSource = {
  source: ConnectedWidget['source'];
  label: string;
  collection?: string;
  actions?: ConnectedWidget['actions'];
  fields: string[];
  definitions?: FieldDefinition[];
  links: string[];
  measures?: ConnectedWidget['measure'][];
  groups?: NonNullable<ConnectedWidget['groupBy']>[];
};
export type ConnectedFilters = { jobId?: string; from?: string; to?: string };
export type JobOption = { id: string; name: string };
export type ConnectedGroup = { key: string; label: string; value: number | null; unit: string; rows: ConnectedRow[] };

type Source = ConnectedWidget['source'];
export function measuresFor(source: Source): ConnectedWidget['measure'][] {
  switch (source) {
    case 'custom':
      return ['count'];
    case 'tasks':
      return ['count', 'completion', 'overdue', 'unassigned'];
    case 'jobs':
      return ['count', 'duration', 'budget', 'actual', 'remaining'];
    case 'contacts':
    case 'procurement':
      return ['count', 'unassigned'];
    default:
      return ['count', 'sum', 'average', 'unassigned'];
  }
}
export function groupsFor(source: Source): NonNullable<ConnectedWidget['groupBy']>[] {
  switch (source) {
    case 'custom':
      return ['job'];
    case 'jobs':
      return ['status', 'month', 'job'];
    case 'contacts':
    case 'procurement':
      return ['job', 'status'];
    case 'tasks':
      return ['job', 'status', 'month', 'week', 'assignee'];
    case 'invoices':
      return ['job', 'status', 'month'];
    default:
      return ['job', 'status', 'month', 'vendor'];
  }
}
export const checkedConnectedWidget = connectedWidgetSchema.refine(
  (w) =>
    (!w.actions ||
      w.source === 'tasks' ||
      (w.source === 'custom' && w.actions.every((action) => action === 'create' || action === 'edit'))) &&
    (w.source === 'custom') === !!w.collection &&
    measuresFor(w.source).includes(w.measure) &&
    (w.kind === 'bar' ? !!w.groupBy && groupsFor(w.source).includes(w.groupBy) : !w.groupBy) &&
    (w.kind !== 'table' || w.measure === 'count') &&
    !(w.source === 'custom' && w.status) &&
    !(w.source === 'banking' && w.status === 'Pending' && ['sum', 'average'].includes(w.measure)),
  'Choose a supported source, calculation and grouping.',
);
export const rangeSchema = z
  .strictObject({
    jobId: z.string().trim().min(1).max(160).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, 'Choose an end date on or after the start.');

function calculate(w: ConnectedWidget, rows: ConnectedRow[]): Pick<ConnectedGroup, 'value' | 'unit'> {
  const n = rows.length;
  switch (w.measure) {
    case 'overdue':
    case 'count':
    case 'unassigned':
      return { value: n, unit: '' };
    case 'completion':
      return { value: n ? (100 * rows.filter((r) => r.status === 'Done').length) / n : null, unit: '%' };
    case 'duration':
      return { value: n ? rows.reduce((s, r) => s + (r.duration ?? 0), 0) / n : null, unit: 'days' };
    default: {
      const currency = rows[0]?.currency;
      if (!n) return { value: null, unit: '' };
      if (!currency || !/^[A-Z]{3}$/.test(currency) || rows.some((r) => r.currency !== currency))
        return { value: null, unit: 'mixed' };
      let cents = 0;
      for (const r of rows) {
        const amount =
          w.measure === 'remaining'
            ? (r.budget ?? NaN) - (r.actual ?? NaN)
            : w.measure === 'actual' || w.measure === 'budget'
              ? r[w.measure]
              : r.amount;
        if (amount === undefined || !Number.isSafeInteger(Math.round(amount * 100))) return { value: null, unit: '' };
        cents += Math.round(amount * 100);
        if (!Number.isSafeInteger(cents)) return { value: null, unit: '' };
      }
      return { value: cents / 100 / (w.measure === 'average' ? n : 1), unit: currency };
    }
  }
}

function monday(date?: string) {
  if (!date) return '';
  const day = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime())) return '';
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export function connectedGroups(
  widget: ConnectedWidget,
  rows: ConnectedRow[],
  filters: ConnectedFilters,
  jobs: JobOption[],
): ConnectedGroup[] {
  const names = new Map(jobs.map((j) => [j.id, j.name]));
  const buckets = new Map<string, ConnectedRow[]>();
  if (!widget.groupBy) buckets.set('', []);
  for (const row of rows) {
    if (filters.jobId && !row.jobIds.includes(filters.jobId)) continue;
    if (widget.status && row.status !== widget.status && !row.statuses?.includes(widget.status)) continue;
    if (filters.from && (!row.date || row.date < filters.from)) continue;
    if (filters.to && (!row.date || row.date > filters.to)) continue;
    if (widget.measure === 'overdue' && !row.overdue) continue;
    if (widget.measure === 'duration' && row.duration === undefined) continue;
    if (widget.measure === 'unassigned' && (widget.source === 'tasks' ? row.assignees?.length : row.jobIds.length))
      continue;
    if (
      widget.source === 'banking' &&
      ['sum', 'average', 'unassigned'].includes(widget.measure) &&
      row.status !== 'Posted'
    )
      continue;
    const keys =
      widget.groupBy === 'status' && row.statuses
        ? widget.status
          ? [widget.status]
          : row.statuses
        : widget.groupBy === 'job'
          ? filters.jobId
            ? [filters.jobId]
            : row.restrictedJob
              ? ['\u0000restricted']
              : row.jobIds
          : widget.groupBy === 'assignee'
            ? (row.assigneeIds ?? row.assignees ?? [])
            : widget.groupBy === 'week'
              ? [monday(row.date)]
              : widget.groupBy === 'month'
                ? [row.date?.slice(0, 7) ?? '']
                : widget.groupBy
                  ? [row[widget.groupBy] ?? '']
                  : [''];
    for (const key of new Set(keys.length ? keys : [''])) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(row);
      else buckets.set(key, [row]);
    }
  }
  return Array.from(buckets, ([key, records]) => ({
    key,
    label: !widget.groupBy
      ? widget.title
      : !key
        ? widget.groupBy === 'month' || widget.groupBy === 'week'
          ? 'Undated'
          : 'Unassigned'
        : widget.groupBy === 'job'
          ? records[0].restrictedJob
            ? 'Restricted job'
            : (names.get(key) ?? 'Unavailable job')
          : widget.groupBy === 'assignee'
            ? (records[0].assignees?.[records[0].assigneeIds?.indexOf(key) ?? -1] ?? key)
            : key,
    ...calculate(widget, records),
    rows: records,
  })).sort((a, b) =>
    widget.groupBy === 'month' || widget.groupBy === 'week'
      ? a.label.localeCompare(b.label)
      : (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.label.localeCompare(b.label),
  );
}

export function formatValue({ value, unit }: ConnectedGroup): string {
  if (value === null) return unit === 'mixed' ? 'Currency unavailable or mixed' : '—';
  if (/^[A-Z]{3}$/.test(unit)) return value.toLocaleString('en-US', { style: 'currency', currency: unit });
  return value.toLocaleString('en-US', { maximumFractionDigits: 1 }) + (unit === 'days' ? ' days' : unit);
}
