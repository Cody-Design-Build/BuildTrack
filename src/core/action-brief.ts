// Cross-plugin action brief engine: collects prioritized actions, waiting-on-others items,
// and per-job operational summaries from whichever BuildTrack plugins are currently active.
//
// Pure TypeScript: zero React, browser globals, or plugin-folder imports, so both the browser
// app (Home cockpit) and the MCP agent server (`operations_pulse`) run the exact same rules.
import type { Db } from '../data';
import { partyName, todayYmd } from '../model';
import type { PluginBase } from '../plugins/sdk';
import { jobHref, projectHref } from '../urls';
import { budgetLabel, budgetTotals, linesByBudget } from './money-in/budgets';
import { invoiceLabel, invoiceMoney, invoicePayable } from './money-in/invoices';
import { billAmount, billLabel, billMoney, billPayable } from './money-out/bills';

export type ActionSeverity = 'urgent' | 'high' | 'normal';

export type ActionCategory =
  | 'project_blocked'
  | 'project_waiting_us'
  | 'project_stale_wait'
  | 'task_overdue'
  | 'task_due_soon'
  | 'schedule_slipping'
  | 'schedule_upcoming'
  | 'invoice_overdue'
  | 'invoice_due_soon'
  | 'proposal_unsigned'
  | 'bill_draft'
  | 'bill_overdue'
  | 'procurement_risk';

export interface ActionItem {
  id: string;
  severity: ActionSeverity;
  category: ActionCategory;
  title: string;
  subtitle: string;
  jobId?: string;
  jobName?: string;
  partyName?: string;
  dueOrSince?: string;
  daysAge?: number;
  amount?: number;
  assignedToMe: boolean;
  href: string;
}

export interface WaitingOnOtherItem {
  id: string;
  kind: 'project' | 'task' | 'proposal';
  title: string;
  waitingOn: string;
  note?: string;
  jobId?: string;
  jobName?: string;
  since?: string;
  daysWaiting?: number;
  amount?: number;
  assignedToMe: boolean;
  href: string;
}

export interface JobPulseSummary {
  jobId: string;
  jobName: string;
  status: string;
  urgentCount: number;
  actionCount: number;
  waitingCount: number;
  openTasks: number;
  activeProjects: number;
  topItems: string[];
}

export interface OperationsPulse {
  today: string;
  staleDays: number;
  horizonDays: number;
  activePlugins: string[];
  summary: {
    totalActions: number;
    urgent: number;
    high: number;
    normal: number;
    waitingOnOthers: number;
    byCategory: Record<string, number>;
  };
  needsAction: ActionItem[];
  waitingOnOthers: WaitingOnOtherItem[];
  byJob: JobPulseSummary[];
}

export interface OperationsPulseOptions {
  today?: string;
  staleDays?: number;
  horizonDays?: number;
  jobId?: string;
  mineOnly?: boolean;
  actingUserId?: string;
}

// Structural views of plugin-owned collections (kept here so kernel code never imports plugin files).
interface ProjectRecord {
  id: string;
  name: string;
  jobId?: string;
  status: string;
  ownerId?: string;
  waitingOn?: {
    side: 'us' | 'party';
    partyId?: string;
    since?: string;
    note?: string;
  };
  targetDate?: string;
}

interface TaskRecord {
  id: string;
  name: string;
  partyId?: string;
  jobId?: string;
  projectId?: string;
  due?: string;
  type?: string;
  assignees?: string[];
  done?: boolean;
  waitingOnParty?: boolean;
}

interface ScheduleEntryRecord {
  id: string;
  jobId: string;
  name: string;
  start?: string;
  end?: string;
  crewIds?: string[];
  progress?: number;
}

interface SelectionRecord {
  id: string;
  title: string;
  jobId?: string;
  projectId?: string;
  supplierId?: string;
  supplierName?: string;
  orderStatus: string;
  neededOnSite?: string;
  expectedDelivery?: string;
  notes?: string;
}

