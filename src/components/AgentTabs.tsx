import { useLayoutEffect, useState } from 'react';
import { z } from 'zod';
import {
  Bookmark,
  Check,
  Plus,
  Sparkles,
  X,
  Folder,
  Briefcase,
  Users,
  ListChecks,
  Package,
  CalendarDays,
  Clock,
} from 'lucide-react';
import { agentViewSchema, type AgentView } from '../agent-view';
import { useSurfaces } from '../useSurfaces';
import { usePlugins } from '../plugins/registry';
import { AgentDataView } from './AgentDataView';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { TabsContent, TabsTrigger } from './ui/tabs';

const content = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('files') }),
  z.object({ kind: z.literal('data'), view: agentViewSchema }),
  z.object({ kind: z.literal('dashboard'), library: z.uuid(), page: z.string() }),
]);
type Content = z.infer<typeof content>;
const session = z.object({
  active: z.string(),

  tabs: z.array(z.object({ id: z.uuid(), content })),
});
const saved = z.array(agentViewSchema);
const empty = { active: '', tabs: [] };
const presets: AgentView[] = [
  { title: 'Jobs', source: 'jobs' },
  { title: 'Tasks', source: 'tasks' },
  { title: 'Contacts', source: 'contacts' },
  { title: 'Procurement', source: 'procurement' },
  { title: 'Overdue tasks', source: 'tasks', due: 'overdue', groupBy: 'job' },
  { title: 'Next two weeks', source: 'tasks', due: 'lookahead', groupBy: 'job' },
];

// Persist definitions and references only. A key change must never write the old session into the new one.
function useLocal<T>(key: string, schema: z.ZodType<T>, fallback: T) {
  function read() {
    try {
      const raw = key && localStorage.getItem(key);
      return { key, value: raw ? schema.parse(JSON.parse(raw)) : fallback, failed: false };
    } catch {
      return { key, value: fallback, failed: true };
    }
  }
  const [state, set] = useState(read);
  const current = state.key === key ? state : read();
  if (state.key !== key) set(current);
  function store(value: T) {
    try {
      if (key) localStorage.setItem(key, JSON.stringify(value));
      set({ key, value, failed: false });
    } catch {
      set({ key, value, failed: true });
    }
  }
  return { value: current.value, failed: current.failed, store };
}

export function useAgentTabs(owner: string, conversation: string | null) {
  const key = (id: string | null) => owner && 'bt-agent-tabs.v1:' + JSON.stringify([owner, id]);
  const local = useLocal(key(conversation), session, empty);
  const library = useLocal(owner && 'bt-agent-views.v1:' + owner, saved, []);
  const { tabs, active: savedActive } = local.value;
  const active = tabs.find((t) => t.id === savedActive)?.id ?? tabs[0]?.id ?? '';
  const selected = tabs.find((t) => t.id === active)?.content;
  function focus(id: string) {
    local.store({ active: id, tabs });
  }
  function open(value: Content, replace = false) {
    const existing = tabs.find((t) => JSON.stringify(t.content) === JSON.stringify(value));
    if (existing && !replace) return focus(existing.id);
    if (replace && selected?.kind === 'data') {
      local.store({
        active,
        tabs: tabs.map((t) => (t.id === active ? { ...t, content: value } : t)),
      });
      return;
    }
    const id = crypto.randomUUID();
    local.store({ active: id, tabs: [...tabs, { id, content: value }] });
  }
  function close() {
    const index = tabs.findIndex((t) => t.id === active);
    const rest = tabs.filter((t) => t.id !== active);
    local.store({ active: rest[index]?.id ?? rest[rest.length - 1]?.id ?? empty.active, tabs: rest });
  }
  function started(id: string) {
    if (!owner || conversation) return;
    try {
      const raw = localStorage.getItem(key(null));
      if (raw && !localStorage.getItem(key(id))) {
        localStorage.setItem(key(id), raw);
        localStorage.removeItem(key(null));
      }
    } catch {
      /* Storage is optional. */
    }
  }
  return {
    tabs,
    active,
    selected,
    focus,
    open,
    close,
    started,
    library,
    failed: local.failed || library.failed,
  };
}
type Workspace = ReturnType<typeof useAgentTabs>;

function useDashboards() {
  const { items } = useSurfaces();
  return (items ?? []).flatMap((item) =>
    item.versions[0].pages
      .filter((page) => !page.to)
      .map((page) => ({
        page,
        library: item.id,
        name: item.versions[0].name,
      })),
  );
}

