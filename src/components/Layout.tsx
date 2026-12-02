import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { StatusCorner } from './StatusCorner';
import { DemoNotice } from './DemoNotice';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Building2, Download, ExternalLink, HardDrive, Settings, LogOut, PanelLeftClose, PanelLeftOpen, Search, Ellipsis, Menu, ChevronsUpDown, User, Mail, Laptop, Loader2, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../store';
import { meOf } from '../model';
import { tone } from '../colors';
import { desktop, hasElectronPreloadBridge, isCompanionMode } from '../desktop';
import { openOrDownloadDesktop } from '../companion';
import { useDesktopBridge, useIsDesktop } from '../useDesktop';
import { useMailSyncProgress } from './MailSyncStatus';
import { usePlugins, useSlot } from '../plugins/registry';
import { cloud, currentCompany, myCompanies, switchCompany } from '../cloud';
import { signOut } from './CloudGate';
import { LogoMark } from './LogoMark';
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

const GROUP_LABELS = { work: 'Work', records: 'Records', insights: 'Insights' } as const;

/** The menu: each plugin that's on adds its own entries. */
function useNavGroups() {
  const plugins = usePlugins();
  const items = plugins.flatMap((p) => p.nav ?? []).sort((a, b) => a.order - b.order);
  return (Object.keys(GROUP_LABELS) as (keyof typeof GROUP_LABELS)[])
    .map((g) => ({ label: GROUP_LABELS[g], items: items.filter((i) => i.group === g) }))
    .filter((g) => g.items.length > 0);
}

const LOWER: NavItem[] = [{ to: '/settings', label: 'Settings', icon: Settings }];

function useNav(): NavItem[] {
  return [...useNavGroups().flatMap((g) => g.items), ...LOWER];
}

export function Logo({ markOnly }: { markOnly?: boolean }) {
  return (
    <Link
      to="/"
      className="flex items-center gap-2 rounded-md text-lg font-semibold leading-none tracking-[-0.02em] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label="BuildTrack home"
    >
      <LogoMark />
      {!markOnly && 'BuildTrack'}
    </Link>
  );
}

const TRIAGE_CHANGED_EVENT = 'buildtrack:triage-changed';

function useDesktopPendingTriage(enabled: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refresh = () => {
      desktop()
        ?.getStatus()
        .then((s) => {
          if (active) setCount(s.pendingTriageCount);
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(TRIAGE_CHANGED_EVENT, refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener(TRIAGE_CHANGED_EVENT, refresh);
    };
  }, [enabled]);
  return enabled ? count : 0;
}

function SideLink({
  item,
  collapsed,
  end,
  badge,
  syncLabel,
}: {
  item: NavItem;
  collapsed: boolean;
  end?: boolean;
  badge?: number;
  syncLabel?: string | null;
}) {
  const { to, label, icon: Icon } = item;
  const hasBadge = typeof badge === 'number' && badge > 0;
  const isSyncing = Boolean(syncLabel);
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
      {!collapsed && isSyncing ? (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[var(--primary)]">
          <Loader2 className="size-3.5 animate-spin text-[var(--primary)]" />
          <span>{syncLabel}</span>
        </span>
      ) : (
        !collapsed &&
        hasBadge && (
          <span className="ml-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
            {badge}
          </span>
        )
      )}
      {collapsed && isSyncing ? (
        <Loader2
          className="absolute right-1.5 top-1.5 size-3 animate-spin text-[var(--primary)]"
          aria-hidden="true"
        />
      ) : (
        collapsed &&
        hasBadge && (
          <span className="absolute right-2 top-2 size-2 rounded-full bg-primary" aria-hidden="true" />
        )
      )}
    </NavLink>
  );
  if (!collapsed) return link;
  const tooltipText = isSyncing
    ? `${label} · ${syncLabel}`
    : hasBadge
      ? `${label} (${badge})`
      : label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{tooltipText}</TooltipContent>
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
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring',
            collapsed && 'justify-center',
          )}
        >
          <Avatar text={me?.initials ?? '?'} color={me?.color ?? '#71717a'} size={32} square />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-foreground">{me?.name ?? 'You'}</span>
                <span className="block truncate text-xs text-muted-foreground">{db.companyName}</span>
              </span>
              <ChevronsUpDown className="size-4 text-muted-foreground" />
            </>
          )}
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
        <DropdownMenuItem onSelect={() => nav('/profile')}>
          <User /> Profile
        </DropdownMenuItem>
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