interface OrderRecord {
  id: string;
  title: string;
  jobId?: string;
  projectId?: string;
  status: string;
  supplierId?: string;
  supplierName?: string;
  expectedDelivery?: string;
  total?: number;
  notes?: string;
}

const YMD_PREFIX = /^\d{4}-\d{2}-\d{2}/;
const CLOSED_PROJECT_STATUSES = new Set(['Done', 'Archived']);
const ORDERED_OR_DONE_SELECTION_STATUSES = new Set(['Ordered', 'Partially received', 'Received', 'Cancelled']);
const SEVERITY_RANK: Record<ActionSeverity, number> = { urgent: 0, high: 1, normal: 2 };

function extractYmd(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const m = YMD_PREFIX.exec(value.trim());
  return m ? m[0] : undefined;
}

/** Whole calendar days from `a` to `b` (positive when `b` is after `a`). Pure UTC math to avoid DST/timezone drift. */
export function daysBetweenYmd(a: string, b: string): number {
  const ya = extractYmd(a);
  const yb = extractYmd(b);
  if (!ya || !yb) return 0;
  const [ay, am, ad] = ya.split('-').map(Number);
  const [by, bm, bd] = yb.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

function readList<T>(db: Db, key: string): T[] {
  const raw = (db as unknown as Record<string, unknown>)[key];
  return Array.isArray(raw) ? (raw as T[]) : [];
}

function joinSubtitle(parts: Array<string | undefined | false>): string {
  return parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean).join(' · ');
}

/**
 * Builds a prioritized cross-plugin operations brief for BuildTrack.
 * Only inspects collections belonging to plugins present in `plugins`.
 */
