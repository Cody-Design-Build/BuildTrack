import { useState } from 'react';
import { Link, matchPath, Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileText, Pencil, ArrowLeft } from 'lucide-react';
import { useSurfaces } from '../../useSurfaces';
import { definePlugin } from '../sdk';
import { SurfaceEditor } from './SurfaceEditor';
import { Page } from './Page';
import type { Surface } from '../../surface';
import base from './base';

const starter: Surface = {
  name: 'Project Management',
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
  ],
};

const item = 'flex items-center gap-2 rounded-md p-2 text-sm hover:bg-muted aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary';
function Sidebar({ collapsed }: { collapsed: boolean }) {
  const route = matchPath('/surface/:id/*', useLocation().pathname);
  const id = route?.params.id;
  const { enabled, items } = useSurfaces();
  if (!enabled) return null;
  const current = items?.find(entry => entry.id === id)?.versions[0];
  return <nav className="flex-1 overflow-auto p-3" aria-label="Sidebar pages">
    <Link className={item} to="/" title="Back to Surface"><ArrowLeft size={16}/>{!collapsed && 'Surface'}</Link>
    {!collapsed && <div className="break-words px-2 pb-2 pt-5 text-sm font-semibold">{current?.name ?? 'New sidebar'}</div>}
    {current?.pages.map(page => <NavLink className={item} key={page.id} title={page.title} to={`/surface/${id}/${page.id}`}>
      <FileText className="size-4 shrink-0"/>{!collapsed && <span className="truncate">{page.title}</span>}
    </NavLink>)}
  </nav>;
}

function Workspace() {
  const { id, page } = useParams();
  const { pathname } = useLocation();
  const { items, save, key, enabled } = useSurfaces();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const versions = items?.find(entry => entry.id === id)?.versions;
  const current = versions?.[0] ?? starter;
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
  if (!items || (id && !versions)) return <div className="p-6">Sidebar unavailable in this browser. <Link className="underline" to="/">Return home</Link></div>;
  if (id && !selected) return <Navigate replace to={`/surface/${id}/${current.pages[0].id}`} />;
  return <div className="page scroll">
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">My sidebars / This browser</span>
        <div className="flex items-center gap-2">
          {!editing && versions?.[1] && <button className={item} onClick={() => {
            try { apply(versions[1]); } catch { setError('Could not restore. Reload and try again.'); }
          }}>Restore previous</button>}
          {editing ? <Link className={item} to={id ? `/surface/${id}/${page}` : '/'}>Cancel</Link>
            : <Link className={item} to={pathname + '/edit'}><Pencil size={14}/> Edit sidebar</Link>}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {editing ? <>
        <h1 className="text-2xl font-semibold">{id ? 'Edit sidebar' : 'New sidebar'}</h1>
        <SurfaceEditor key={JSON.stringify([key, id, current])} value={current} onSave={apply}/>
      </> : selected && <Page page={selected}/>}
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
