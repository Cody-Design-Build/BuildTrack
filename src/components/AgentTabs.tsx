import { useSurfaceDestinations } from './SurfaceDestinations';
import { useVisibleSurfaces } from '../PublishedSurfaces';
import { composeList, composedViewSchema, type ComposedView } from '../composition';
import { CompositionView } from './CompositionView';
import { CompositionEditor, starterComposition } from './CompositionEditor';
import { Button } from './ui/button';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  Bookmark,
  Plus,
  Sparkles,
  X,
  Folder,
  CalendarDays,
  Clock,
  Settings,
  ArrowUpRight,
  PanelsTopLeft,
} from 'lucide-react';
import { useVisibleSidebarItems } from './useSidebarNav';
import { agentViewSchema, type AgentView } from '../agent-view';
import type { Library, SurfacePage } from '../surface';
import { useSurfaces } from '../useSurfaces';
import { usePlugins } from '../plugins/registry';
import { AgentDataView } from './AgentDataView';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { TabsContent, TabsTrigger } from './ui/tabs';

const content = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('files') }),
  composedViewSchema.extend({ kind: z.literal('composition') }),
  z.object({ kind: z.literal('data'), view: agentViewSchema }),
  z.object({ kind: z.literal('dashboard'), library: z.uuid(), page: z.string() }),
]);
type Content = z.infer<typeof content>;
type CompositionTabContent = Extract<Content, { kind: 'composition' }>;
const session = z.object({
  active: z.string(),

  tabs: z.array(z.object({ id: z.uuid(), content, history: z.array(content).max(5).optional() })),
});
const saved = z.array(agentViewSchema);
const empty = { active: '', tabs: [] };
const shortcuts = [
  { icon: Clock, view: { title: 'Overdue tasks', source: 'tasks', due: 'overdue', groupBy: 'job' } },
  { icon: CalendarDays, view: { title: 'Next two weeks', source: 'tasks', due: 'lookahead', groupBy: 'job' } },
] satisfies { icon: typeof Clock; view: AgentView }[];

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

function pageContent(library: string, page: SurfacePage): Content {
  if (page.view) return { kind: 'data', view: { ...page.view, title: page.title } };
  const parsed = agentViewSchema.safeParse({ source: page.to?.slice(1), title: page.title });
  if (parsed.success) return { kind: 'data', view: parsed.data };
  return { kind: 'dashboard', library, page: page.id };
}

