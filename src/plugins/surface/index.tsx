import { nativeAgent } from '../../components/NativeAgent';
import { PageEvidence } from '../../components/PageEvidence';
import { SearchInput } from '../../components/Detail';
import { AgentDataView } from '../../components/AgentDataView';
import type { AgentView } from '../../agent-view';
import { useState } from 'react';
import { Link, matchPath, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileText, Pencil } from 'lucide-react';
import { useSurfaces } from '../../useSurfaces';
import { definePlugin, type PluginNavItem } from '../sdk';
import { SurfaceEditor } from './SurfaceEditor';
import { Page } from './Page';
import { nativeRoute, viewLinks, type Surface } from '../../surface';
import { useAvailableSidebarItems, useSidebarPreferences } from '../../components/useSidebarNav';
import { resolveVisibleSidebarItems } from '../../sidebarNav';
import { useActiveView } from '../../useActiveView';
import { cn } from '@/lib/utils';
import base from './base';

function starter(visible: PluginNavItem[]): Surface {
  return {
    name: 'Surface 2',
    pages: [
      { id: 'morning', title: 'Morning dashboard', blocks: [
        { kind: 'card', title: 'Active jobs', source: 'jobs' },
        { kind: 'card', title: 'Open tasks', source: 'tasks' },
        { kind: 'card', title: 'Overdue', source: 'overdue' },
        { kind: 'table', title: 'Past due', source: 'overdue' },
        { kind: 'link', title: 'Open schedule', to: '/schedule' },
      ] },
      { id: 'lookahead', title: 'Two-week lookahead', blocks: [
        { kind: 'table', title: 'Due in the next 14 days', source: 'lookahead' },
      ] },
      ...visible.flatMap(({ to, label }) => {
        const route = nativeRoute.safeParse(to);
        return route.success ? [{ id: to.slice(1) || 'home', title: label, blocks: [], to: route.data }] : [];
      }),
    ],
  };
}

const item = 'flex items-center gap-2 rounded-md p-2 text-sm hover:bg-muted aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary';
function Sidebar({ collapsed }: { collapsed: boolean }) {
  const { entry } = useActiveView();
  const { pathname } = useLocation();
  const available = useAvailableSidebarItems();
  if (!entry) return null;
  return <nav className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3" aria-label="View pages">
    <div className="flex flex-col gap-0.5">
      {viewLinks(entry.versions[0], available).map(({ page, item }) => {
        const Icon = item?.icon ?? FileText;
        const href = `/surface/${entry.id}/${page.id}`;
        const active = pathname === href || pathname === href + '/edit' ||
          (page.to && !!matchPath({ path: page.to, end: page.to === '/' }, pathname));
        return <Link key={page.id} to={href} title={page.title} aria-label={page.title}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex h-9 items-center gap-3 rounded-md px-2.5 text-sm font-medium text-sidebar-foreground outline-none transition-colors',
            'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
            active && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
            collapsed && 'justify-center px-0',
          )}>
          <Icon className="size-[18px] shrink-0" strokeWidth={1.9} />
          {!collapsed && <span className="truncate">{page.title}</span>}
        </Link>;
      })}
    </div>
  </nav>;
}

function DataPage({ view, title }: { view: AgentView; title: string }) {
  const [search, setSearch] = useState(view.search ?? '');
  const current = { ...view, title, search: search.trim() || undefined };
  return <>
    <PageEvidence label={title} scope={current} rows={[]} />
    <AgentDataView view={current} controls={
      <SearchInput value={search} onChange={setSearch} placeholder="Search this view" />
    } />
  </>;
}

function Workspace() {
  const { id, page } = useParams();
  const { pathname } = useLocation();
  const { items, save, key, enabled } = useSurfaces();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const versions = items?.find(entry => entry.id === id)?.versions;
  const { available, preferences } = useSidebarPreferences();
  const current = versions?.[0] ?? starter(resolveVisibleSidebarItems(preferences, available));
  const selected = current.pages.find(p => p.id === page);
  const editing = !id || !!matchPath('/surface/:id/:page/edit', pathname);
  function apply(value: Surface) {
    const target = id ?? crypto.randomUUID();
    save(target, value);
    const next = value.pages.find(p => p.id === page) ?? value.pages[0];
    navigate(`/surface/${target}/${next.id}`, { replace: true });
    setError('');
  }
  if (!enabled) return <Navigate replace to="/" />;
  if (!items || (id && !versions)) return <div className="p-6">View unavailable in this browser. <Link className="underline" to="/">Return home</Link></div>;
  if (id && !selected) return <Navigate replace to={`/surface/${id}/${current.pages[0].id}`} />;
  if (!editing && current.layout === 'conversation') {
    if (nativeAgent) return <Navigate replace to={'/agent?surface=' + id} />;
    return <p className="p-6">This surface requires Agent. <Link className="underline" to={pathname + '/edit'}>Edit surface</Link></p>;
  }
  if (!editing && selected?.to && available.some(item => item.to === selected.to))
    return <Navigate replace to={selected.to} state={{ surfaceId: id }} />;
  return <div className="page scroll">
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-8">
      <div className="flex flex-wrap items-center justify-end gap-2">
          {!editing && versions?.[1] && <button className={item} onClick={() => {
            try { apply(versions[1]); } catch { setError('Could not restore. Reload and try again.'); }
          }}>Restore previous</button>}
          {editing ? <Link className={item} to={id ? `/surface/${id}/${page}` : '/'}>Cancel</Link>
            : <Link className={item} to={pathname + '/edit'}><Pencil size={14}/> Edit surface</Link>}
      </div>
      {error && <p role="alert">{error}</p>}
      {editing ? <>
        <h1 className="text-2xl font-semibold">{id ? 'Edit surface' : 'New surface'}</h1>
        <SurfaceEditor key={JSON.stringify([key, id, versions?.[0]])} value={current} onSave={apply}/>
      </> : selected?.to
        ? <p className="text-muted-foreground">{selected.title} · Page unavailable</p>
        : selected?.view
          ? <DataPage key={JSON.stringify([id, page, selected.view])} title={selected.title} view={selected.view} />
          : selected && <Page page={selected}/>}
    </div>
  </div>;
}

export default definePlugin({
  ...base,
  surfacePage: Page,
  routes: ['/surface/new', '/surface/:id/:page', '/surface/:id/:page/edit'].map(path => ({
    path, component: Workspace, sidebar: Sidebar,
  })),
});
