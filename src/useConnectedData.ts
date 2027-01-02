import { useMemo } from 'react';
import { useConnectedSources } from './connected-sources';
import { costEntries, usePlugins } from './plugins/registry';
import { useStore } from './store';
import { jobCosts } from './core/costing';
import {
  taskAction,
  groupsFor,
  measuresFor,
  type ConnectedWidget,
  type ConnectedSource,
  type ConnectedResult,
} from './connected';
import type { compositionData } from './composition-data';

const local: ConnectedSource[] = [
  { source: 'jobs', label: 'Jobs', fields: ['name', 'status', 'start', 'end'], links: ['jobs'] },
  {
    source: 'tasks',
    actions: taskAction.options,
    label: 'Tasks',
    fields: ['name', 'status', 'due', 'assignees'],
    links: ['jobs'],
  },
  { source: 'contacts', label: 'Contacts', fields: ['name', 'type'], links: ['jobs'] },
];
const empty: ConnectedWidget[] = [];
const needsCosts = (measure: string) => ['budget', 'actual', 'remaining'].includes(measure);
export function useConnectedData(widgets: ConnectedWidget[] = empty, data?: ReturnType<typeof compositionData>) {
  const plugins = usePlugins();
  const { db } = useStore();
  const external = useConnectedSources(widgets);
  const enabled = (source: string) => plugins.some((p) => p.routes?.some((r) => r.path === '/' + source));
  const canCost =
    external.canCost &&
    ['budgets', 'bills', 'expenses'].every((id) => plugins.some((p) => p.id === 'buildtrack.' + id)) &&
    !db.jobs.some((j) => j.total === undefined);
  const catalog = [...local.filter((s) => enabled(s.source)), ...external.catalog].map((s) => {
    const links = enabled('jobs') ? s.links : [];
    return {
      ...s,
      links,
      measures: measuresFor(s.source).filter(
        (m) => (canCost || !needsCosts(m)) && (m !== 'unassigned' || s.source === 'tasks' || links.includes('jobs')),
      ),
      groups: groupsFor(s.source).filter((g) => g !== 'job' || links.includes('jobs')),
    };
  });
  const costRequested = canCost && widgets.some((w) => needsCosts(w.measure));
  const costs = useMemo(() => {
    if (!costRequested) return;
    const byJob = new Map<string, ReturnType<typeof costEntries>>();
    for (const entry of costEntries(db)) {
      const list = byJob.get(entry.jobId) ?? [];
      list.push(entry);
      byJob.set(entry.jobId, list);
    }
    return new Map(db.jobs.map((job) => [job.id, jobCosts(byJob.get(job.id) ?? [], db.costCodes)]));
  }, [costRequested, db, plugins]);
  function result(widget: ConnectedWidget): ConnectedResult {
    const source = widget.source;
    if (source !== 'jobs' && source !== 'tasks' && source !== 'contacts') return external.result(widget);
    if (needsCosts(widget.measure) && !costs) return { error: 'Complete job cost access is required.' };
    const rows = data?.records(source);
    if (!rows) return { error: 'Source unavailable' };
    return {
      jobLinks: enabled('jobs'),
      rows: rows.map((r) => {
        const c = source === 'jobs' && needsCosts(widget.measure) ? costs?.get(r.id) : undefined;
        return {
          id: r.id,
          name: r.name,
          status: r.statuses[0],
          detail: r.detail,
          date: r.date,
          href: r.href,
          jobIds: r.jobIds,
          overdue: r.overdue,
          assigneeIds: r.assigneeIds,
          statuses: r.statuses,
          assignees: r.assignees,
          duration: r.duration,
          ...(c
            ? {
                currency: 'USD',
                budget: c.budget,
                actual: c.actual,
                amount:
                  widget.measure === 'actual'
                    ? c.actual
                    : widget.measure === 'budget'
                      ? c.budget
                      : c.budget - c.actual,
              }
            : {}),
        };
      }),
    };
  }
  return { catalog, result, canDesignCollections: external.canDesignCollections };
}
