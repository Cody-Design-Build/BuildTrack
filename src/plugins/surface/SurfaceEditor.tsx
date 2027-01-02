import { useSurfaceDestinations } from '../../components/SurfaceDestinations';
import { CompositionEditor, starterComposition } from '../../components/CompositionEditor';
import { ArrowDown, ArrowUp, LayoutPanelLeft, MessagesSquare, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PageEvidence } from '../../components/PageEvidence';
import { Button } from '../../components/ui/button';
import { nativeRoute, parseSurface, type Surface, type SurfacePage } from '../../surface';
import { Page } from './Page';

const format = {
  name: 'Surface name',
  layout: 'application',
  pages: [{
    id: 'unique-lowercase-slug',
    title: 'Page title',
    blocks: [
      { kind: 'text', text: 'Plain text' },
      { kind: 'card', title: 'Count', source: 'overdue' },
      { kind: 'table', title: 'Rows', source: 'lookahead' },
      { kind: 'link', title: 'Jobs', to: '/jobs' },
    ],
  }],
};

const layouts = [
  { id: 'application', title: 'Application-first', icon: LayoutPanelLeft, description: 'Pages on the left, work in the center, Agent on the right.' },
  { id: 'conversation', title: 'Conversation-first', icon: MessagesSquare, description: 'Sessions on the left, chat in the center, views on the right.' },
] as const;
const sources = [
  { id: 'tasks', title: 'Open tasks' },
  { id: 'jobs', title: 'Active jobs' },
  { id: 'overdue', title: 'Overdue tasks' },
  { id: 'lookahead', title: 'Due in the next 14 days' },
] as const;
const field = 'h-9 min-w-0 rounded-md border bg-background px-3 text-sm';

function serialize(surface: Surface) {
  const pretty = JSON.stringify(surface, null, 2);
  return pretty.length > 50000 ? JSON.stringify(surface) : pretty;
}

// Keep a single draft for the visual editor, raw edits and reviewed Agent fills.
// Allow a temporarily blank name and trailing spaces while the user types.
function editable(draft: string) {
  try {
    const raw = JSON.parse(draft);
    if (typeof raw?.name !== 'string') return;
    const surface = parseSurface(JSON.stringify({ ...raw, name: raw.name.trim() || 'Untitled' }));
    return { ...surface, name: raw.name };
  } catch {
    return undefined;
  }
}

function PageList({ surface, update }: { surface: Surface; update: (value: Surface) => void }) {
  const available = useSurfaceDestinations();
  const { pages } = surface;
  const [choice, setChoice] = useState('composition');
  const [editing, setEditing] = useState<string>();
  const [title, setTitle] = useState('');
  const [source, setSource] = useState<string>('tasks');
  const data = sources.find(item => item.id === source) ?? sources[0];
  const destinations = available.filter(item => nativeRoute.safeParse(item.to).success && !pages.some(page => page.to === item.to));

  function move(index: number, offset: number) {
    const next = [...pages];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    update({ ...surface, pages: next });
  }

  function add() {
    const item = destinations.find(item => item.to === choice);
    const route = nativeRoute.safeParse(item?.to);
    const id = crypto.randomUUID();
    let page: SurfacePage;
    if (choice === 'composition' || choice === 'blank') {
      page = { id, title: title.trim() || 'Overview', blocks: [], composition: choice === 'blank' ? { rows: [] } : starterComposition() };
      setEditing(id);
    } else if (choice === 'dashboard') {
      page = { id, title: title.trim() || data.title, blocks: [{ kind: 'table', title: data.title, source: data.id }] };
    } else if (item && route.success) {
      page = { id, title: item.label, to: route.data, blocks: [] };
    } else return;
    update({ ...surface, pages: [...pages, page] });
    setChoice('composition');
    setTitle('');
  }

  const selected = pages.find(page => page.id === editing);
  return <div className="space-y-2">
    <h2 className="text-sm font-medium">{surface.layout === 'conversation' ? 'Right panel views' : 'Sidebar pages'}</h2>
    <ol className="max-h-64 divide-y overflow-auto rounded-lg border">
      {pages.map((page, i) => <li key={page.id} className="flex items-center gap-1 px-2 py-1 text-sm">
        <span className="min-w-0 flex-1 truncate pl-1" title={page.title}>{page.title}</span>
        {page.composition ? <Button variant="outline" size="sm" aria-label={'Configure ' + page.title}
          onClick={() => setEditing(editing === page.id ? undefined : page.id)}>{editing === page.id ? 'Done' : 'Configure'}</Button> :
        <span className="hidden text-xs text-muted-foreground sm:inline">{page.to ? 'Built-in' : page.view ? 'Data view' : 'Dashboard'}</span>}
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${page.title} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${page.title} down`} disabled={i === pages.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${page.title}`} disabled={pages.length === 1}
          onClick={() => update({ ...surface, pages: pages.filter(p => p.id !== page.id) })}><X /></Button>
      </li>)}
    </ol>
    {pages.length === 20 ? <p className="text-sm text-muted-foreground">Remove a page to add another.</p> :
      <div className="flex flex-wrap items-center gap-2">
        <select className={field} aria-label="Add page" value={choice} onChange={event => setChoice(event.target.value)}>
          <option value="composition">Composed view</option>
          <option value="blank">Blank page</option>
          <option value="dashboard">Dashboard</option>
          {destinations.map(item => <option key={item.to} value={item.to}>{item.label}</option>)}
        </select>
        {(choice === 'composition' || choice === 'blank') && <input className={field + ' flex-1 basis-40'} aria-label="View name" placeholder="View name" maxLength={80}
          value={title} onChange={event => setTitle(event.target.value)} />}
        {choice === 'dashboard' && <>
          <select className={field} aria-label="Dashboard data" value={source} onChange={event => setSource(event.target.value)}>
            {sources.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <input className={field + ' flex-1 basis-40'} aria-label="Dashboard name" placeholder="Dashboard name" maxLength={80}
            value={title} onChange={event => setTitle(event.target.value)} />
        </>}
        <Button variant="outline" onClick={add}><Plus />Add page</Button>
      </div>}
    {selected?.composition && <section className="space-y-3 rounded-lg border p-3" key={selected.id}>
      <h3 className="text-sm font-semibold">{selected.title}</h3>
      <CompositionEditor value={selected.composition} onChange={composition => update({
        ...surface, pages: pages.map(page => page === selected ? { ...page, composition } : page),
      })} />
    </section>}
  </div>;
}