export function useAgentTabs(owner: string, conversation: string | null, surface?: Library[number]) {
  const key = (id: string | null) =>
    owner && 'bt-agent-tabs.v1:' + JSON.stringify(surface ? [owner, id, surface.id] : [owner, id]);
  const local = useLocal(key(conversation), session, empty);
  const defaults = useMemo<z.infer<typeof session>>(() => {
    if (!surface) return empty;
    const tabs = surface.versions[0].pages.map((page) => ({
      id: crypto.randomUUID(),
      content: pageContent(surface.id, page),
    }));
    return { tabs, active: tabs[0].id };
  }, [surface]);
  const library = useLocal(owner && 'bt-agent-views.v1:' + owner, saved, []);
  const { tabs, active: savedActive } = local.value === empty ? defaults : local.value;
  const active = tabs.find((t) => t.id === savedActive)?.id ?? tabs[0]?.id ?? '';
  const tab = tabs.find((t) => t.id === active);
  const selected = tab?.content;
  // Keep unsaved edits out of storage and Agent context. A different session can never inherit them.
  const [drafts, setDrafts] = useState(
    new Map<Content, { original: CompositionTabContent; draft: CompositionTabContent }>(),
  );
  const editing = selected && drafts.get(selected);
  const live = useRef<{ tab: CompositionTabContent; value: ComposedView } | null>(null);
  function currentView(): ComposedView | undefined {
    if (selected?.kind !== 'composition') return;
    if (live.current?.tab === selected) return live.current.value;
    const { title, composition } = editing?.original ?? selected;
    return { title, composition };
  }
  function edit(draft?: CompositionTabContent) {
    if (selected?.kind !== 'composition') return;
    const next = new Map(drafts);
    if (draft) next.set(selected, { original: editing?.original ?? draft, draft });
    else next.delete(selected);
    setDrafts(next);
  }
  function revise(value: Content) {
    if (selected?.kind !== 'data' && selected?.kind !== 'composition') return;
    const previous = selected.kind === 'composition' ? { ...selected, ...currentView() } : selected;
    local.store({
      active,
      tabs: tabs.map((t) =>
        t.id === active ? { ...t, content: value, history: [previous, ...(t.history ?? [])].slice(0, 5) } : t,
      ),
    });
  }
  function undo() {
    if (!tab?.history?.length || editing) return;
    const [content, ...history] = tab.history;
    local.store({ active, tabs: tabs.map((t) => (t.id === active ? { ...t, content, history } : t)) });
  }
  function focus(id: string) {
    local.store({ active: id, tabs });
  }
  function open(value: Content, replace = false) {
    const existing = tabs.find((t) => JSON.stringify(t.content) === JSON.stringify(value));
    if (existing && !replace) return focus(existing.id);
    if (replace && (selected?.kind === 'data' || selected?.kind === 'composition')) {
      local.store({
        active,
        tabs: tabs.map((t) => (t.id === active ? { ...t, content: value } : t)),
      });
      return;
    }
    const id = crypto.randomUUID();
    local.store({ active: id, tabs: [...tabs, { id, content: value }] });
  }
  function close(id: string) {
    const index = tabs.findIndex((t) => t.id === id);
    const closing = tabs[index]?.content;
    if (closing && drafts.has(closing)) {
      const next = new Map(drafts);
      next.delete(closing);
      setDrafts(next);
    }
    const rest = tabs.filter((t) => t.id !== id);
    local.store({
      active: id !== active ? active : (rest[index]?.id ?? rest[rest.length - 1]?.id ?? empty.active),
      tabs: rest,
    });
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
    edit,
    editing: !!editing,
    draft: editing?.draft,
    live,
    get composedView() {
      return currentView();
    },
    revise,
    undo: tab?.history?.length && !editing ? undo : undefined,
    focus,
    open,
    openSuggestion(view: AgentView | ComposedView, replace = false) {
      const value: Content = 'composition' in view ? { kind: 'composition', ...view } : { kind: 'data', view };
      if (replace && !editing) revise(value);
      else open(value);
    },
    close,
    started,
    library,
    restore: surface ? () => local.store(defaults) : undefined,
    failed: local.failed || library.failed,
  };
}
type Workspace = ReturnType<typeof useAgentTabs>;