function SidebarBody({ collapsed, onCollapse }: { collapsed: boolean; onCollapse?: () => void }) {
  const groups = useNavGroups();
  const plugins = usePlugins();
  const desktopConnected = useIsDesktop();
  const hasLocalEmail = desktopConnected && plugins.some((p) => p.id === 'buildtrack.tasks');
  const hasLocalFiles = desktopConnected && plugins.some((p) => p.id === 'buildtrack.files');
  const showLocalSection = hasLocalEmail || hasLocalFiles;
  const pendingTriageCount = useDesktopPendingTriage(hasLocalEmail);
  const mailProgress = useMailSyncProgress();
  const mailSyncLabel = mailProgress.active
    ? mailProgress.total > 0
      ? `${mailProgress.processed}/${mailProgress.total}`
      : 'Syncing'
    : null;
  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex h-14 shrink-0 items-center border-b border-sidebar-border px-4', collapsed && 'justify-center px-0')}>
        <Logo markOnly={collapsed} />
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3">
        {groups.map((g) => (
          <div key={g.label} className="mb-4">
            {collapsed ? (
              <div className="mx-auto mb-2 h-px w-6 bg-sidebar-border first:hidden" />
            ) : (
              <div className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">{g.label}</div>
            )}
            <div className="flex flex-col gap-0.5">
              {g.items.map((item) => (
                <SideLink key={item.to} item={item} collapsed={collapsed} end={item.to === '/'} />
              ))}
            </div>
          </div>
        ))}
        {showLocalSection && (
          <div className="mb-4 border-t border-sidebar-border pt-3">
            {!collapsed && (
              <div className="mb-1 flex items-center gap-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                <Laptop className="size-3 shrink-0" />
                <span>On this computer</span>
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              {hasLocalEmail && (
                <SideLink
                  item={{ to: '/email', label: 'Email', icon: Mail }}
                  collapsed={collapsed}
                  badge={pendingTriageCount}
                  syncLabel={mailSyncLabel}
                />
              )}
              {hasLocalFiles && (
                <SideLink
                  item={{ to: '/local-files', label: 'Local Files', icon: HardDrive }}
                  collapsed={collapsed}
                />
              )}
            </div>
          </div>
        )}
      </nav>
      <div className="flex shrink-0 flex-col gap-0.5 border-t border-sidebar-border px-3 py-3">
        {LOWER.map((item) => (
          <SideLink key={item.to} item={item} collapsed={collapsed} />
        ))}
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            className={cn(
              'flex h-9 items-center gap-3 rounded-md px-2.5 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
              collapsed && 'justify-center px-0',
            )}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
            {!collapsed && <span>Collapse</span>}
          </button>
        )}
        <div className="mt-2">
          <UserMenu collapsed={collapsed} />
        </div>
      </div>
    </div>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const { db } = useStore();
  const nav = useNavigate();
  const loc = useLocation();
  const bridge = useDesktopBridge();
  const inElectronWindow = hasElectronPreloadBridge();
  const companionMode = isCompanionMode();
  const currentPath = `${loc.pathname}${loc.search}` || '/';
  const [openingDesktop, setOpeningDesktop] = useState(false);
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const handleOpenDesktop = () => {
    if (openingDesktop) return;
    setOpeningDesktop(true);
    void openOrDownloadDesktop(currentPath).finally(() => setOpeningDesktop(false));
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/70 sm:px-4">
      <Button variant="ghost" size="icon" className="hidden sm:inline-flex lg:hidden" aria-label="Open menu" onClick={onMenu}>
        <Menu />
      </Button>
      <form
        className="relative flex-1 max-w-xl"
        onSubmit={(e) => {
          e.preventDefault();
          nav(`/jobs?q=${encodeURIComponent(q)}`);
        }}
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${db.companyName}…`}
          aria-label="Search"
          className="h-9 w-full rounded-lg border border-input bg-card pl-9 pr-14 text-sm shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
        <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 select-none items-center gap-0.5 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground sm:inline-flex">
          ⌘K
        </kbd>
      </form>
      <div className="ml-auto flex items-center gap-2">
        {inElectronWindow && bridge?.openInBrowser ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="hidden h-8 gap-1.5 text-xs sm:inline-flex"
            title="Open this page in your browser with local Email & Files connected"
            onClick={() => void bridge.openInBrowser?.(currentPath).catch(() => {})}
          >
            <ExternalLink className="size-3.5" />
            <span>Open in browser</span>
          </Button>
        ) : companionMode && bridge?.openDesktopWindow ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={openingDesktop}
            className="hidden h-8 gap-1.5 text-xs sm:inline-flex"
            title="Switch to the BuildTrack Desktop window"
            onClick={handleOpenDesktop}
          >
            {openingDesktop ? <Loader2 className="size-3.5 animate-spin" /> : <Laptop className="size-3.5" />}
            <span>{openingDesktop ? 'Opening…' : 'Open Desktop'}</span>
          </Button>
        ) : !bridge ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={openingDesktop}
              className="hidden h-8 gap-1.5 text-xs md:inline-flex"
              title="Open BuildTrack Desktop (downloads automatically if not installed)"
              onClick={handleOpenDesktop}
            >
              {openingDesktop ? <Loader2 className="size-3.5 animate-spin" /> : <Laptop className="size-3.5" />}
              <span>{openingDesktop ? 'Opening Desktop…' : 'Open Desktop'}</span>
            </Button>
            <Button variant="outline" size="sm" asChild className="hidden h-8 gap-1.5 text-xs sm:inline-flex">
              <a href="/desktop">
                <Download className="size-3.5" />
                <span>Download Desktop</span>
              </a>
            </Button>
          </>
        ) : null}
        <StatusCorner />
      </div>
    </header>
  );
}

function BottomTabs() {
  const [more, setMore] = useState(false);
  const loc = useLocation();
  useEffect(() => setMore(false), [loc.pathname]);
  const nav = useNav();
  const primary = nav.slice(0, 4);
  const rest = nav.slice(4).concat([{ to: '/profile', label: 'Profile', icon: User }]);
  const tab = 'flex flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors';
  return (
    <>
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-[calc(var(--tabs-h)+12px)]">
          <SheetTitle className="px-5 pt-5 text-base">More</SheetTitle>
          <div className="grid grid-cols-2 gap-1 px-3 pb-2">
            {rest.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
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
        {primary.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn(tab, isActive && !more && 'text-primary')}>
            <Icon className="size-5" strokeWidth={1.8} />
            <span>{label}</span>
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
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    try {
      localStorage.setItem('bt-sidebar-collapsed', collapsed ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [collapsed]);

  return (
    <div className="min-h-svh bg-background">
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:block',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        <SidebarBody collapsed={collapsed} onCollapse={() => setCollapsed((c) => !c)} />
      </aside>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="w-64 bg-sidebar p-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarBody collapsed={false} />
        </SheetContent>
      </Sheet>
      <div className={cn('flex min-h-svh flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-16' : 'lg:pl-60')}>
        <TopBar onMenu={() => setDrawer(true)} />
        <main className="main flex-1 pb-[var(--tabs-h)] sm:pb-0">{children}</main>
      </div>
      <BottomTabs />
      <DemoNotice />
    </div>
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
