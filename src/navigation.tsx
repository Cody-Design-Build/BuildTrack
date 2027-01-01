// Navigation helpers: real URLs for jobs, in-app navigation trail for contextual "← Back",
// and canonical clickable breadcrumbs above record titles.
import { useEffect, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useLookups } from './lookups';
import { useStore } from './store';
import { jobHref, normalizeJobTab, projectHref } from './urls';
import { projectRefs } from './plugins/registry';
import { cn } from '@/lib/utils';

export { jobHref, normalizeJobTab, projectHref };

// ── In-app navigation trail ────────────────────────────────────────────────────────────────

interface TrailEntry {
  key: string;
  pathname: string;
  search: string;
}

let trail: TrailEntry[] = [];
let cursor = -1;
const trailListeners = new Set<() => void>();
const notifyTrail = () => trailListeners.forEach((l) => l());

function subscribeTrail(listener: () => void) {
  trailListeners.add(listener);
  return () => { trailListeners.delete(listener); };
}

function getTrailSnapshot() {
  return cursor;
}

function recordNavigation(entry: TrailEntry, navType: 'POP' | 'PUSH' | 'REPLACE') {
  if (cursor < 0) {
    trail = [entry];
    cursor = 0;
    notifyTrail();
    return;
  }
  const cur = trail[cursor];
  if (cur && cur.key === entry.key && cur.pathname === entry.pathname && cur.search === entry.search) return;
  if (navType === 'PUSH') {
    trail = [...trail.slice(0, cursor + 1), entry];
    cursor = trail.length - 1;
  } else if (navType === 'REPLACE') {
    trail = [...trail.slice(0, cursor), entry, ...trail.slice(cursor + 1)];
  } else {
    const idx = trail.findIndex((t) => t.key === entry.key);
    if (idx >= 0) {
      cursor = idx;
      trail[idx] = entry;
    } else {
      trail = [...trail.slice(0, cursor + 1), entry];
      cursor = trail.length - 1;
    }
  }
  // Cap trail length to avoid unbounded growth in long sessions
  if (trail.length > 100) {
    const drop = trail.length - 100;
    trail = trail.slice(drop);
    cursor = Math.max(0, cursor - drop);
  }
  notifyTrail();
}

/** Mounted once inside BrowserRouter (main.tsx) to keep track of where the user navigated from. */
export function NavigationTracker() {
  const loc = useLocation();
  const navType = useNavigationType();
  useEffect(() => {
    recordNavigation({ key: loc.key, pathname: loc.pathname, search: loc.search }, navType);
  }, [loc.key, loc.pathname, loc.search, navType]);
  return null;
}

const MONEY_TAB_LABELS: Record<string, string> = {
  overview: 'Financials',
  transactions: 'Financials · Transactions',
  proposals: 'Financials · Proposals & COs',
  invoices: 'Financials · Invoices',
  payments: 'Financials · Payments',
  packages: 'Financials · Packets',
  bids: 'Financials · Bid packages',
  bills: 'Financials · Bills',
};

const JOB_TAB_LABELS: Record<string, string> = {
  overview: 'Overview',
  log: 'Log',
  billing: 'Financials',
  financials: 'Financials',
  estimating: 'Proposals',
  'change-orders': 'Change orders',
  expenses: 'Expenses',
  invoices: 'Invoices',
  'completed-tasks': 'Completed tasks',
  procurement: 'Procurement',
  packets: 'Packets',
  attached: 'Signed & attached',
  crew: 'Crew',
  costs: 'Job costing',
  bids: 'Bids',
  bills: 'Bills',
  schedule: 'Schedule',
  tasks: 'Tasks',
  documents: 'Documents',
};