function useDashboards() {
  const items = useVisibleSurfaces();
  return (items ?? []).flatMap((item) =>
    item.versions[0].pages.map((page) => ({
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
        : content.kind === 'composition'
          ? content.title
          : content.kind === 'data'
            ? content.view.title
            : (dashboards.find((d) => d.library === content.library && d.page.id === content.page)?.page.title ??
              'Unavailable');
    return (
      <div
        key={id}
        className={
          'flex h-full shrink-0 items-center border-b-2 px-1 ' +
          (workspace.active === id ? 'border-primary bg-muted' : 'border-transparent hover:bg-muted/60')
        }
      >
        <TabsTrigger
          value={id}
          title={title}
          className="h-8 rounded-sm after:hidden"
          onKeyDown={(e) => {
            if (e.key === 'Delete') {
              e.preventDefault();
              workspace.close(id);
            }
          }}
        >
          <span className="max-w-36 truncate">{title}</span>
        </TabsTrigger>
        <button
          aria-label={'Close ' + title}
          title={'Close ' + title}
          onClick={() => workspace.close(id)}
          className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
    );
  });
}

type LauncherProps = { workspace: Workspace; ask: () => void };

function ViewMenu({ workspace, ask, done }: LauncherProps & { done: () => void }) {
  const items = useVisibleSidebarItems();
  const destinations = useSurfaceDestinations(items);
  const surfaces = useVisibleSurfaces();
  const fromList = workspace.selected?.kind === 'data' && composeList(workspace.selected.view);
  const button =
    'flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0';
  const heading = 'mt-3 border-t px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground';
  function choose(value: Content) {
    workspace.open(value);
    done();
  }
  // Prefer an in-pane reader when the active module has a supported data source.
  function destination(to: string, title: string, Icon: typeof Folder, key: string) {
    const parsed = agentViewSchema.safeParse({ source: to.slice(1), title });
    if (parsed.success)
      return (
        <button key={key} className={button} onClick={() => choose({ kind: 'data', view: parsed.data })}>
          <Icon />
          {title}
        </button>
      );
    return (
      <a key={key} className={button} href={to} target="_blank" rel="noopener" onClick={done}>
        <Icon />
        {title}
        <ArrowUpRight className="ml-auto text-muted-foreground" />
      </a>
    );
  }
  return (
    <>
      <h2 className="px-2 pb-2 font-medium">What would you like to open?</h2>
      <button
        className={button}
        onClick={() => {
          done();
          ask();
        }}
      >
        <Sparkles />
        Create a view with Agent
      </button>
      <button
        className={button}
        onClick={() => choose({ kind: 'composition', title: 'Overview', composition: starterComposition() })}
      >
        <PanelsTopLeft /> Compose view
      </button>
      {fromList && (
        <button className={button} onClick={() => choose({ kind: 'composition', ...fromList })}>
          <PanelsTopLeft /> Compose from current list
        </button>
      )}
      {workspace.restore && (
        <button
          className={button}
          onClick={() => {
            workspace.restore?.();
            done();
          }}
        >
          <PanelsTopLeft />
          Reset tabs to surface defaults
        </button>
      )}
      <button className={button} onClick={() => choose({ kind: 'files' })}>
        <Folder />
        Files
      </button>
      {destination('/settings', 'Settings', Settings, 'settings')}
      {!!workspace.library.value.length && <h3 className={heading}>Saved views</h3>}
      {workspace.library.value.map((view, i) => (
        <div key={i} className="flex items-center">
          <button
            aria-label={'Saved view ' + view.title}
            className={button}
            onClick={() => choose({ kind: 'data', view })}
          >
            <Bookmark />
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
      {surfaces?.map(({ id, versions: [surface] }) => (
        <section key={id}>
          <h3 className={heading}>{surface.name}</h3>
          {surface.pages.map((page) => {
            const title = surface.name + ' / ' + page.title;
            if (!page.to)
              return (
                <button
                  key={page.id}
                  aria-label={title}
                  className={button}
                  onClick={() => choose(pageContent(id, page))}
                >
                  <PanelsTopLeft />
                  {page.title}
                </button>
              );
            const item = destinations.find((i) => i.to === page.to);
            return item && destination(item.to, page.title, item.icon, page.id);
          })}
        </section>
      ))}
      <h3 className={heading}>BuildTrack</h3>
      {items.map((item) =>
        destination(item.to, item.to === '/files' ? 'Company files' : item.label, item.icon, item.to),
      )}
      {items.some((i) => i.to === '/tasks') &&
        shortcuts.map(({ view, icon: Icon }) => (
          <button key={view.title} className={button} onClick={() => choose({ kind: 'data', view })}>
            <Icon />
            {view.title}
          </button>
        ))}
    </>
  );
}

export function OpenAgentTab({ inline = false, ...props }: LauncherProps & { inline?: boolean }) {
  const [visible, setVisible] = useState(false);
  const menu = <ViewMenu {...props} done={() => setVisible(false)} />;
  if (inline) return <div className="m-auto w-full max-w-sm px-6 py-8">{menu}</div>;
  return (
    <Popover open={visible} onOpenChange={setVisible}>
      <PopoverTrigger
        aria-label="Open workspace tab"
        title="Open workspace tab"
        className="shrink-0 rounded-md p-2 hover:bg-muted"
      >
        <Plus className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70dvh] overflow-auto p-3">
        {menu}
      </PopoverContent>
    </Popover>
  );
}

type TaskView = Extract<AgentView, { source: 'tasks' }>;
const presets: TaskView[] = [
  { source: 'tasks', title: 'Tasks' },
  { source: 'tasks', title: 'Assigned to me', assignedTo: 'me', status: 'Open' },
  { source: 'tasks', title: 'Open', status: 'Open' },
  { source: 'tasks', title: 'Due today', due: 'today' },
  { source: 'tasks', title: 'Overdue', due: 'overdue' },
  { source: 'tasks', title: 'Next 14 days', due: 'lookahead' },
  { source: 'tasks', title: 'Done', status: 'Done' },
];

function TaskControls({ workspace, view }: { workspace: Workspace; view: TaskView }) {
  const { library } = workspace;
  const savedTasks = library.value.filter((v) => v.source === 'tasks');
  const choices = [...presets, ...savedTasks];
  const definition = JSON.stringify(agentViewSchema.parse(view));
  const current = choices.findIndex((v) => JSON.stringify(agentViewSchema.parse(v)) === definition);
  function replace(next: TaskView) {
    workspace.open({ kind: 'data', view: agentViewSchema.parse(next) }, true);
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Task view"
        className="h-8 max-w-full rounded-md border bg-background px-2 text-sm"
        value={current}
        onChange={(e) => replace(choices[Number(e.target.value)])}
      >
        {current < 0 && (
          <option value="-1" disabled>
            Custom
          </option>
        )}
        {presets.map((v, i) => (
          <option key={i} value={i}>
            {i ? v.title : 'All tasks'}
          </option>
        ))}
        {!!savedTasks.length && (
          <optgroup label="Saved views">
            {savedTasks.map((v, i) => (
              <option key={i} value={presets.length + i}>
                {v.title}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <input
        type="search"
        aria-label="Search tasks or jobs"
        placeholder="Search tasks or jobs"
        className="h-8 min-w-0 flex-[1_1_10rem] rounded-md border bg-transparent px-2"
        maxLength={160}
        value={view.search ?? ''}
        onChange={(e) => {
          const search = e.target.value.trimStart();
          workspace.open({ kind: 'data', view: { ...view, search: search || undefined } }, true);
        }}
      />
      {current < 0 && (
        <Popover>
          <PopoverTrigger className="rounded p-2 hover:bg-muted" title="Bookmark view" aria-label="Bookmark view">
            <Bookmark className="size-4" />
          </PopoverTrigger>
          <PopoverContent align="end">
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const title = String(new FormData(e.currentTarget).get('title')).trim();
                const next = { ...view, title };
                library.store([...library.value, agentViewSchema.parse(next)]);
                replace(next);
              }}
            >
              <label className="block text-sm">
                Task view name
                <input
                  name="title"
                  required
                  pattern=".*\S.*"
                  maxLength={80}
                  defaultValue={(view.search || view.title).slice(0, 80)}
                  className="mt-1 w-full rounded-md border bg-transparent p-2"
                />
              </label>
              <button className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">
                Save task view
              </button>
            </form>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function AddToSurface({ view }: { view: AgentView | ComposedView }) {
  const { items, save } = useSurfaces();
  const [message, setMessage] = useState('');
  if (!items) return null;
  return (
    <Popover onOpenChange={() => setMessage('')}>
      <PopoverTrigger
        aria-label="Add to surface"
        title="Add to surface"
        className="shrink-0 rounded p-1 hover:bg-muted"
      >
        <PanelsTopLeft className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="space-y-3">
        <form
          className="grid gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const title = String(form.get('title')).trim();
            if (!title) return setMessage('Enter a page name.');
            const id = String(form.get('surface'));
            const current = items.find((item) => item.id === id)?.versions[0];
            if (id && !current) return setMessage('Surface unavailable.');
            const source = 'composition' in view ? { composition: view.composition } : { view: { ...view, title } };
            const page = { id: crypto.randomUUID(), title, ...source, blocks: [] };
            const target = current ?? { name: title, pages: [] };
            try {
              save(id || crypto.randomUUID(), { ...target, pages: [...target.pages, page] });
              setMessage('Saved to ' + target.name + '.');
            } catch (error) {
              setMessage(error instanceof Error ? error.message : 'Could not save the view.');
            }
          }}
        >
          <label>
            Page name
            <input
              name="title"
              required
              maxLength={80}
              defaultValue={view.title}
              className="mt-1 w-full rounded border bg-background p-2"
            />
          </label>
          <label>
            Destination
            <select name="surface" className="mt-1 w-full rounded border bg-background p-2">
              <option value="">New application surface</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.versions[0].name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="rounded bg-primary px-3 py-2 text-primary-foreground"
            disabled={message.startsWith('Saved to ')}
          >
            Save page
          </button>
        </form>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

// CompositionView owns live sorting and filters. Capture the definition after commit, never rendered rows.
function LiveDefinition({
  workspace,
  tab,
  value,
}: {
  workspace: Workspace;
  tab: CompositionTabContent;
  value: ComposedView;
}) {
  const { live } = workspace;
  useLayoutEffect(() => {
    live.current = { tab, value };
    return () => {
      live.current = null;
    };
  }, [live, tab, value]);
  return null;
}

function CompositionTab({ workspace, tab }: { workspace: Workspace; tab: CompositionTabContent }) {
  const { draft, edit: setDraft } = workspace;
  if (draft)
    return (
      <div className="grid min-w-0 gap-4 p-2">
        <label className="grid gap-1 text-sm font-medium">
          View name
          <input
            className="min-w-0 rounded-md border bg-background p-2"
            maxLength={80}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
        </label>
        <CompositionEditor
          value={draft.composition}
          onChange={(composition) => setDraft({ ...draft, composition })}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDraft(undefined)}>
            Cancel
          </Button>
          <Button
            disabled={!draft.title.trim()}
            onClick={() => {
              workspace.revise({ ...draft, title: draft.title.trim() });
              setDraft(undefined);
            }}
          >
            Apply view
          </Button>
        </div>
      </div>
    );
  return (
    <CompositionView
      key={JSON.stringify(tab)}
      title={tab.title}
      value={tab.composition}
      external
      actions={(current) => (
        <>
          <LiveDefinition workspace={workspace} tab={tab} value={{ title: tab.title, composition: current }} />
          <Button variant="outline" size="sm" onClick={() => setDraft({ ...tab, composition: current })}>
            Edit view
          </Button>
          <AddToSurface view={{ title: tab.title, composition: current }} />
        </>
      )}
    />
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
  const custom =
    selected.kind === 'data' &&
    Object.keys(selected.view).length > 2 &&
    !shortcuts.some(({ view }) => JSON.stringify(agentViewSchema.parse(view)) === JSON.stringify(selected.view));
  const bookmarked =
    selected.kind === 'data' && library.value.some((v) => JSON.stringify(v) === JSON.stringify(selected.view));
  return (
    <TabsContent value={workspace.active} key={workspace.active} className="min-w-0">
      {workspace.undo && (
        <Button size="sm" variant="ghost" onClick={workspace.undo}>
          Undo view change
        </Button>
      )}
      {selected.kind === 'composition' ? (
        <CompositionTab workspace={workspace} tab={selected} />
      ) : selected.kind === 'data' ? (
        <AgentDataView
          view={selected.view}
          controls={selected.view.source === 'tasks' && <TaskControls workspace={workspace} view={selected.view} />}
          action={
            <>
              <AddToSurface view={selected.view} />
              {selected.view.source !== 'tasks' && custom && !bookmarked && (
                <button
                  className="rounded p-1 hover:bg-muted"
                  title="Bookmark view"
                  aria-label="Bookmark view"
                  onClick={() => library.store([...library.value, selected.view])}
                >
                  <Bookmark className="size-4" />
                </button>
              )}
            </>
          }
        />
      ) : dashboard && dashboard.page.to ? (
        <NativeDestination page={dashboard.page} />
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

function NativeDestination({ page }: { page: SurfacePage }) {
  const available = useSurfaceDestinations(useVisibleSidebarItems());
  if (!available.some((item) => item.to === page.to)) return <p>Page unavailable</p>;
  return (
    <a className="inline-flex items-center gap-2 p-4 underline" href={page.to} target="_blank" rel="noopener">
      Open {page.title} <ArrowUpRight className="size-4" />
    </a>
  );
}