export function buildOperationsPulse(
  db: Db,
  plugins: readonly PluginBase[],
  options: OperationsPulseOptions = {},
): OperationsPulse {
  const today = extractYmd(options.today) ?? todayYmd();
  const staleDays = options.staleDays ?? 5;
  const horizonDays = options.horizonDays ?? 7;
  const filterJobId = options.jobId?.trim() || undefined;
  const actingUserId = options.actingUserId?.trim() || undefined;
  const mineOnly = Boolean(options.mineOnly && actingUserId);

  const activePlugins = plugins.map((p) => p.id);
  const activeSet = new Set(activePlugins);

  const jobs = Array.isArray(db.jobs) ? db.jobs : [];
  const team = Array.isArray(db.team) ? db.team : [];
  const jobById = new Map(jobs.map((j) => [j.id, j] as const));
  const teamById = new Map(team.map((m) => [m.id, m] as const));

  const jobNameOf = (id: string | undefined): string => (id ? jobById.get(id)?.name ?? '' : '');
  const partyNameOf = (id: string | undefined): string => (id ? partyName(db, id) : '');
  const teamNameOf = (id: string | undefined): string => (id ? teamById.get(id)?.name ?? '' : '');
  const matchesJob = (id: string | undefined): boolean => !filterJobId || id === filterJobId;

  const needsAction: ActionItem[] = [];
  const waitingOnOthers: WaitingOnOtherItem[] = [];

  // 1. Tasks & Projects (buildtrack.tasks)
  const hasTasks = activeSet.has('buildtrack.tasks');
  const projects = hasTasks ? readList<ProjectRecord>(db, 'projects') : [];
  const tasks = hasTasks ? readList<TaskRecord>(db, 'tasks') : [];

  if (hasTasks) {
    for (const p of projects) {
      if (CLOSED_PROJECT_STATUSES.has(p.status)) continue;
      if (!matchesJob(p.jobId)) continue;

      const assignedToMe = Boolean(actingUserId && p.ownerId === actingUserId);
      const jName = jobNameOf(p.jobId);
      const ownerName = teamNameOf(p.ownerId);
      const waitParty = partyNameOf(p.waitingOn?.partyId);
      const href = projectHref(p.id);

      if (p.status === 'Blocked') {
        const since = extractYmd(p.waitingOn?.since);
        const daysAge = since ? daysBetweenYmd(since, today) : undefined;
        needsAction.push({
          id: `project-blocked:${p.id}`,
          severity: 'urgent',
          category: 'project_blocked',
          title: p.name,
          subtitle: joinSubtitle([
            jName,
            'Blocked',
            p.waitingOn?.note,
            daysAge !== undefined && daysAge > 0 ? `${daysAge}d` : undefined,
            ownerName && `Owner: ${ownerName}`,
          ]),
          ...(p.jobId ? { jobId: p.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(waitParty ? { partyName: waitParty } : {}),
          ...(since ? { dueOrSince: since } : {}),
          ...(daysAge !== undefined ? { daysAge } : {}),
          assignedToMe,
          href,
        });
      } else if (p.waitingOn?.side === 'us') {
        const since = extractYmd(p.waitingOn.since);
        const daysAge = since ? daysBetweenYmd(since, today) : undefined;
        const severity: ActionSeverity = (daysAge ?? 0) >= staleDays ? 'urgent' : 'high';
        needsAction.push({
          id: `project-waiting-us:${p.id}`,
          severity,
          category: 'project_waiting_us',
          title: p.name,
          subtitle: joinSubtitle([
            jName,
            daysAge !== undefined && daysAge > 0 ? `Waiting on us (${daysAge}d)` : 'Waiting on us',
            p.waitingOn.note,
            ownerName && `Owner: ${ownerName}`,
          ]),
          ...(p.jobId ? { jobId: p.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(waitParty ? { partyName: waitParty } : {}),
          ...(since ? { dueOrSince: since } : {}),
          ...(daysAge !== undefined ? { daysAge } : {}),
          assignedToMe,
          href,
        });
      } else if (p.waitingOn?.side === 'party') {
        const since = extractYmd(p.waitingOn.since);
        const daysWaiting = since ? daysBetweenYmd(since, today) : undefined;
        const waitingOn = waitParty || 'External party';
        waitingOnOthers.push({
          id: `wait-project:${p.id}`,
          kind: 'project',
          title: p.name,
          waitingOn,
          ...(p.waitingOn.note ? { note: p.waitingOn.note } : {}),
          ...(p.jobId ? { jobId: p.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(since ? { since } : {}),
          ...(daysWaiting !== undefined ? { daysWaiting } : {}),
          assignedToMe,
          href,
        });

        if ((daysWaiting ?? 0) >= staleDays) {
          needsAction.push({
            id: `project-stale-wait:${p.id}`,
            severity: 'high',
            category: 'project_stale_wait',
            title: `Follow up: ${p.name}`,
            subtitle: joinSubtitle([
              jName,
              `Waiting on ${waitingOn}${daysWaiting !== undefined ? ` (${daysWaiting}d)` : ''}`,
              p.waitingOn.note,
            ]),
            ...(p.jobId ? { jobId: p.jobId } : {}),
            ...(jName ? { jobName: jName } : {}),
            ...(waitParty ? { partyName: waitParty } : {}),
            ...(since ? { dueOrSince: since } : {}),
            ...(daysWaiting !== undefined ? { daysAge: daysWaiting } : {}),
            assignedToMe,
            href,
          });
        }
      }
    }

    for (const t of tasks) {
      if (t.done) continue;
      if (!matchesJob(t.jobId)) continue;

      const assignedToMe = Boolean(actingUserId && Array.isArray(t.assignees) && t.assignees.includes(actingUserId));
      const due = extractYmd(t.due);
      const jName = jobNameOf(t.jobId);
      const pName = partyNameOf(t.partyId);
      const href = `/projects?tab=tasks&id=${encodeURIComponent(t.id)}`;

      if (due && due < today) {
        const daysAge = daysBetweenYmd(due, today);
        needsAction.push({
          id: `task-overdue:${t.id}`,
          severity: 'urgent',
          category: 'task_overdue',
          title: t.name,
          subtitle: joinSubtitle([jName, pName, `Overdue by ${daysAge}d`]),
          ...(t.jobId ? { jobId: t.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(pName ? { partyName: pName } : {}),
          dueOrSince: due,
          daysAge,
          assignedToMe,
          href,
        });
      } else if (due && due >= today && daysBetweenYmd(today, due) <= horizonDays) {
        const until = daysBetweenYmd(today, due);
        needsAction.push({
          id: `task-due-soon:${t.id}`,
          severity: due === today ? 'high' : 'normal',
          category: 'task_due_soon',
          title: t.name,
          subtitle: joinSubtitle([jName, pName, until === 0 ? 'Due today' : `Due in ${until}d`]),
          ...(t.jobId ? { jobId: t.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(pName ? { partyName: pName } : {}),
          dueOrSince: due,
          daysAge: until === 0 ? 0 : -until,
          assignedToMe,
          href,
        });
      }

      if (t.waitingOnParty) {
        waitingOnOthers.push({
          id: `wait-task:${t.id}`,
          kind: 'task',
          title: t.name,
          waitingOn: pName || 'External party',
          ...(t.jobId ? { jobId: t.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          assignedToMe,
          href,
        });
      }
    }
  }

  // 2. Schedule (buildtrack.schedule)
  if (activeSet.has('buildtrack.schedule')) {
    const entries = readList<ScheduleEntryRecord>(db, 'scheduleEntries');
    for (const entry of entries) {
      if ((entry.progress ?? 0) >= 100) continue;
      if (!matchesJob(entry.jobId)) continue;

      const assignedToMe = Boolean(actingUserId && Array.isArray(entry.crewIds) && entry.crewIds.includes(actingUserId));
      const jName = jobNameOf(entry.jobId);
      const end = extractYmd(entry.end);
      const start = extractYmd(entry.start);
      const href = entry.jobId ? jobHref(entry.jobId, 'schedule') : '/schedule';

      if (end && end < today) {
        const daysAge = daysBetweenYmd(end, today);
        needsAction.push({
          id: `schedule-slipping:${entry.id}`,
          severity: 'high',
          category: 'schedule_slipping',
          title: entry.name,
          subtitle: joinSubtitle([jName, `${entry.progress ?? 0}% complete`, `Past end date by ${daysAge}d`]),
          ...(entry.jobId ? { jobId: entry.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          dueOrSince: end,
          daysAge,
          assignedToMe,
          href,
        });
      } else if (start && start >= today && daysBetweenYmd(today, start) <= horizonDays) {
        const until = daysBetweenYmd(today, start);
        needsAction.push({
          id: `schedule-upcoming:${entry.id}`,
          severity: 'normal',
          category: 'schedule_upcoming',
          title: entry.name,
          subtitle: joinSubtitle([jName, until === 0 ? 'Starts today' : `Starts in ${until}d`]),
          ...(entry.jobId ? { jobId: entry.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          dueOrSince: start,
          daysAge: until === 0 ? 0 : -until,
          assignedToMe,
          href,
        });
      }
    }
  }

  const hasInvoices = activeSet.has('buildtrack.invoices');
  const hasBudgets = activeSet.has('buildtrack.budgets');
  const byBudget = hasInvoices || hasBudgets ? linesByBudget(db) : undefined;

  // 3. Invoices (buildtrack.invoices)
  if (hasInvoices && Array.isArray(db.invoices)) {
    for (const inv of db.invoices) {
      if (inv.status !== 'Sent') continue;
      if (!matchesJob(inv.jobId)) continue;

      const { balance } = invoiceMoney(db, inv, byBudget);
      if (balance <= 0) continue;

      const due = extractYmd(inv.due);
      if (!due) continue;

      const jName = jobNameOf(inv.jobId);
      const pName = partyNameOf(inv.partyId);
      const label = invoiceLabel(inv);
      const href = invoicePayable.href(inv);

      if (due < today) {
        const daysAge = daysBetweenYmd(due, today);
        needsAction.push({
          id: `invoice-overdue:${inv.id}`,
          severity: 'high',
          category: 'invoice_overdue',
          title: label,
          subtitle: joinSubtitle([jName, pName, inv.title, `Overdue by ${daysAge}d`]),
          ...(inv.jobId ? { jobId: inv.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(pName ? { partyName: pName } : {}),
          dueOrSince: due,
          daysAge,
          amount: balance,
          assignedToMe: false,
          href,
        });
      } else if (daysBetweenYmd(today, due) <= horizonDays) {
        const until = daysBetweenYmd(today, due);
        needsAction.push({
          id: `invoice-due-soon:${inv.id}`,
          severity: 'normal',
          category: 'invoice_due_soon',
          title: label,
          subtitle: joinSubtitle([jName, pName, inv.title, until === 0 ? 'Due today' : `Due in ${until}d`]),
          ...(inv.jobId ? { jobId: inv.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(pName ? { partyName: pName } : {}),
          dueOrSince: due,
          daysAge: until === 0 ? 0 : -until,
          amount: balance,
          assignedToMe: false,
          href,
        });
      }
    }
  }

  // 4. Budgets (buildtrack.budgets)
  if (hasBudgets && Array.isArray(db.budgets) && byBudget) {
    for (const b of db.budgets) {
      if (b.status !== 'Sent') continue;
      if (!matchesJob(b.jobId)) continue;

      const amount = budgetTotals(byBudget, b).price;
      const label = budgetLabel(b);
      const jName = jobNameOf(b.jobId);
      const pName = partyNameOf(b.partyId);
      const sentDate = extractYmd(b.statusDates?.Sent ?? b.updated ?? b.created);
      const daysWaiting = sentDate ? daysBetweenYmd(sentDate, today) : undefined;
      const href = `/budgets/${b.id}`;

      waitingOnOthers.push({
        id: `wait-proposal:${b.id}`,
        kind: 'proposal',
        title: label,
        waitingOn: pName || 'Customer',
        ...(b.title ? { note: b.title } : {}),
        ...(b.jobId ? { jobId: b.jobId } : {}),
        ...(jName ? { jobName: jName } : {}),
        ...(sentDate ? { since: sentDate } : {}),
        ...(daysWaiting !== undefined ? { daysWaiting } : {}),
        amount,
        assignedToMe: false,
        href,
      });

      if ((daysWaiting ?? 0) >= staleDays) {
        needsAction.push({
          id: `proposal-unsigned:${b.id}`,
          severity: 'normal',
          category: 'proposal_unsigned',
          title: `Follow up: ${label}`,
          subtitle: joinSubtitle([
            jName,
            pName,
            b.title,
            daysWaiting !== undefined ? `Unsigned for ${daysWaiting}d` : 'Awaiting signature',
          ]),
          ...(b.jobId ? { jobId: b.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(pName ? { partyName: pName } : {}),
          ...(sentDate ? { dueOrSince: sentDate } : {}),
          ...(daysWaiting !== undefined ? { daysAge: daysWaiting } : {}),
          amount,
          assignedToMe: false,
          href,
        });
      }
    }
  }

  // 5. Bills (buildtrack.bills)
  if (activeSet.has('buildtrack.bills') && Array.isArray(db.bills)) {
    for (const b of db.bills) {
      if (!matchesJob(b.jobId)) continue;

      const jName = jobNameOf(b.jobId);
      const vendor = partyNameOf(b.vendorId);
      const label = billLabel(b);
      const href = billPayable.href(b);

      if (b.status === 'Draft') {
        const amount = billAmount(b);
        const since = extractYmd(b.date || b.created);
        const daysAge = since ? daysBetweenYmd(since, today) : undefined;
        needsAction.push({
          id: `bill-draft:${b.id}`,
          severity: 'normal',
          category: 'bill_draft',
          title: label,
          subtitle: joinSubtitle([jName, vendor, b.title, 'Draft bill to review']),
          ...(b.jobId ? { jobId: b.jobId } : {}),
          ...(jName ? { jobName: jName } : {}),
          ...(vendor ? { partyName: vendor } : {}),
          ...(since ? { dueOrSince: since } : {}),
          ...(daysAge !== undefined ? { daysAge } : {}),
          amount,
          assignedToMe: false,
          href,
        });
      } else if (b.status === 'Open') {
        const { balance } = billMoney(db, b);
        const due = extractYmd(b.due);
        if (balance > 0 && due && due < today) {
          const daysAge = daysBetweenYmd(due, today);
          needsAction.push({
            id: `bill-overdue:${b.id}`,
            severity: 'high',
            category: 'bill_overdue',
            title: label,
            subtitle: joinSubtitle([jName, vendor, b.title, `Overdue by ${daysAge}d`]),
            ...(b.jobId ? { jobId: b.jobId } : {}),
            ...(jName ? { jobName: jName } : {}),
            ...(vendor ? { partyName: vendor } : {}),
            dueOrSince: due,
            daysAge,
            amount: balance,
            assignedToMe: false,
            href,
          });
        }
      }
    }
  }

  // 6. Procurement (buildtrack.procurement — ONLY when active)
  if (activeSet.has('buildtrack.procurement')) {
    const selections = readList<SelectionRecord>(db, 'selections');
    const orders = readList<OrderRecord>(db, 'orders');

    for (const s of selections) {
      if (!matchesJob(s.jobId)) continue;

      const needed = extractYmd(s.neededOnSite);
      const isBlocked = s.orderStatus === 'Blocked';
      const isNeededSoonUnordered = Boolean(
        needed &&
          daysBetweenYmd(today, needed) <= horizonDays &&
          !ORDERED_OR_DONE_SELECTION_STATUSES.has(s.orderStatus),
      );

      if (!isBlocked && !isNeededSoonUnordered) continue;

      const jName = jobNameOf(s.jobId);
      const supplier = partyNameOf(s.supplierId) || s.supplierName?.trim() || '';
      const daysAge = needed ? daysBetweenYmd(needed, today) : undefined;
      let reason = 'Selection blocked';
      if (!isBlocked && daysAge !== undefined) {
        reason =
          daysAge > 0
            ? `Past needed on site by ${daysAge}d (${s.orderStatus})`
            : daysAge === 0
              ? `Needed on site today (${s.orderStatus})`
              : `Needed in ${-daysAge}d (${s.orderStatus})`;
      }

      needsAction.push({
        id: `procurement-selection:${s.id}`,
        severity: 'high',
        category: 'procurement_risk',
        title: s.title,
        subtitle: joinSubtitle([jName, supplier, reason]),
        ...(s.jobId ? { jobId: s.jobId } : {}),
        ...(jName ? { jobName: jName } : {}),
        ...(supplier ? { partyName: supplier } : {}),
        ...(needed ? { dueOrSince: needed } : {}),
        ...(daysAge !== undefined ? { daysAge } : {}),
        assignedToMe: false,
        href: `/procurement?selection=${encodeURIComponent(s.id)}`,
      });
    }

    for (const o of orders) {
      if (o.status !== 'Blocked') continue;
      if (!matchesJob(o.jobId)) continue;

      const jName = jobNameOf(o.jobId);
      const supplier = partyNameOf(o.supplierId) || o.supplierName?.trim() || '';
      const eta = extractYmd(o.expectedDelivery);
      const daysAge = eta ? daysBetweenYmd(eta, today) : undefined;
      const amount = typeof o.total === 'number' && Number.isFinite(o.total) ? o.total : undefined;

      needsAction.push({
        id: `procurement-order:${o.id}`,
        severity: 'high',
        category: 'procurement_risk',
        title: o.title,
        subtitle: joinSubtitle([jName, supplier, 'Order blocked']),
        ...(o.jobId ? { jobId: o.jobId } : {}),
        ...(jName ? { jobName: jName } : {}),
        ...(supplier ? { partyName: supplier } : {}),
        ...(eta ? { dueOrSince: eta } : {}),
        ...(daysAge !== undefined ? { daysAge } : {}),
        ...(amount !== undefined ? { amount } : {}),
        assignedToMe: false,
        href: `/procurement?tab=orders&order=${encodeURIComponent(o.id)}`,
      });
    }
  }

  const filteredActions = mineOnly ? needsAction.filter((item) => item.assignedToMe) : needsAction;
  const filteredWaiting = mineOnly ? waitingOnOthers.filter((item) => item.assignedToMe) : waitingOnOthers;

  filteredActions.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (b.daysAge ?? -9999) - (a.daysAge ?? -9999) ||
      a.title.localeCompare(b.title),
  );

  filteredWaiting.sort(
    (a, b) => (b.daysWaiting ?? -1) - (a.daysWaiting ?? -1) || a.title.localeCompare(b.title),
  );

  const byCategory: Record<string, number> = {};
  let urgent = 0;
  let high = 0;
  let normal = 0;
  for (const item of filteredActions) {
    byCategory[item.category] = (byCategory[item.category] ?? 0) + 1;
    if (item.severity === 'urgent') urgent++;
    else if (item.severity === 'high') high++;
    else normal++;
  }

  // Per-job roll-up
  const targetJobs = filterJobId
    ? jobs.filter((j) => j.id === filterJobId)
    : jobs.filter((j) => j.status !== 'Completed');

  const actionsByJob = new Map<string, ActionItem[]>();
  for (const item of filteredActions) {
    if (!item.jobId) continue;
    const list = actionsByJob.get(item.jobId);
    if (list) list.push(item);
    else actionsByJob.set(item.jobId, [item]);
  }

  const waitingByJob = new Map<string, number>();
  for (const item of filteredWaiting) {
    if (!item.jobId) continue;
    waitingByJob.set(item.jobId, (waitingByJob.get(item.jobId) ?? 0) + 1);
  }

  const openTasksByJob = new Map<string, number>();
  const activeProjectsByJob = new Map<string, number>();
  if (hasTasks) {
    for (const t of tasks) {
      if (t.done || !t.jobId) continue;
      if (mineOnly && !(Array.isArray(t.assignees) && t.assignees.includes(actingUserId!))) continue;
      openTasksByJob.set(t.jobId, (openTasksByJob.get(t.jobId) ?? 0) + 1);
    }
    for (const p of projects) {
      if (CLOSED_PROJECT_STATUSES.has(p.status) || !p.jobId) continue;
      if (mineOnly && p.ownerId !== actingUserId) continue;
      activeProjectsByJob.set(p.jobId, (activeProjectsByJob.get(p.jobId) ?? 0) + 1);
    }
  }

  const byJob: JobPulseSummary[] = targetJobs
    .map((j) => {
      const jobActions = actionsByJob.get(j.id) ?? [];
      return {
        jobId: j.id,
        jobName: j.name,
        status: j.status,
        urgentCount: jobActions.filter((i) => i.severity === 'urgent').length,
        actionCount: jobActions.length,
        waitingCount: waitingByJob.get(j.id) ?? 0,
        openTasks: openTasksByJob.get(j.id) ?? 0,
        activeProjects: activeProjectsByJob.get(j.id) ?? 0,
        topItems: jobActions.slice(0, 3).map((i) => i.title),
      };
    })
    .sort(
      (a, b) =>
        b.urgentCount - a.urgentCount ||
        b.actionCount - a.actionCount ||
        a.jobName.localeCompare(b.jobName),
    );

  return {
    today,
    staleDays,
    horizonDays,
    activePlugins,
    summary: {
      totalActions: filteredActions.length,
      urgent,
      high,
      normal,
      waitingOnOthers: filteredWaiting.length,
      byCategory,
    },
    needsAction: filteredActions,
    waitingOnOthers: filteredWaiting,
    byJob,
  };
}