export function SurfaceEditor({ value, onSave }: { value: Surface; onSave: (next: Surface) => void }) {
  const available = useSurfaceDestinations();
  const [initial] = useState(() => serialize(value));
  const [draft, setDraft] = useState(initial);
  const surface = useMemo(() => editable(draft), [draft]);
  const [preview, setPreview] = useState<Surface>();
  const [error, setError] = useState('');
  function edit(text: string) {
    setDraft(text);
    setPreview(undefined);
    setError('');
  }
  // Only the definition is shared with Agent, never the records behind its blocks.
  const rows = [];
  for (let offset = 0; offset < Math.min(draft.length, 72000); offset += 3000)
    rows.push({ offset, text: draft.slice(offset, offset + 3000) });

  return <div className="space-y-4">
    <PageEvidence label="Surface · Sidebar editor" rows={rows} scope={{
      unsaved: draft !== initial, truncated: draft.length > 72000, example: format, layouts: layouts.map(item => item.id),
      sources: { jobs: 'active jobs', tasks: 'open tasks', overdue: 'overdue open tasks', lookahead: 'open tasks due today through the next 13 days' }, links: ['/jobs', '/tasks', '/schedule'], nativePages: available.map(i => i.to).filter(to => nativeRoute.safeParse(to).success), error,
    }} />
    <p className="text-sm text-muted-foreground">This surface is private to you in this browser. Messages to Agent from this editor include the draft.</p>
    {surface && <div className="space-y-4" data-agent-ui>
      <label className="grid gap-1.5 text-sm font-medium">Surface name
        <input className={field} maxLength={80} value={surface.name} onChange={event => edit(serialize({ ...surface, name: event.target.value }))} />
      </label>
      <div role="group" aria-label="Surface layout" className="grid gap-2 sm:grid-cols-2">
        {layouts.map(({ id, title, icon: Icon, description }) => <button key={id} type="button" aria-label={title}
          aria-pressed={(surface.layout ?? 'application') === id}
          className="rounded-lg border p-3 text-left text-sm hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5"
          onClick={() => edit(serialize({ ...surface, layout: id }))}>
          <span className="flex items-center gap-2 font-medium"><Icon className="size-4" />{title}</span>
          <span className="mt-1 block text-xs text-muted-foreground">{description}</span>
        </button>)}
      </div>
      <PageList surface={surface} update={next => edit(serialize(next))} />
    </div>}
    <label className="grid gap-1.5 text-sm font-medium">Advanced definition
      <textarea aria-label="Surface definition" data-template-source="surface" data-unsaved={draft !== initial} spellCheck={false}
        className="w-full rounded-md border bg-background p-3 font-mono text-xs font-normal" rows={5}
        value={draft} onChange={event => edit(event.target.value)} />
    </label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => {
        try { setPreview(preview ? undefined : parseSurface(draft)); }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid definition.'); }
      }}>{preview ? 'Hide preview' : 'Preview pages'}</Button>
      <Button key={draft} onClick={() => {
        try { onSave(parseSurface(draft)); }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save surface.'); }
      }}>Save surface</Button>
    </div>
    {preview && <section aria-label="Page preview" className="space-y-6 border-t pt-5">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Preview · {preview.name}</h2>
      {preview.pages.map(page => <div key={page.id} inert><Page page={page}/></div>)}
    </section>}
  </div>;
}
