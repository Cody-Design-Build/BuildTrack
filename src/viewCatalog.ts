import { nativeRoute } from './surface';
import type { PluginNavItem } from './plugins/sdk';
import type { AgentView } from './agent-view';

// Describe rendered projections, never database rows or access credentials.
const sources = {
  jobs: { fields: ['name', 'status', 'date'], links: [], widgets: true },
  tasks: { fields: ['name', 'status', 'job', 'due', 'assignee'], links: ['jobs'], widgets: true },
  contacts: { fields: ['name', 'type', 'job'], links: ['jobs'], widgets: true },
  procurement: { fields: ['title', 'orderStatus', 'job', 'area', 'product'], links: ['jobs'], widgets: false },
} satisfies Record<AgentView['source'], { fields: string[]; links: string[]; widgets: boolean }>;

export function viewCatalog(items: readonly Pick<PluginNavItem, 'to' | 'label'>[], surfaces: boolean, tabs: boolean) {
  const screens = items
    .filter((item) => nativeRoute.safeParse(item.to).success)
    .map(({ to, label }) => ({ to, label }));
  const available = Object.entries(sources).filter(([key]) => screens.some((item) => item.to === '/' + key));
  return {
    screens: surfaces ? screens : [],
    sources: Object.fromEntries(available),
    widgets: ['text', 'metric', 'table', 'list', 'bar'],
    filters: ['search', 'jobId', 'assignee (tasks only)', 'due (tasks only)'],
    operations: [
      ...(tabs ? ['suggest temporary tab', 'suggest replacement'] : []),
      ...(surfaces
        ? ['review private surface creation', 'review private page or surface revision', 'review undo']
        : []),
    ],
  };
}
