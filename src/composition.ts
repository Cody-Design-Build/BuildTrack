import { checkedConnectedWidget, rangeSchema } from './connected';
import type { AgentView } from './agent-view';
import { z } from 'zod';

const title = z.string().trim().min(1).max(80);
const text = z.string().trim().min(1).max(160);
export const sortSchema = z.enum(['name', 'date', 'status', 'job']);
export const dueSchema = z.enum(['overdue', 'today', 'lookahead']);
export const widgetKinds = z.enum(['metric', 'list', 'table', 'bar']);
export const sourceSchema = z.enum(['tasks', 'jobs', 'contacts']);
const compositionFilters = z.strictObject({
  search: text.optional(),
  jobId: text.optional(),
  assignee: z.literal('me').optional(),
  due: dueSchema.optional(),
});
const dataWidgetSchema = z
  .strictObject({
    title,
    source: sourceSchema,
    kind: widgetKinds,
    status: text.optional(),
    search: text.optional(),
    due: dueSchema.optional(),
    sort: sortSchema.optional(),
    descending: z.boolean().optional(),
    groupBy: z.enum(['job', 'status']).optional(),
  })
  .refine((w) => !w.due || w.source === 'tasks', 'Due dates apply only to tasks.')
  .refine((w) => w.source !== 'jobs' || (w.sort !== 'job' && w.groupBy !== 'job'), 'Use name or status for jobs.')
  .refine((w) => w.source !== 'contacts' || w.sort !== 'date', 'Contacts have no date.')
  .refine(
    (w) => w.kind !== 'bar' || (w.groupBy && !w.sort && w.descending === undefined),
    'Group bars by job or status without sorting.',
  )
  .refine(
    (w) => w.kind !== 'metric' || !(w.sort || w.groupBy || w.descending),
    'Metrics cannot be sorted or grouped.',
  );
const widgetSchema = z.discriminatedUnion('kind', [
  dataWidgetSchema,
  z.strictObject({ kind: z.literal('text'), title: title.optional(), text: z.string().trim().min(1).max(2000) }),
]);
export type DataWidget = z.infer<typeof dataWidgetSchema>;
export const compositionSchema = z.strictObject({
  filters: compositionFilters.optional(),
  connected: z.array(checkedConnectedWidget).min(1).max(12).optional(),
  range: rangeSchema.optional(),
  rows: z.array(z.array(widgetSchema).min(1).max(3)).max(8),
});
export type Composition = z.infer<typeof compositionSchema>;
export type Widget = z.infer<typeof widgetSchema>;
export type CompositionFilters = z.infer<typeof compositionFilters>;
export const composedViewSchema = z.strictObject({ title, composition: compositionSchema });
export type ComposedView = z.infer<typeof composedViewSchema>;

// A list becomes one widget. Keep list-specific constraints off any columns added later.
export function composeList(view: AgentView): ComposedView | undefined {
  if (view.source === 'procurement' || view.source === 'custom') return;
  const { title, source, search, status, groupBy } = view;
  const filters = view.source === 'tasks' ? { jobId: view.jobId, assignee: view.assignedTo } : undefined;
  return {
    title,
    composition: {
      filters,
      rows: [
        [
          {
            title,
            source,
            kind: 'list',
            search,
            status,
            groupBy,
            due: view.source === 'tasks' ? view.due : undefined,
          },
        ],
      ],
    },
  };
}
