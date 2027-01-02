import type { CompositionFilters, DataWidget } from './composition';
import type { Db } from './data';
import { addDays, isVisibleToMe } from './model';
import type { TaskRef } from './plugins/sdk';
import { taskDetails } from './task-display';
import { contactHref, jobHref } from './urls';

export type CompositionRow = {
  id: string;
  name: string;
  detail: string;
  status: string;
  date: string;
  job: string;
  group: string;
  href: string;
};

type Input = {
  db: Db;
  tasks: readonly TaskRef[];
  viewer?: string;
  today: string;
  routes: ReadonlySet<string>;
};

type RecordSummary = Pick<CompositionRow, 'id' | 'name' | 'detail' | 'date' | 'href'> & {
  statuses: string[];
  jobIds: string[];
  mine?: boolean;
  assignees?: string[];
  assigneeIds?: string[];
  overdue?: boolean;
  duration?: number;
};

const compare = new Intl.Collator('en', { numeric: true }).compare;

// Build each enabled projection at most once for a dashboard. No record objects leave this reader.
export function compositionData({ db, tasks, viewer, today, routes }: Input) {
  const available = routes.has('/jobs') ? db.jobs : [];
  const jobs = available.map(({ id, name }) => ({ id, name })).sort((a, b) => compare(a.name, b.name));
  const names = new Map(jobs.map((job) => [job.id, job.name]));
  const until = addDays(today, 14);
  const cache = new Map<DataWidget['source'], RecordSummary[]>();

  function project(source: DataWidget['source']): RecordSummary[] {
    switch (source) {
      case 'jobs':
        return available.map((job) => ({
          id: job.id,
          name: job.name,
          detail: job.address,
          date: job.end,
          duration:
            job.start &&
            job.end &&
            job.end >= job.start &&
            Number.isFinite(Date.parse(job.end) - Date.parse(job.start))
              ? (Date.parse(job.end) - Date.parse(job.start)) / 86400000
              : undefined,
          jobIds: [job.id],
          statuses: [job.status],
          href: jobHref(job.id),
        }));
      case 'tasks': {
        const team = new Map(db.team.map((member) => [member.id, member]));
        return tasks
          .filter((task) => isVisibleToMe(task, viewer))
          .map((task) => ({
            id: task.id,
            name: task.name,
            detail: taskDetails(task, team),
            overdue: !task.done && !!task.due && task.due < today,
            date: task.due ?? '',
            jobIds: task.jobId ? [task.jobId] : [],
            statuses: [task.done ? 'Done' : 'Open'],
            href: task.href,
            assigneeIds: task.assignees,
            assignees: task.assignees.map((id) => team.get(id)?.name ?? 'Unknown member'),
            mine: !!viewer && task.assignees.includes(viewer),
          }));
      }
      case 'contacts': {
        // A party can have multiple roles on one job or links to several jobs. Count it once.
        const links = new Map<string, Set<string>>();
        for (const { jobId, partyId } of db.jobLinks) {
          if (!names.has(jobId)) continue;
          const ids = links.get(partyId) ?? new Set<string>();
          ids.add(jobId);
          links.set(partyId, ids);
        }
        return [
          ...db.accounts.map((account) => ({
            id: 'account-' + account.id,
            name: account.name,
            detail: account.address,
            date: '',
            jobIds: [...(links.get(account.id) ?? [])],
            statuses: account.types.length ? account.types : ['Company'],
            href: contactHref('account', account.id),
          })),
          ...db.people.map((person) => ({
            id: 'person-' + person.id,
            name: [person.firstName, person.lastName].join(' ').trim(),
            detail: person.address,
            date: '',
            jobIds: [...(links.get(person.id) ?? [])],
            statuses: ['Person'],
            href: contactHref('person', person.id),
          })),
        ];
      }
    }
  }

  function dueMatches(date: string, due: DataWidget['due']) {
    if (!due) return true;
    if (!date) return false;
    if (due === 'overdue') return date < today;
    if (due === 'today') return date === today;
    return date >= today && date < until;
  }

  function records(source: DataWidget['source']) {
    if (!routes.has('/' + source)) return undefined;
    const data = cache.get(source) ?? project(source);
    cache.set(source, data);
    return data;
  }

  function query(widget: DataWidget, filters: CompositionFilters): CompositionRow[] | undefined {
    const { source, groupBy, descending, sort = 'name' } = widget;
    const data = records(source);
    if (!data) return undefined;
    if (filters.jobId && !names.has(filters.jobId)) return [];
    const wanted = widget.status?.toLowerCase();
    const terms = [filters.search, widget.search].map((s) => s?.trim().toLowerCase());
    const rows: CompositionRow[] = [];
    for (const record of data) {
      if (filters.jobId && !record.jobIds.includes(filters.jobId)) continue;
      if (wanted && !record.statuses.some((s) => s.toLowerCase() === wanted)) continue;
      const { id, name, detail, date, href } = record;
      if (source === 'tasks') {
        if (filters.assignee && !record.mine) continue;
        if ((filters.due || widget.due) && record.statuses[0] === 'Done') continue;
        if (!dueMatches(date, filters.due) || !dueMatches(date, widget.due)) continue;
      }
      const jobIds = filters.jobId ? [filters.jobId] : record.jobIds;
      const job =
        jobIds
          .map((key) => names.get(key) ?? 'Unavailable job')
          .sort(compare)
          .join(', ') || (source === 'tasks' ? 'Org' : 'No job');
      const status = record.statuses.join(', ');
      const fields = [name, detail, date, status, job];
      if (!terms.every((term) => !term || fields.some((field) => field.toLowerCase().includes(term)))) continue;
      const group = groupBy === 'job' ? job : groupBy === 'status' ? status : '';
      rows.push({ id, name, detail, date, status, job, group, href });
    }
    if (widget.kind === 'metric' || widget.kind === 'bar') return rows;
    return rows.sort((a, b) => {
      const group = compare(a.group, b.group);
      if (group) return group;
      if (sort === 'date' && !!a.date !== !!b.date) return a.date ? -1 : 1;
      return (descending ? -1 : 1) * compare(a[sort], b[sort]) || compare(a.name, b.name) || compare(a.id, b.id);
    });
  }

  return { jobs, query, records };
}

// Count only the viewer's filtered result, including records beyond the list display limit.
export function barCounts(rows: readonly CompositionRow[]) {
  const counts = new Map<string, number>();
  for (const { group } of rows) {
    const label = group || 'Unspecified';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || compare(a, b));
}