export function AgentTabLabels({ workspace }: { workspace: Workspace }) {
  const dashboards = useDashboards();
  useLayoutEffect(() => {
    document
      .querySelector('#agent-tabs [role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [workspace.active]);
  return workspace.tabs.map(({ id, content }) => {
    const title =
      content.kind === 'files'
        ? 'Files'
        : content.kind === 'data'
          ? content.view.title
          : (dashboards.find((d) => d.library === content.library && d.page.id === content.page)?.page.title ??
            'Unavailable');
    return (
      <TabsTrigger key={id} value={id} title={title}>
        <span className="max-w-40 truncate">{title}</span>
      </TabsTrigger>
    );
  });
}

export function OpenAgentTab({
  workspace,
  ask,
  inline = false,
}: {
  workspace: Workspace;
  ask: () => void;
  inline?: boolean;
}) {
  const dashboards = useDashboards();
  const [visible, setVisible] = useState(false);
  const button = 'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted';
  function choose(value: Content) {
    workspace.open(value);
    setVisible(false);
  }
  const choices = (
    <>
      <button
        className={button}
        onClick={() => {
          setVisible(false);
          ask();
        }}
      >
        <Sparkles className="size-4" />
        Create a view with Agent
      </button>
      <button className={button} onClick={() => choose({ kind: 'files' })}>
        <Folder className="size-4" />
        Files
      </button>
      {presets.map((view) => {
        const Icon =
          view.source === 'tasks'
            ? view.due === 'overdue'
              ? Clock
              : view.due
                ? CalendarDays
                : ListChecks
            : view.source === 'jobs'
              ? Briefcase
              : view.source === 'contacts'
                ? Users
                : Package;
        return (
          <button key={view.title} className={button} onClick={() => choose({ kind: 'data', view })}>
            <Icon className="size-4" />
            {view.title}
          </button>
        );
      })}
      {!!workspace.library.value.length && (
        <h3 className="border-t p-2 text-xs text-muted-foreground">Saved in Agent</h3>
      )}
      {workspace.library.value.map((view, i) => (
        <div key={i} className="flex items-center">
          <button
            aria-label={'Saved view ' + view.title}
            className={button}
            onClick={() => choose({ kind: 'data', view })}
          >
            {view.title}
          </button>
          <button
            className="p-2"
            aria-label={'Unsave ' + view.title}
            onClick={() => workspace.library.store(workspace.library.value.filter((_, j) => j !== i))}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
      {!!dashboards.length && <h3 className="border-t p-2 text-xs text-muted-foreground">Surface dashboards</h3>}
      {dashboards.map(({ library, page, name }) => (
        <button
          key={library + page.id}
          className={button}
          onClick={() => choose({ kind: 'dashboard', library, page: page.id })}
        >
          {name} / {page.title}
        </button>
      ))}
    </>
  );
  if (inline)
    return (
      <div className="m-auto w-full max-w-xs p-5">
        <h2 className="mb-3 px-2 font-medium">Open a view</h2>
        {choices}
      </div>
    );
  return (
    <Popover open={visible} onOpenChange={setVisible}>
      <PopoverTrigger
        aria-label="Open workspace tab"
        title="Open workspace tab"
        className="rounded-md p-2 hover:bg-muted"
      >
        <Plus className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70dvh] overflow-auto p-2">
        {choices}
      </PopoverContent>
    </Popover>
  );
}

export function AgentTabBody({ workspace }: { workspace: Workspace }) {
  const dashboards = useDashboards();
  const Page = usePlugins().find((p) => p.surfacePage)?.surfacePage;
  const { selected, library } = workspace;
  if (!selected || selected.kind === 'files') return null;
  const dashboard =
    selected.kind === 'dashboard' &&
    dashboards.find((d) => d.library === selected.library && d.page.id === selected.page);
  const bookmarked =
    selected.kind === 'data' && library.value.some((v) => JSON.stringify(v) === JSON.stringify(selected.view));
  return (
    <TabsContent value={workspace.active} key={workspace.active} className="min-w-0 space-y-3">
      <div className="flex justify-end gap-2">
        {selected.kind === 'data' && (
          <button
            className="btn"
            disabled={bookmarked}
            onClick={() => library.store([...library.value, selected.view])}
          >
            {bookmarked ? <Check className="size-4" /> : <Bookmark className="size-4" />}
            {bookmarked ? 'Saved' : 'Save in Agent'}
          </button>
        )}
        <button className="btn" onClick={workspace.close}>
          <X className="size-4" />
          Close tab
        </button>
      </div>
      {selected.kind === 'data' ? (
        <AgentDataView view={selected.view} />
      ) : dashboard && Page ? (
        <div
          onClickCapture={(event) => {
            const link = event.target instanceof Element && event.target.closest('a');
            if (link) {
              event.preventDefault();
              window.open(link.href, '_blank', 'noopener');
            }
          }}
        >
          <Page page={dashboard.page} />
        </div>
      ) : (
        <p>This dashboard is unavailable.</p>
      )}
    </TabsContent>
  );
}
