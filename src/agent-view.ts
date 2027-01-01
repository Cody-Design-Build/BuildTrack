import { taskDetails } from './task-display';
import { z } from 'zod';
import { addDays, fmtDate, isVisibleToMe } from './model';
import type { Db } from './data';
import type { TaskRef } from './plugins/sdk';

const text = z.string().trim().min(1).max(160);
const common = {
  title: text.max(80),
  search: text.optional(),
  status: text.optional(),
  groupBy: z.literal('status').optional(),
};
const byJob = { ...common, jobId: text.optional(), groupBy: z.enum(['job', 'status']).optional() };

// A session may store filters, never result rows, paths or executable expressions.
export const agentViewSchema = z.discriminatedUnion('source', [
  z.strictObject({ title: common.title, source: z.literal('custom'), collection: z.uuid() }),
  z.strictObject({ ...common, source: z.literal('jobs') }),
  z.strictObject({ ...common, source: z.literal('contacts') }),
  z.strictObject({ ...byJob, source: z.literal('procurement') }),
  z.strictObject({ ...byJob, source: z.literal('tasks'), assignedTo: z.literal('me').optional(), due: z.enum(['overdue', 'today', 'lookahead']).optional() }),
]);
export type AgentView = z.infer<typeof agentViewSchema>;

type Row = {
  id: string;
  name: string;
  detail: string;
  statuses: string[];
  jobId?: string;
};

type Inputs = {
  view: AgentView;
  db: Pick<Db, 'jobs' | 'accounts' | 'people' | 'team'>;
  selections?: readonly { id: string }[];
  tasks: readonly TaskRef[];
  viewer?: string;
  today: string;
  routes: ReadonlySet<string>;
};

const selection = z.object({
  id: z.string(),
  title: z.string(),
  jobId: z.string().optional(),
  orderStatus: z.string(),
  area: z.string().optional(),
  product: z.string().optional(),
});

function rows({ view, db, tasks, viewer, today, selections }: Inputs): Row[] {
  switch (view.source) {
    case 'custom': return []; // Loaded separately with the current viewer’s session.
    case 'jobs':
      return db.jobs.map((j) => ({ id: j.id, name: j.name, detail: j.address, statuses: [j.status] }));
    case 'contacts':
      return [
        ...db.accounts.map((a) => ({
          id: 'account-' + a.id,
          name: a.name,
          detail: a.address,
          statuses: a.types.length ? a.types : ['Company'],
        })),
        ...db.people.map((p) => ({
          id: 'person-' + p.id,
          name: [p.firstName, p.lastName].join(' ').trim(),
          detail: p.address,
          statuses: ['Person'],
        })),
      ];
    case 'procurement':
      return (selections ?? []).flatMap((item) => {
        const result = selection.safeParse(item);
        if (!result.success) return [];
        const s = result.data;
        return [
          {
            id: s.id,
            name: s.title,
            jobId: s.jobId,
            statuses: [s.orderStatus],
            detail: [s.area, s.product].filter(Boolean).join(' · '),
          },
        ];
      });
    case 'tasks': {
      const team = new Map(db.team.map(member => [member.id, member]));
      const end = addDays(today, 14);
      return tasks
        .filter((t) => {
          if (!isVisibleToMe(t, viewer)) return false;
          if (view.assignedTo === 'me' && (!viewer || !t.assignees.includes(viewer))) return false;
          if (!view.due) return true;
          if (!t.due || t.done) return false;
          if (view.due === 'overdue') return t.due < today;
          if (view.due === 'today') return t.due === today;
          return t.due >= today && t.due < end;
        })
        .map((t) => ({
          id: t.id,
          name: t.name,
          jobId: t.jobId,
          statuses: [t.done ? 'Done' : 'Open'],
          detail: [taskDetails(t, team), t.due ? 'Due ' + fmtDate(t.due) : 'No due date'].join(' · '),
        }));
    }
  }
}

export function agentViewRows(input: Inputs) {
  const { view, db, routes } = input;
  if (view.source === 'custom' || !routes.has('/' + view.source) || (view.source === 'procurement' && !input.selections)) return undefined;
  const jobs = new Map(routes.has('/jobs') ? db.jobs.map((j) => [j.id, j.name]) : []);
  const search = view.search?.toLowerCase();
  const status = view.status?.toLowerCase();
  const result = [];
  for (const row of rows(input)) {
    if ('jobId' in view && view.jobId && row.jobId !== view.jobId) continue;
    if (status && !row.statuses.some((s) => s.toLowerCase() === status)) continue;
    const job = row.jobId ? jobs.get(row.jobId) || 'Unavailable job' : 'No job';
    const detail = [row.jobId ? job : view.source === 'tasks' && 'Org', row.detail].filter(Boolean).join(' · ');
    const label = row.statuses.join(', ');
    if (search && ![row.name, detail, label].some((field) => field.toLowerCase().includes(search))) continue;
    const group = view.groupBy === 'job' ? job : view.groupBy === 'status' ? label : '';
    result.push({ id: row.id, name: row.name, detail, label, group });
  }
  return result.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

// Match only a whole display command. Leave questions and compound requests to chat.
export function quickSearch(text: string) {
  const input = text.trim();
  if (/^(?:clear search|\/clear)$/i.test(input)) return '';
  const match = /^(?:\/filter (.{1,160})|(?:search|filter) this view (?:for|by) "([^"]{1,160})")$/i.exec(input);
  return (match?.[1] ?? match?.[2])?.trim() || undefined;
}

export function quickTaskStatus(text: string) {
  switch (text.trim().toLowerCase().replace(/\.$/, '')) {
    case 'show my tasks':
    case 'show tasks assigned to me': return 'mine';
    case 'show open tasks': return 'open';
    case 'show completed tasks':
    case 'show done tasks': return 'done';
    case 'show all tasks': return 'all';
  }
}

export function quickView(view: AgentView, text: string): AgentView | undefined {
  if (view.source === 'custom') return; // Search stays local and out of shared definitions.
  const search = quickSearch(text);
  if (search !== undefined) return agentViewSchema.parse({ ...view, search: search || undefined });
  const command = text.trim().toLowerCase().replace(/\.$/, '');
  if (command === 'group by status') return { ...view, groupBy: 'status' };
  if (command === 'group by job' && (view.source === 'tasks' || view.source === 'procurement'))
    return { ...view, groupBy: 'job' };
  if (command === 'ungroup') return { ...view, groupBy: undefined };
  if (view.source !== 'tasks') return;
  const { status, due, ...base } = view;
  switch (command) {
    case 'show overdue tasks': return { ...base, title: 'Overdue tasks', due: 'overdue' };
    case 'show tasks due today':
    case 'show only tasks due today': return { ...base, title: 'Due today', due: 'today' };
    case 'show tasks due in the next 14 days': return { ...base, title: 'Next 14 days', due: 'lookahead' };
  }
  switch (quickTaskStatus(command)) {
    case 'mine': return { ...base, title: 'Assigned to me', assignedTo: 'me', status: 'Open' };
    case 'open': return { ...base, title: 'Open', status: 'Open' };
    case 'done': return { ...base, title: 'Done', status: 'Done' };
    case 'all': return { source: 'tasks', title: 'Tasks' };
  }
}
