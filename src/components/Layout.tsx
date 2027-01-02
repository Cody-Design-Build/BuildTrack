import { useSurfaceDestinations } from './SurfaceDestinations';
import { BuiltInViewActions } from './ViewActions';
import { PublicationDialog } from './PublicationDialog';
import { usePublications, type Publication } from '../PublishedSurfaces';
import { useActiveView } from '../useActiveView';
import { SurfaceActions } from './SurfaceActions';
import { viewLinks } from '../surface';
import { useSurfaces } from '../useSurfaces';
import { PageChat } from './PageEvidence';
import { useSidebarWidth } from './SidebarResize';
import { useNewViewDraft, nativeAgent, offlineAgent, Sessions, PageAssistant, AgentToolbar, AgentTitle, AgentHeader } from './NativeAgent';
import { useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { StatusCorner, UpdateButton, UpdateProvider } from './StatusCorner';
import { DemoNotice, DemoLinks } from './DemoNotice';
import { UndoToast } from './UndoToast';
import { Link, matchPath, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Bot, Check, Database, Building2, Settings, LogOut, PanelLeft, PanelRight, Ellipsis, Menu, ChevronsUpDown, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../store';
import { meOf } from '../model';
import { tone } from '../colors';
import { usePlugins, useSlot } from '../plugins/registry';
import { useRenderedSidebar, useVisibleSidebarItems } from './useSidebarNav';
import { cloud, currentCompany, myCompanies, switchCompany } from '../cloud';
import { BasePilot } from './BasePilot';
import { useWorkspaceAccess } from './WorkspaceLaunch';
import { signOut } from './CloudGate';
import { FileText, Layers, Star, Plus } from 'lucide-react';
import { WorkspaceBrand } from './WorkspaceBrand';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Modal, PageHeaderView, PageView } from './Page';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

function AppSwitcher({ collapsed, available }: { collapsed: boolean; available: boolean }) {
  const pilot = useContext(BasePilot);
  const { entry, page, app } = useActiveView();
  const inAgent = app === 'agent' && nativeAgent;
  const inBase = app === 'base' && pilot;
  const { db } = useStore();
  const { items, enabled } = useSurfaces();
  const availableItems = useSurfaceDestinations();
  const draftView = useNewViewDraft();
  const conversation = inAgent && entry?.versions[0].layout === 'conversation';
  const personal = (!inAgent || conversation) && !inBase ? entry : undefined;
  const publications = usePublications();
  const [shared, setShared] = useState<Publication>();
  const [managing, setManaging] = useState<string>();
  const target = items?.find(item => item.id === managing);
  const creating = useLocation().pathname === '/surface/new';
  const view = personal?.versions[0].name ?? (inAgent ? 'Agent' : inBase ? 'Base' : creating ? 'New surface' : 'BuildTrack');
  const brand = <WorkspaceBrand brand={db.workspaceBrand} compact={collapsed} view={view} />;
  const style = 'flex min-w-0 items-center gap-2 rounded-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Switch apps" title={view} className={cn(style, 'h-11 hover:bg-muted data-[state=open]:bg-muted', collapsed ? 'px-2' : '-mx-2 flex-1 px-2')}>
        {brand}
        {!collapsed && <ChevronsUpDown className="ml-auto size-4 shrink-0 text-muted-foreground" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[75vh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto">
        <DropdownMenuItem asChild>
          <Link to="/" state={{ surfaceId: null }} aria-current={!entry && !creating && !inBase && !inAgent}><Layers /> BuildTrack {!entry && !creating && !inBase && !inAgent && <Check className="ml-auto" />}</Link>
        </DropdownMenuItem>
        {available && <DropdownMenuItem asChild>
          {nativeAgent ? <Link to="/agent" state={{ surfaceId: null }} aria-current={inAgent && !conversation}><Bot /> Agent {inAgent && !conversation && <Check className="ml-auto" />}</Link> : <a href="/?workspace=1"><Bot /> Agent</a>}
        </DropdownMenuItem>}
        {pilot ? (
          <DropdownMenuItem asChild>
            <Link to="/base/jobs" aria-current={inBase}><Database /> Base {inBase && <Check className="ml-auto" />}</Link>
          </DropdownMenuItem>
        ) : <DropdownMenuItem disabled className="text-muted-foreground data-[disabled]:opacity-100">
          <Database /> Base <span className="ml-auto text-xs">Coming soon</span>
        </DropdownMenuItem>}
        {enabled && <>
          {(['company','team'] as const).map(scope => {
            const group = publications.items.filter(p => p.scope === scope);
            return group.length > 0 && <div key={scope}>
              <DropdownMenuLabel>{scope === 'company' ? 'Official company' : 'Team'}</DropdownMenuLabel>
              {group.map(pub => {
                const first = viewLinks(pub.definition,availableItems)[0]?.page ?? pub.definition.pages[0];
                return <div className="flex items-center gap-1" key={pub.id}>
                  <DropdownMenuItem asChild className="min-w-0 flex-1">
                    <Link to={`/surface/${pub.id}/${first.id}`}>
                      <Layers/><span className="truncate">{pub.definition.name}</span>
                      {pub.requests.length>0&&<span className="text-xs" title="Change requests">{pub.requests.length}</span>}
                      {pub.id === entry?.id && <Check className="ml-auto"/>}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem aria-label={'Manage publication '+pub.definition.name} onSelect={()=>setShared(pub)}><Ellipsis/></DropdownMenuItem>
                </div>
              })}
            </div>
          })}
          {!!items?.length && <DropdownMenuLabel>Personal</DropdownMenuLabel>}
          {items?.map(({ id, versions: [current], isDefault }) => (
            <div key={id} className="flex items-center gap-1">
              <DropdownMenuItem asChild className="min-w-0 flex-1">
                <Link to={current.layout === 'conversation' && nativeAgent && available
                  ? '/agent?surface=' + id
                  : `/surface/${id}/${(viewLinks(current, availableItems)[0]?.page ?? current.pages[0]).id}`}>
                  {current.layout === 'conversation' ? <Bot /> : <Layers />}<span className="truncate">{current.name}</span>
                  {isDefault && <Star aria-hidden className="fill-current" />}
                  {personal && personal.id === id && <Check className="ml-auto" />}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem aria-label={'Manage ' + current.name} title={'Manage ' + current.name}
                className="shrink-0" onSelect={() => setManaging(id)}><Ellipsis /></DropdownMenuItem>
            </div>
          ))}
          <DropdownMenuSeparator />
          {available && draftView && <DropdownMenuItem onSelect={() => draftView()}><Bot /> Create with Agent</DropdownMenuItem>}
          <DropdownMenuItem asChild><Link to="/surface/new"><Plus /> New surface</Link></DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    {shared && publications.items.some(p=>p.id===shared.id && p.revision===shared.revision && p.editable===shared.editable && p.manager===shared.manager) && <PublicationDialog publication={shared} close={()=>setShared(undefined)}/>}
    {target && <SurfaceActions key={target.id} entry={target} active={personal?.id === target.id}
      page={personal?.id === target.id ? page : undefined} draft={available ? draftView : undefined}
      close={() => setManaging(undefined)} />}
    </>
  );
}

function SideLink({ item, collapsed, end }: { item: NavItem; collapsed: boolean; end?: boolean }) {
  const { to, label, icon: Icon } = item;
  const link = (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          'group relative flex h-9 items-center gap-3 rounded-md px-2.5 text-sm font-medium text-sidebar-foreground outline-none transition-colors',
          'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
          isActive && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
          collapsed && 'justify-center px-0',
        )
      }
    >
      <Icon className="size-[18px] shrink-0" strokeWidth={1.9} />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function UserMenu({ collapsed }: { collapsed: boolean }) {
  const { db } = useStore();
  const me = meOf(db);
  const nav = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Profile for ${me?.name ?? 'You'}, ${db.companyName}`}
          title={`${me?.name ?? 'You'} · ${db.companyName}`}
          className="shrink-0 rounded-lg p-1 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Avatar text={me?.initials ?? '?'} color={me?.color ?? '#71717a'} size={28} square />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={collapsed ? 'right' : 'top'} align="start" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <div className="text-sm font-semibold">{me?.name}</div>
          <div className="text-xs text-muted-foreground">{db.companyName}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {myCompanies().length > 1 && (
          <>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Switch company</DropdownMenuLabel>
            {myCompanies().map((c) => (
              <DropdownMenuItem key={c.id} disabled={c.id === currentCompany()} onSelect={() => switchCompany(c.id)}>
                <Building2 /> {c.name || 'Unnamed company'}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => nav('/settings')}>
          <Settings /> Settings
        </DropdownMenuItem>
        {cloud && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void signOut()}>
              <LogOut /> Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarToggle({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  return (
      <button type="button" className="hidden size-9 shrink-0 items-center justify-center rounded-md hover:bg-muted aria-expanded:bg-muted aria-expanded:text-primary lg:inline-flex"
        aria-controls="main-sidebar" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={onClick}>
        <PanelLeft className="size-[18px]" />
      </button>
  );
}

function SidebarBody({ available, collapsed, onCollapse }: { available: boolean; collapsed: boolean; onCollapse?: () => void }) {
  const { pathname } = useLocation();
  const { entry, app } = useActiveView();
  const inAgent = app === 'agent' && nativeAgent;
  const baseEnabled = useContext(BasePilot);
  const sidebarPath = app === 'base' && baseEnabled ? '/base' : pathname;
  const routes = usePlugins().flatMap(p => p.routes ?? []);
  const Sidebar = entry && !inAgent
    ? routes.find(r => r.path === '/surface/:id/:page')?.sidebar
    : routes.find(r => r.sidebar && matchPath(r.path, sidebarPath))?.sidebar;
  const entries = useRenderedSidebar();
  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex h-14 shrink-0 items-center border-b border-sidebar-border gap-3 pl-4 pr-2', collapsed && 'justify-center px-0')}>
        {onCollapse && <SidebarToggle collapsed={false} onClick={onCollapse} />}
        <AppSwitcher available={available} collapsed={collapsed} />
      </div>
      {Sidebar ? <Sidebar collapsed={collapsed} /> : <nav aria-label="Main" className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3">
        <div className={inAgent ? "flex h-full flex-col" : "flex flex-col gap-0.5"}>
          {inAgent ? <Sessions collapsed={collapsed} /> : entries.map((entry) =>
            entry.kind === 'divider' ? (
              <div
                key={entry.id}
                role="separator"
                className={cn('h-px bg-sidebar-border', collapsed ? 'mx-auto my-2.5 w-6' : 'mx-2.5 my-2.5')}
              />
            ) : (
              <SideLink key={entry.item.to} item={entry.item} collapsed={collapsed} end={entry.item.to === '/'} />
            ),
          )}
        </div>
      </nav>}
      <div className={cn('flex shrink-0 items-center gap-1 border-t border-sidebar-border px-2 py-1', collapsed && 'flex-col')}>
        <UserMenu collapsed={collapsed} />
        <StatusCorner collapsed={collapsed} />
      </div>
    </div>
  );
}

function TopBar({ available, onMenu, collapsed, onCollapse }: { available: boolean; onMenu: () => void; collapsed: boolean; onCollapse: () => void }) {
  const pilot = useContext(BasePilot);
  const inAgent = useLocation().pathname === '/agent' && nativeAgent;
  const chat=useContext(PageChat);
  useEffect(() => {
    if (!inAgent) return;
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const search = document.querySelector<HTMLInputElement>('#main-sidebar input[type=search]');
        if (search?.offsetWidth) search.focus();
        else if (window.matchMedia('(min-width: 1024px)').matches) onCollapse();
        else onMenu();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [inAgent, onCollapse, onMenu]);

  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/70 sm:px-4">
      {(available || pilot) && <div className="sm:hidden"><AppSwitcher collapsed available={available} /></div>}
      {collapsed && <SidebarToggle collapsed onClick={onCollapse} />}
      <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu" onClick={onMenu}>
        <Menu />
      </Button>
      {inAgent && <AgentTitle collapsed={collapsed}/> }
      <div className="ml-auto flex items-center gap-2">
        <UpdateButton className={cn('hidden sm:inline-flex', !collapsed && 'lg:hidden')} />
        <DemoLinks />
        <BuiltInViewActions />
        {inAgent ? <AgentToolbar /> : available && chat && <button className="inline-flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-muted aria-expanded:bg-muted aria-expanded:text-primary"
          aria-label={chat.open ? 'Close Agent' : 'Open Agent'} title={chat.open ? 'Close Agent' : 'Open Agent'} aria-expanded={chat.open} aria-controls="page-agent" onClick={chat.toggle}>
          <PanelRight className="size-[18px]"/>
        </button>}
      </div>
    </header>
  );
}

function BottomTabs() {
  const [more, setMore] = useState(false);
  const loc = useLocation();
  useEffect(() => setMore(false), [loc.pathname]);
  const defaults = useVisibleSidebarItems();
  const available = useSurfaceDestinations();
  const { entry, app } = useActiveView();
  const nav: NavItem[] = entry && app !== 'agent' ? viewLinks(entry.versions[0], available).map(({ page, item }) => ({
    to: page.to ?? `/surface/${entry.id}/${page.id}`, label: page.title, icon: item?.icon ?? FileText,
  })) : defaults;
  const primary = nav.slice(0, 4);
  const rest = nav.slice(4).concat([{ to: '/settings', label: 'Settings', icon: Settings }]);
  const tab = 'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors';
  return (
    <>
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-[calc(var(--tabs-h)+12px)]">
          <SheetTitle className="px-5 pt-5 text-base">More</SheetTitle>
          <div className="grid grid-cols-2 gap-1 px-3 pb-2">
            {rest.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                onClick={() => setMore(false)}
                to={to}
                className={({ isActive }) =>
                  cn('flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium', isActive ? 'bg-primary/10 text-primary' : 'hover:bg-muted')
                }
              >
                <Icon className="size-[18px]" /> {label}
              </NavLink>
            ))}
          </div>
        </SheetContent>
      </Sheet>
      <nav
        className="fixed inset-x-0 bottom-0 z-[60] flex h-[var(--tabs-h)] border-t bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden"
        aria-label="Main (phone)"
      >
        <UpdateButton className="h-auto min-w-0 flex-1 flex-col gap-1 rounded-none px-0 text-[11px]" />
        {primary.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn(tab, isActive && !more && 'text-primary')}>
            <Icon className="size-5" strokeWidth={1.8} />
            <span className="max-w-full truncate">{label}</span>
          </NavLink>
        ))}
        <button type="button" className={cn(tab, more && 'text-primary')} onClick={() => setMore((m) => !m)}>
          <Ellipsis className="size-5" strokeWidth={1.8} />
          <span>More</span>
        </button>
      </nav>
    </>
  );
}

function readCollapsed() {
  try {
    return localStorage.getItem('bt-sidebar-collapsed') === '1';
  } catch {
    return false;
  }
}

export function Shell({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const available = useWorkspaceAccess() || offlineAgent;
  const chat = useContext(PageChat);
  const left = useSidebarWidth('left');
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);
  const agentPage = nativeAgent && loc.pathname === '/agent';
  const topBar = <TopBar available={available} onMenu={() => setDrawer(true)} collapsed={collapsed} onCollapse={() => setCollapsed(false)} />;
  useEffect(() => setDrawer(false), [loc.key, chat?.open]);
  useEffect(() => {
    try {
      localStorage.setItem('bt-sidebar-collapsed', collapsed ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [collapsed]);

  return (
    <UpdateProvider>
    <div style={left.style} className="min-h-svh bg-background">
      <aside id="main-sidebar"
        className={cn(
          'fixed inset-y-0 left-0 z-50 hidden border-r border-sidebar-border bg-sidebar w-[var(--left-width)]',
          !collapsed && 'lg:block',
        )}
      >
        {left.handle}
        <SidebarBody available={available} collapsed={false} onCollapse={() => setCollapsed(true)} />
      </aside>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="w-64 bg-sidebar p-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarBody available={available} collapsed={false} />
        </SheetContent>
      </Sheet>
      <div className={cn('flex min-h-svh flex-col', !collapsed && 'lg:pl-[var(--left-width)]')}>
        {!agentPage && topBar}
        <div className="flex min-w-0 flex-1">
          <main className="main min-w-0 flex-1 pb-[var(--tabs-h)] sm:pb-0">
            <PageChat.Provider value={available ? chat : null}><AgentHeader.Provider value={agentPage ? topBar : null}>{children}</AgentHeader.Provider></PageChat.Provider>
          </main>
          {available && nativeAgent && <PageAssistant/>}
        </div>
      </div>
      <BottomTabs />
      <UndoToast />
      <DemoNotice />
    </div>
    </UpdateProvider>
  );
}

/** The record a page shows, so plugins can add their buttons to it (`recordActions`, e.g. History). */
export type PageRecord = { collection: string; id: string };

/**
 * Page title block with breadcrumb (the company's name unless given) and action buttons (which
 * fold into a menu on phones). A record's page passes `record`, and gets the plugins' buttons for it first.
 */
export function PageHeader({ crumb, record, actions, ...rest }: { crumb?: ReactNode; title: string; actions?: ReactNode; home?: boolean; record?: PageRecord }) {
  const { db } = useStore();
  const extra = useSlot('recordActions');
  const all = record && extra.length ? <>{extra.map(({ id, component: C }) => <C key={id} {...record} />)}{actions}</> : actions;
  return <PageHeaderView crumb={crumb ?? db.companyName} actions={all} {...rest} />;
}

/** A whole page laid out the usual way: the title block, then the content with the usual spacing. */
export function Page({ title, crumb, actions, record, children, ...view }: { title: string; crumb?: ReactNode; actions?: ReactNode; record?: PageRecord; children: ReactNode } & Omit<ComponentProps<typeof PageView>, 'header' | 'children'>) {
  return (
    <PageView header={<PageHeader title={title} crumb={crumb} actions={actions} record={record} />} {...view}>
      {children}
    </PageView>
  );
}

export { Modal };

/** Initials on a round (or, for accounts, square) badge in the theme's version of `color`. */
export function Avatar({ text, color, size = 24, square, title }: { text: string; color: string; size?: number; square?: boolean; title?: string }) {
  // initials stay legible on small badges: never below 10px
  const fontSize = Math.max(10, Math.round(size * (text.length > 2 ? 0.34 : 0.42)));
  return (
    <span
      className={cn('avatar', square && '!rounded-md')}
      title={title}
      aria-label={title}
      style={{ background: tone(color), color: 'var(--avatar-fg)', width: size, height: size, fontSize }}
    >
      {text}
    </span>
  );
}