function labelForLocation(
  entry: TrailEntry,
  lookup: {
    jobName: (id: string) => string | undefined;
    partyName: (id: string) => string | undefined;
    projectName: (id: string) => string | undefined;
    budgetName: (id: string) => string | undefined;
    invoiceName: (id: string) => string | undefined;
    billName: (id: string) => string | undefined;
  },
): string {
  const p = entry.pathname.replace(/\/+$/, '') || '/';
  const sp = new URLSearchParams(entry.search);
  if (p === '/') return 'Home';
  if (p === '/jobs') return sp.get('q') ? 'Jobs search' : 'Jobs';
  const jobMatch = p.match(/^\/jobs\/([^/]+)(?:\/([^/]+))?$/);
  if (jobMatch) {
    const name = lookup.jobName(decodeURIComponent(jobMatch[1])) ?? 'Job';
    const tab = jobMatch[2] ? decodeURIComponent(jobMatch[2]) : '';
    const tabLabel = tab && JOB_TAB_LABELS[tab] ? JOB_TAB_LABELS[tab] : tab ? tab[0].toUpperCase() + tab.slice(1) : '';
    return tabLabel ? `${name} · ${tabLabel}` : name;
  }
  if (p === '/money') {
    const tab = sp.get('tab') ?? 'overview';
    return MONEY_TAB_LABELS[tab] ?? 'Financials';
  }
  if (p === '/contacts') {
    const tab = sp.get('tab');
    return tab === 'companies' ? 'Contacts · Companies' : tab === 'people' ? 'Contacts · People' : 'Contacts';
  }
  const personMatch = p.match(/^\/contacts\/people\/([^/]+)$/);
  if (personMatch) return lookup.partyName(decodeURIComponent(personMatch[1])) ?? 'Person';
  const companyMatch = p.match(/^\/contacts\/companies\/([^/]+)$/);
  if (companyMatch) return lookup.partyName(decodeURIComponent(companyMatch[1])) ?? 'Company';
  if (p === '/proposals' || p === '/budgets') return 'Proposals';
  if (p.startsWith('/budgets/')) return lookup.budgetName(decodeURIComponent(p.slice('/budgets/'.length))) ?? 'Budget';
  if (p === '/invoices') return 'Invoices';
  if (p.startsWith('/invoices/')) return lookup.invoiceName(decodeURIComponent(p.slice('/invoices/'.length))) ?? 'Invoice';
  if (p === '/bills') return 'Bills';
  if (p.startsWith('/bills/')) return lookup.billName(decodeURIComponent(p.slice('/bills/'.length))) ?? 'Bill';
  if (p === '/banking') return 'Banking';
  if (p === '/expenses') return 'Expenses';
  if (p === '/bids') return 'Bids';
  if (p.startsWith('/bids/')) return 'Bid package';
  if (p.startsWith('/packages/')) return 'Packet';
  if (p === '/files') return 'Files';
  if (p === '/documents') {
    const view = sp.get('view');
    return view === 'packets' || view === 'packages' ? 'Documents · Packets' : view === 'attached' ? 'Documents · Signed & Attached' : 'Documents';
  }
  if (p === '/tasks' || p === '/to-dos') return sp.get('tab') === 'projects' ? 'Tasks · Projects' : 'Tasks';
  if (p === '/projects') return 'Projects';
  const projectMatch = p.match(/^\/projects\/([^/]+)$/);
  if (projectMatch) return lookup.projectName(decodeURIComponent(projectMatch[1])) ?? 'Project';
  if (p === '/schedule') return 'Schedule';
  if (p === '/reports') return 'Reports';
  if (p === '/changes') return 'Changes';
  if (p === '/settings') return 'Settings';
  return 'Back';
}

/**
 * Resolves the contextual "← Back" destination: returns to where the user came from in the app
 * (preserving list filters, job tab, Home, search), or falls back when opened directly via link.
 */
