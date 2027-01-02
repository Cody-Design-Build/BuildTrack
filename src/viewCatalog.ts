import type { ConnectedSource } from './connected';
import { sourceSchema, widgetKinds } from './composition';
import { nativeRoute } from './surface';
import type { PluginNavItem } from './plugins/sdk';
import type { AgentView } from './agent-view';

// Describe rendered projections, never database rows or access credentials.
const sources = {
  jobs: { fields: ['name', 'status', 'date'], links: [] },
  tasks: { fields: ['name', 'status', 'job', 'due', 'assignee'], links: ['jobs'] },
  contacts: { fields: ['name', 'type', 'job'], links: ['jobs'] },
  procurement: { fields: ['title', 'orderStatus', 'job', 'area', 'product'], links: ['jobs'] },
} satisfies Record<Exclude<AgentView['source'], 'custom'>, { fields: string[]; links: string[] }>;

export function viewCatalog(
  items: readonly Pick<PluginNavItem, 'to' | 'label'>[],
  surfaces: boolean,
  tabs: boolean,
  readOnly: boolean,
  connected: readonly ConnectedSource[] = [],
  canDesignCollections = false,
) {
  const screens = items
    .filter((item) => nativeRoute.safeParse(item.to).success)
    .map(({ to, label }) => ({ to, label }));
  const available = Object.entries(sources).filter(([key]) => screens.some((item) => item.to === '/' + key));
  // Bound the per-turn catalog, keeping whole entries and no result rows.
  let size = 0;
  const included = connected.filter((source) => {
    const next = JSON.stringify(source).length + 1;
    if (size + next > 11500) return false;
    size += next;
    return true;
  });
  return {
    canDesignCollections: canDesignCollections && !readOnly,
    connected: included,
    ...(included.length < connected.length ? { truncated: true } : {}),
    screens: surfaces ? screens : [],
    sources: Object.fromEntries(
      available.map(([key, source]) => [
        key,
        {
          ...source,
          links: source.links.filter((link) => available.some(([id]) => id === link)),
          widgets: sourceSchema.safeParse(key).success,
        },
      ]),
    ),
    widgets: ['text', ...widgetKinds.options],
    filters: ['search', 'jobId', 'assignee (tasks only)', 'due (tasks only)'],
    operations: [
      ...(tabs ? ['suggest temporary tab', 'suggest replacement'] : []),
      ...(surfaces && !readOnly
        ? ['review private surface creation', 'review private page or surface revision', 'review undo']
        : []),
    ],
  };
}