export function useBack(fallback: { to: string; label: string }) {
  useSyncExternalStore(subscribeTrail, getTrailSnapshot);
  const loc = useLocation();
  const nav = useNavigate();
  const L = useLookups();
  const { db } = useStore();

  let prevIdx = -1;
  for (let i = cursor - 1; i >= 0; i--) {
    if (trail[i].pathname !== loc.pathname) {
      prevIdx = i;
      break;
    }
  }

  if (prevIdx >= 0) {
    const prev = trail[prevIdx];
    const delta = prevIdx - cursor;
    const to = `${prev.pathname}${prev.search}`;
    const label = labelForLocation(prev, {
      jobName: (id) => L.job.get(id)?.name,
      partyName: (id) => L.party.get(id)?.name,
      projectName: (id) => projectRefs(db).find((x) => x.id === id)?.name,
      budgetName: (id) => {
        const b = db.budgets.find((x) => x.id === id);
        return b ? `${b.kind} ${b.number}` : undefined;
      },
      invoiceName: (id) => {
        const x = db.invoices.find((i) => i.id === id);
        return x ? `Invoice ${x.number}` : undefined;
      },
      billName: (id) => {
        const x = db.bills.find((b) => b.id === id);
        return x ? `Bill ${x.number}` : undefined;
      },
    });
    return {
      to,
      label,
      isHistory: true,
      go: () => nav(delta),
    };
  }

  return {
    to: fallback.to,
    label: fallback.label,
    isHistory: false,
    go: () => nav(fallback.to),
  };
}

/** Contextual back link: left-click navigates back through history; middle-click/copy uses href. */
export function SmartBack({ fallback, className }: { fallback: { to: string; label: string }; className?: string }) {
  const back = useBack(fallback);
  return <BackLink back={back} className={className} />;
}

/** Keep the record's parent available even when history points to another workspace. */
export function RecordReturn({ parent }: { parent: { to: string; label: string } }) {
  const back = useBack(parent);
  const samePage = back.to === parent.to || back.to.split('?')[0] === parent.to;
  return (
    <nav aria-label="Record navigation" className="flex flex-wrap items-center gap-3">
      <BackLink
        back={samePage ? { ...back, label: parent.label } : parent}
        className="rounded-md border bg-background px-3 py-2 text-foreground hover:bg-muted"
      />
      {!samePage && <BackLink back={back} />}
    </nav>
  );
}

function BackLink({ back, className }: { back: ReturnType<typeof useBack> | { to: string; label: string }; className?: string }) {
  return (
    <Link
      to={back.to}
      className={cn('back-link', className)}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if ('isHistory' in back && back.isHistory) {
          e.preventDefault();
          back.go();
        }
      }}
    >
      <ArrowLeft size={14} /> {back.label}
    </Link>
  );
}

// ── Canonical clickable breadcrumbs ────────────────────────────────────────────────────────

export interface CrumbItem {
  label: string;
  to?: string;
}

/** Clickable path rendered in a page's crumb slot, e.g. Harper Household › 2243 Lincoln › Invoice 214-3. */
export function Breadcrumb({ items }: { items: CrumbItem[] }) {
  const visible = items.filter((i) => i.label);
  return (
    <nav aria-label="Breadcrumb" className="inline-flex flex-wrap items-center gap-1">
      {visible.map((item, i) => {
        const last = i === visible.length - 1;
        return (
          <span key={`${item.label}-${i}`} className="inline-flex items-center gap-1">
            {i > 0 && <span aria-hidden="true" className="text-muted-foreground/60">›</span>}
            {item.to ? (
              <Link to={item.to} className="hover:text-foreground hover:underline hover:underline-offset-2">
                {item.label}
              </Link>
            ) : (
              <span aria-current={last ? 'page' : undefined}>{item.label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}

/** Canonical breadcrumb for any job-scoped record: Customer › Job › Record. */
export function useJobRecordCrumb(jobId: string, recordLabel: string): CrumbItem[] {
  const L = useLookups();
  const job = L.job.get(jobId);
  const customer = job ? L.customers(job.id)[0] : undefined;
  const items: CrumbItem[] = [];
  if (customer) {
    items.push({ label: customer.name, to: customer.href });
  } else {
    items.push({ label: 'Jobs', to: '/jobs' });
  }
  if (job) {
    items.push({ label: job.name, to: jobHref(job.id) });
  }
  items.push({ label: recordLabel });
  return items;
}
