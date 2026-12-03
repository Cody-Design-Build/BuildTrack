// Shared interactive Procurement workspace used by /procurement and the Job Procurement tab.
// Supports built-in view presets, personal saved views (localStorage), multi-level grouping (up to 3 levels),
// workflow-aware multi-sorting, group-level bulk selection, and synced printing via PrintSheetDialog.
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  PackagePlus,
  Plus,
  Printer,
  ShoppingCart,
  X,
} from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { STATUS_TONE, tone } from '../../colors';
import type { Job } from '../../data';
import { useLookups } from '../../lookups';
import { fmtDate, money, todayYmd, uid } from '../../model';
import { projectRefs } from '../registry';
import { useStoreOf } from '../../store';
import { jobHref, projectHref } from '../../urls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import {
  buildLookups,
  collectGroupItems,
  collectGroupKeys,
  DEFAULT_ORDER_SORT,
  DEFAULT_SELECTION_SORT,
  groupOrders,
  groupSelections,
  ORDER_GROUP_FIELDS,
  ORDER_SORT_FIELDS,
  orderGroupLabel,
  PROCUREMENT_VIEW_PRESETS,
  SELECTION_GROUP_FIELDS,
  SELECTION_SORT_FIELDS,
  selectionGroupLabel,
  sortOrders,
  sortSelections,
  type GroupNode,
  type OrderGroupField,
  type OrderSortField,
  type ProcurementViewPreset,
  type SavedProcurementView,
  type SelectionGroupField,
  type SelectionSortField,
  type SortSpec,
} from './grouping';
import {
  GroupSortControls,
  loadSavedProcurementViews,
  saveProcurementViews,
  ViewPresetStrip,
} from './ProcurementControls';
import { AtRiskBadge, OrderModal, SelectionModal } from './ProcurementModals';
import { PrintSheetDialog } from './PrintSheetDialog';
import {
  contactLabel,
  createOrderFromSelections,
  isAtRisk,
  ORDER_STATUS_COLOR,
  orderTotal,
  ordersForSelection,
  SELECTION_STATUS_COLOR,
  selectionsForOrder,
  supplierLabel,
} from './rules';
import {
  ORDER_STATUSES,
  ORDERED_BY_OPTIONS,
  SELECTION_STATUSES,
  type Order,
  type OrderStatus,
  type ProcurementDb,
  type Selection,
  type SelectionStatus,
} from './types';

function groupAccentColor(field: string, label: string, isOrders: boolean): string {
  if (field === 'status') {
    const raw = isOrders
      ? ORDER_STATUS_COLOR[label as OrderStatus]
      : SELECTION_STATUS_COLOR[label as SelectionStatus];
    return raw ? tone(raw) : 'var(--primary)';
  }
  if (field === 'atRisk') {
    return tone(label === 'At Risk' ? STATUS_TONE.alert : STATUS_TONE.done);
  }
  return 'var(--primary)';
}

function GroupLabelDisplay({
  field,
  label,
  depth,
  isOrders,
}: {
  field: string;
  label: string;
  depth: number;
  isOrders: boolean;
}) {
  const kicker = isOrders
    ? orderGroupLabel(field as OrderGroupField)
    : selectionGroupLabel(field as SelectionGroupField);

  const statusColor =
    field === 'status'
      ? isOrders
        ? ORDER_STATUS_COLOR[label as OrderStatus]
        : SELECTION_STATUS_COLOR[label as SelectionStatus]
      : field === 'atRisk'
        ? label === 'At Risk'
          ? STATUS_TONE.alert
          : STATUS_TONE.done
        : undefined;

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{kicker}</span>
      {statusColor ? (
        <Pill label={label} color={statusColor} />
      ) : (
        <span
          className={cn(
            'text-foreground',
            depth === 0 ? 'text-[15px] font-semibold' : depth === 1 ? 'text-sm font-semibold' : 'text-xs font-semibold uppercase tracking-wide',
          )}
        >
          {label}
        </span>
      )}
    </span>
  );
}

export type ProcurementTab = 'selections' | 'orders' | 'at-risk';

export interface ProcurementFilterState {
  jobId: string;
  projectId: string;
  area: string;
  trade: string;
  status: string;
  orderedBy: string;
  supplier: string;
  search: string;
}

const CLOSED_ORDER_STATUSES = new Set(['Received', 'Cancelled', 'Not selected']);

function GroupCheckbox({
  checked,
  indeterminate,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onClick={(e) => e.stopPropagation()}
      onChange={onChange}
    />
  );
}

export function ProcurementView({
  scopedJob,
  initialProjectId = '',
  initialTab = 'selections',
  initialSelectionId,
  initialOrderId,
  renderExtraActions,
}: {
  scopedJob?: Job;
  initialProjectId?: string;
  initialTab?: ProcurementTab;
  initialSelectionId?: string;
  initialOrderId?: string;
  renderExtraActions?: (ctx: { filters: ProcurementFilterState; scopedJob?: Job }) => ReactNode;
}) {
  const { db, update } = useStoreOf<ProcurementDb>();
  const L = useLookups();
  const projects = useMemo(() => projectRefs(db), [db]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const lookups = useMemo(() => buildLookups(db, projects), [db, projects]);

  const [tab, setTab] = useState<ProcurementTab>(initialTab);
  const [jobId, setJobId] = useState(scopedJob?.id ?? '');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [area, setArea] = useState('');
  const [trade, setTrade] = useState('');
  const [status, setStatus] = useState('');
  const [orderedBy, setOrderedBy] = useState('');
  const [supplier, setSupplier] = useState('');
  const [search, setSearch] = useState('');

  // Multi-level grouping & sorting state
  const [selectionGroupBy, setSelectionGroupBy] = useState<SelectionGroupField[]>([]);
  const [selectionSortBy, setSelectionSortBy] = useState<SortSpec<SelectionSortField>[]>(DEFAULT_SELECTION_SORT);
  const [orderGroupBy, setOrderGroupBy] = useState<OrderGroupField[]>([]);
  const [orderSortBy, setOrderSortBy] = useState<SortSpec<OrderSortField>[]>(DEFAULT_ORDER_SORT);
  const [activePresetId, setActivePresetId] = useState<string | null>(
    initialTab === 'orders' ? 'orders-flat' : 'flat-all',
  );
  const [savedViews, setSavedViews] = useState<SavedProcurementView[]>(() => loadSavedProcurementViews());
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [addingSelection, setAddingSelection] = useState(false);
  const [addingOrder, setAddingOrder] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [editingSelectionId, setEditingSelectionId] = useState<string | null>(initialSelectionId ?? null);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(initialOrderId ?? null);

  const activeJobId = scopedJob?.id ?? jobId;
  const today = todayYmd();

  const filters: ProcurementFilterState = {
    jobId: activeJobId,
    projectId,
    area,
    trade,
    status,
    orderedBy,
    supplier,
    search,
  };

  // Base lists scoped to Job (if on Job tab)
  const scopedSelections = useMemo(
    () => (scopedJob ? db.selections.filter((s) => s.jobId === scopedJob.id) : db.selections),
    [db.selections, scopedJob],
  );
  const scopedOrders = useMemo(
    () => (scopedJob ? db.orders.filter((o) => o.jobId === scopedJob.id) : db.orders),
    [db.orders, scopedJob],
  );

  // Filter dropdown options
  const jobs = useMemo(() => [...db.jobs].sort((a, b) => a.name.localeCompare(b.name)), [db.jobs]);
  const visibleProjects = useMemo(
    () =>
      projects
        .filter((p) => !activeJobId || !p.jobId || p.jobId === activeJobId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [projects, activeJobId],
  );
  const areas = useMemo(
    () => [...new Set(scopedSelections.map((s) => s.area).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [scopedSelections],
  );
  const trades = useMemo(
    () => [...new Set(scopedSelections.map((s) => s.trade).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [scopedSelections],
  );
  const supplierOptions = useMemo(() => {
    const names = new Set<string>();
    for (const s of scopedSelections) {
      const lbl = supplierLabel(db, s);
      if (lbl) names.add(lbl);
    }
    for (const o of scopedOrders) {
      const lbl = supplierLabel(db, o);
      if (lbl) names.add(lbl);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [db, scopedSelections, scopedOrders]);

  // Filtered lists
  const q = search.trim().toLowerCase();

  const filteredSelections = useMemo(
    () =>
      scopedSelections.filter((s) => {
        if (activeJobId && s.jobId !== activeJobId) return false;
        if (projectId && s.projectId !== projectId) return false;
        if (area && s.area !== area) return false;
        if (trade && s.trade !== trade) return false;
        if (status && tab !== 'orders' && s.orderStatus !== status) return false;
        if (orderedBy && s.orderedBy !== orderedBy) return false;
        if (supplier && supplierLabel(db, s) !== supplier) return false;
        if (q) {
          const hay = `${s.title} ${s.product} ${s.finish} ${s.area} ${s.trade} ${supplierLabel(db, s)} ${s.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    [scopedSelections, activeJobId, projectId, area, trade, status, tab, orderedBy, supplier, q, db],
  );

  const atRiskSelections = useMemo(
    () => filteredSelections.filter((s) => isAtRisk(s, today)),
    [filteredSelections, today],
  );

  const displayedSelections = useMemo(
    () => sortSelections(db, tab === 'at-risk' ? atRiskSelections : filteredSelections, selectionSortBy, lookups, today),
    [db, tab, atRiskSelections, filteredSelections, selectionSortBy, lookups, today],
  );

  const selectionGroupTree = useMemo(
    () =>
      selectionGroupBy.length > 0
        ? groupSelections(db, displayedSelections, selectionGroupBy, selectionSortBy, lookups, today)
        : [],
    [db, displayedSelections, selectionGroupBy, selectionSortBy, lookups, today],
  );

  const filteredOrders = useMemo(
    () =>
      sortOrders(
        db,
        scopedOrders.filter((o) => {
          if (activeJobId && o.jobId !== activeJobId) return false;
          if (projectId && o.projectId !== projectId) return false;
          if (status && tab === 'orders' && o.status !== status) return false;
          if (supplier && supplierLabel(db, o) !== supplier) return false;
          if (q) {
            const hay = `${o.title} ${o.orderNumber} ${o.quoteNumber} ${supplierLabel(db, o)} ${contactLabel(db, o)} ${o.notes}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        }),
        orderSortBy,
        lookups,
      ),
    [scopedOrders, activeJobId, projectId, status, tab, supplier, q, db, orderSortBy, lookups],
  );

  const orderGroupTree = useMemo(
    () => (orderGroupBy.length > 0 ? groupOrders(db, filteredOrders, orderGroupBy, orderSortBy, lookups) : []),
    [db, filteredOrders, orderGroupBy, orderSortBy, lookups],
  );

  // Active group keys for Collapse all / Expand all
  const activeGroupKeys = useMemo(
    () => (tab === 'orders' ? collectGroupKeys(orderGroupTree) : collectGroupKeys(selectionGroupTree)),
    [tab, orderGroupTree, selectionGroupTree],
  );
  const allCollapsed = activeGroupKeys.length > 0 && activeGroupKeys.every((k) => collapsedKeys.has(k));

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAllCollapsed = () => {
    if (allCollapsed) setCollapsedKeys(new Set());
    else setCollapsedKeys(new Set(activeGroupKeys));
  };

  // Presets & saved views handlers
  const visiblePresets = useMemo(
    () => PROCUREMENT_VIEW_PRESETS.filter((p) => (tab === 'orders' ? p.target === 'orders' : p.target === 'selections')),
    [tab],
  );
  const visibleSavedViews = useMemo(
    () => savedViews.filter((v) => (tab === 'orders' ? v.tab === 'orders' : v.tab !== 'orders')),
    [savedViews, tab],
  );

  const applyPreset = (preset: ProcurementViewPreset) => {
    setActivePresetId(preset.id);
    if (preset.target === 'orders') {
      setTab('orders');
      setOrderGroupBy(preset.orderGroupBy);
      setOrderSortBy(preset.orderSortBy);
    } else {
      if (tab === 'orders') setTab('selections');
      setSelectionGroupBy(preset.selectionGroupBy);
      setSelectionSortBy(preset.selectionSortBy);
    }
    setCollapsedKeys(new Set());
  };

  const applySavedView = (view: SavedProcurementView) => {
    setActivePresetId(view.id);
    setTab(view.tab);
    setSelectionGroupBy(view.selectionGroupBy);
    setSelectionSortBy(view.selectionSortBy.length ? view.selectionSortBy : DEFAULT_SELECTION_SORT);
    setOrderGroupBy(view.orderGroupBy);
    setOrderSortBy(view.orderSortBy.length ? view.orderSortBy : DEFAULT_ORDER_SORT);
    if (view.filters) {
      if (!scopedJob && view.filters.jobId !== undefined) setJobId(view.filters.jobId);
      if (view.filters.projectId !== undefined) setProjectId(view.filters.projectId);
      if (view.filters.area !== undefined) setArea(view.filters.area);
      if (view.filters.trade !== undefined) setTrade(view.filters.trade);
      if (view.filters.status !== undefined) setStatus(view.filters.status);
      if (view.filters.orderedBy !== undefined) setOrderedBy(view.filters.orderedBy);
      if (view.filters.supplier !== undefined) setSupplier(view.filters.supplier);
      if (view.filters.search !== undefined) setSearch(view.filters.search);
    }
    setCollapsedKeys(new Set());
  };

  const handleSaveCurrentView = (name: string) => {
    const view: SavedProcurementView = {
      id: uid('pview_'),
      name,
      tab,
      selectionGroupBy,
      selectionSortBy,
      orderGroupBy,
      orderSortBy,
      filters: {
        ...(scopedJob ? {} : { jobId }),
        projectId,
        area,
        trade,
        status,
        orderedBy,
        supplier,
        search,
      },
    };
    const next = [...savedViews, view];
    setSavedViews(next);
    saveProcurementViews(next);
    setActivePresetId(view.id);
  };

  const handleDeleteSavedView = (id: string) => {
    const next = savedViews.filter((v) => v.id !== id);
    setSavedViews(next);
    saveProcurementViews(next);
    if (activePresetId === id) setActivePresetId(null);
  };

  // Summary strip figures (reflecting job/project scope)
  const summarySelections = useMemo(
    () =>
      scopedSelections.filter(
        (s) => (!activeJobId || s.jobId === activeJobId) && (!projectId || s.projectId === projectId),
      ),
    [scopedSelections, activeJobId, projectId],
  );
  const summaryOrders = useMemo(
    () =>
      scopedOrders.filter(
        (o) => (!activeJobId || o.jobId === activeJobId) && (!projectId || o.projectId === projectId),
      ),
    [scopedOrders, activeJobId, projectId],
  );

  const notOrderedCount = summarySelections.filter(
    (s) => s.orderStatus === 'Not ordered' || s.orderStatus === 'Order started',
  ).length;
  const partialCount = summarySelections.filter((s) => s.orderStatus === 'Partially received').length;
  const totalAtRiskCount = summarySelections.filter((s) => isAtRisk(s, today)).length;
  const openOrderTotal = summaryOrders
    .filter((o) => !CLOSED_ORDER_STATUSES.has(o.status))
    .reduce((sum, o) => sum + (orderTotal(o) ?? 0), 0);

  const hasFilters = Boolean(
    (!scopedJob && jobId) || projectId || area || trade || status || orderedBy || supplier || search.trim(),
  );

  const clearFilters = () => {
    if (!scopedJob) setJobId('');
    setProjectId('');
    setArea('');
    setTrade('');
    setStatus('');
    setOrderedBy('');
    setSupplier('');
    setSearch('');
  };

  // Bulk selection helpers (global + group-level)
  const visibleSelIds = displayedSelections.map((s) => s.id);
  const selectedVisible = selectedIds.filter((id) => visibleSelIds.includes(id));
  const allVisibleSelected = visibleSelIds.length > 0 && selectedVisible.length === visibleSelIds.length;

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleSelIds.includes(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...visibleSelIds])]);
    }
  };

  const toggleGroupSelection = (groupIds: string[]) => {
    const allIn = groupIds.length > 0 && groupIds.every((id) => selectedIds.includes(id));
    if (allIn) {
      const drop = new Set(groupIds);
      setSelectedIds((prev) => prev.filter((id) => !drop.has(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...groupIds])]);
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulkCreateOrder = () => {
    if (selectedIds.length === 0) return;
    let createdId: string | null = null;
    update((d) => {
      const res = createOrderFromSelections(d, selectedIds, {
        ...(activeJobId ? { jobId: activeJobId } : {}),
        ...(projectId ? { projectId } : {}),
      });
      createdId = res.order.id;
      return res.db;
    });
    setSelectedIds([]);
    if (createdId) {
      setTab('orders');
      setEditingOrderId(createdId);
    }
  };

  const activeSelection = editingSelectionId
    ? db.selections.find((s) => s.id === editingSelectionId) ?? null
    : null;
  const activeOrder = editingOrderId ? db.orders.find((o) => o.id === editingOrderId) ?? null : null;

  const selectionColCount = scopedJob ? 9 : 10;
  const orderColCount = scopedJob ? 7 : 8;

  // Renderers for table rows & recursive group sections
  const renderSelectionRow = (s: Selection) => {
    const job = s.jobId ? L.job.get(s.jobId) : undefined;
    const proj = s.projectId ? projectById.get(s.projectId) : undefined;
    const sup = supplierLabel(db, s);
    const linked = ordersForSelection(db, s);
    const late = Boolean(
      s.neededOnSite &&
        s.expectedDelivery &&
        s.expectedDelivery > s.neededOnSite &&
        s.orderStatus !== 'Received' &&
        s.orderStatus !== 'Cancelled',
    );
    return (
      <tr
        key={s.id}
        className="cursor-pointer transition-colors hover:bg-muted/40"
        onClick={() => setEditingSelectionId(s.id)}
      >
        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`Select ${s.title}`}
            checked={selectedIds.includes(s.id)}
            onChange={() => toggleOne(s.id)}
          />
        </td>
        <td className="max-w-[260px] px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium text-foreground">{s.title}</span>
            {s.productUrl && (
              <a
                href={s.productUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-muted-foreground hover:text-primary"
                onClick={(e) => e.stopPropagation()}
                title="Open product link"
              >
                <ExternalLink className="size-3.5" />
              </a>
            )}
          </div>
          {(s.product || s.finish) && (
            <div className="truncate text-xs text-muted-foreground">
              {[s.product, s.finish].filter(Boolean).join(' · ')}
            </div>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            <AtRiskBadge selection={s} />
            {proj && (
              <Link
                to={projectHref(proj.id)}
                onClick={(e) => e.stopPropagation()}
                className="text-[11px] text-primary hover:underline"
              >
                {proj.name}
              </Link>
            )}
          </div>
        </td>
        {!scopedJob && (
          <td className="max-w-[160px] truncate px-3 py-2.5 text-xs text-muted-foreground">
            {job ? (
              <Link
                to={jobHref(job.id)}
                onClick={(e) => e.stopPropagation()}
                className="hover:text-primary hover:underline"
              >
                {job.name}
              </Link>
            ) : (
              '—'
            )}
          </td>
        )}
        <td className="whitespace-nowrap px-3 py-2.5 text-xs">
          <div className="text-foreground">{s.area || '—'}</div>
          {s.trade && <div className="text-muted-foreground">{s.trade}</div>}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs tabular-nums text-foreground">
          {s.quantity !== undefined ? `${s.quantity}${s.unit ? ` ${s.unit}` : ''}` : '—'}
        </td>
        <td className="max-w-[140px] truncate px-3 py-2.5 text-xs text-foreground">
          {sup || <span className="text-muted-foreground">—</span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5">
          <Pill label={s.orderStatus} color={SELECTION_STATUS_COLOR[s.orderStatus]} />
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted-foreground">{s.orderedBy}</td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs tabular-nums">
          <div>
            <span className="text-muted-foreground">Need: </span>
            <span className="text-foreground">{s.neededOnSite ? fmtDate(s.neededOnSite) : '—'}</span>
          </div>
          <div>
            <span className="text-muted-foreground">ETA: </span>
            <span className={late ? 'font-medium text-destructive' : 'text-foreground'}>
              {s.expectedDelivery ? fmtDate(s.expectedDelivery) : '—'}
            </span>
          </div>
        </td>
        <td className="px-3 py-2.5 text-xs" onClick={(e) => e.stopPropagation()}>
          {linked.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <div className="flex flex-wrap gap-1">
              {linked.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className="rounded border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:border-primary hover:text-primary"
                  onClick={() => setEditingOrderId(o.id)}
                >
                  {o.orderNumber || o.quoteNumber || o.title.slice(0, 18)}
                </button>
              ))}
            </div>
          )}
        </td>
      </tr>
    );
  };

  const renderSelectionSubGroup = (node: GroupNode<Selection>): ReactNode => {
    const collapsed = collapsedKeys.has(node.key);
    const leafIds = collectGroupItems(node).map((s) => s.id);
    const selectedInGroup = leafIds.filter((id) => selectedIds.includes(id)).length;
    const allInGroup = leafIds.length > 0 && selectedInGroup === leafIds.length;
    const someInGroup = selectedInGroup > 0 && selectedInGroup < leafIds.length;
    const accent = groupAccentColor(node.field, node.label, false);
    const isLevel1 = node.depth === 1;

    return (
      <Fragment key={node.key}>
        <tr
          className={cn(
            'cursor-pointer select-none transition-colors',
            isLevel1
              ? 'border-t-2 border-border/80 bg-muted/40 hover:bg-muted/65'
              : 'border-t border-border/60 bg-muted/20 hover:bg-muted/40',
          )}
          onClick={() => toggleGroupCollapsed(node.key)}
        >
          <td
            className="px-3 py-2"
            style={isLevel1 ? { boxShadow: `inset 3px 0 0 ${accent}` } : undefined}
            onClick={(e) => e.stopPropagation()}
          >
            <GroupCheckbox
              checked={allInGroup}
              indeterminate={someInGroup}
              label={`Select all in ${node.label}`}
              onChange={() => toggleGroupSelection(leafIds)}
            />
          </td>
          <td colSpan={selectionColCount - 1} className="px-3 py-2">
            <div className={cn('flex flex-wrap items-center gap-2', isLevel1 ? 'pl-1' : 'pl-6')}>
              {collapsed ? (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
              )}
              <GroupLabelDisplay field={node.field} label={node.label} depth={node.depth} isOrders={false} />
              <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                {node.count}
              </Badge>
              {node.atRiskCount > 0 && (
                <Badge variant="destructive" className="h-5 px-1.5 text-[11px] tabular-nums">
                  {node.atRiskCount} at risk
                </Badge>
              )}
            </div>
          </td>
        </tr>
        {!collapsed &&
          (node.children.length > 0
            ? node.children.map((child) => renderSelectionSubGroup(child))
            : node.items.map(renderSelectionRow))}
      </Fragment>
    );
  };

  const renderSelectionGroupCard = (node: GroupNode<Selection>): ReactNode => {
    const collapsed = collapsedKeys.has(node.key);
    const leafIds = collectGroupItems(node).map((s) => s.id);
    const selectedInGroup = leafIds.filter((id) => selectedIds.includes(id)).length;
    const allInGroup = leafIds.length > 0 && selectedInGroup === leafIds.length;
    const someInGroup = selectedInGroup > 0 && selectedInGroup < leafIds.length;
    const accent = groupAccentColor(node.field, node.label, false);

    return (
      <Card
        key={node.key}
        className="gap-0 overflow-hidden py-0"
        style={{ borderLeftWidth: '3px', borderLeftColor: accent }}
      >
        <div
          className={cn(
            'flex cursor-pointer select-none flex-wrap items-center gap-2.5 bg-muted/55 px-3.5 py-3 transition-colors hover:bg-muted/80',
            !collapsed && 'border-b',
          )}
          onClick={() => toggleGroupCollapsed(node.key)}
        >
          <span onClick={(e) => e.stopPropagation()} className="inline-flex items-center">
            <GroupCheckbox
              checked={allInGroup}
              indeterminate={someInGroup}
              label={`Select all in ${node.label}`}
              onChange={() => toggleGroupSelection(leafIds)}
            />
          </span>
          {collapsed ? (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          )}
          <GroupLabelDisplay field={node.field} label={node.label} depth={0} isOrders={false} />
          <Badge variant="secondary" className="h-5 px-2 text-[11px] tabular-nums">
            {node.count} {node.count === 1 ? 'item' : 'items'}
          </Badge>
          {node.atRiskCount > 0 && (
            <Badge variant="destructive" className="h-5 px-2 text-[11px] tabular-nums">
              {node.atRiskCount} at risk
            </Badge>
          )}
        </div>

        {!collapsed && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/25 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  <th className="w-9 px-3 py-2" />
                  <th className="px-3 py-2">Selection</th>
                  {!scopedJob && <th className="px-3 py-2">Job</th>}
                  <th className="px-3 py-2">Area / Trade</th>
                  <th className="px-3 py-2">Qty</th>
                  <th className="px-3 py-2">Supplier</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Ordered by</th>
                  <th className="px-3 py-2">Needed / ETA</th>
                  <th className="px-3 py-2">Orders</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {node.children.length > 0
                  ? node.children.map((child) => renderSelectionSubGroup(child))
                  : node.items.map(renderSelectionRow)}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    );
  };

  const renderOrderRow = (o: Order) => {
    const job = o.jobId ? L.job.get(o.jobId) : undefined;
    const proj = o.projectId ? projectById.get(o.projectId) : undefined;
    const sup = supplierLabel(db, o);
    const rep = contactLabel(db, o);
    const linkedCount = selectionsForOrder(db, o.id).length;
    const tot = orderTotal(o);
    return (
      <tr
        key={o.id}
        className="cursor-pointer transition-colors hover:bg-muted/40"
        onClick={() => setEditingOrderId(o.id)}
      >
        <td className="max-w-[280px] px-3 py-2.5">
          <div className="truncate font-medium text-foreground">{o.title}</div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {o.orderNumber && <span>PO {o.orderNumber}</span>}
            {o.quoteNumber && <span>Quote {o.quoteNumber}</span>}
            {proj && (
              <Link
                to={projectHref(proj.id)}
                onClick={(e) => e.stopPropagation()}
                className="text-primary hover:underline"
              >
                {proj.name}
              </Link>
            )}
          </div>
        </td>
        {!scopedJob && (
          <td className="max-w-[160px] truncate px-3 py-2.5 text-xs text-muted-foreground">
            {job ? (
              <Link
                to={jobHref(job.id)}
                onClick={(e) => e.stopPropagation()}
                className="hover:text-primary hover:underline"
              >
                {job.name}
              </Link>
            ) : (
              '—'
            )}
          </td>
        )}
        <td className="max-w-[180px] px-3 py-2.5 text-xs">
          <div className="truncate text-foreground">{sup || '—'}</div>
          {rep && <div className="truncate text-muted-foreground">{rep}</div>}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5">
          <Pill label={o.status} color={ORDER_STATUS_COLOR[o.status]} />
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs tabular-nums text-muted-foreground">
          {o.orderDate ? fmtDate(o.orderDate) : '—'}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs tabular-nums text-foreground">
          {o.expectedDelivery ? fmtDate(o.expectedDelivery) : '—'}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <ShoppingCart className="size-3" /> {linkedCount}
          </span>
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-medium tabular-nums text-foreground">
          {tot !== undefined ? money(tot) : '—'}
        </td>
      </tr>
    );
  };

  const renderOrderSubGroup = (node: GroupNode<Order>): ReactNode => {
    const collapsed = collapsedKeys.has(node.key);
    const accent = groupAccentColor(node.field, node.label, true);
    const isLevel1 = node.depth === 1;

    return (
      <Fragment key={node.key}>
        <tr
          className={cn(
            'cursor-pointer select-none transition-colors',
            isLevel1
              ? 'border-t-2 border-border/80 bg-muted/40 hover:bg-muted/65'
              : 'border-t border-border/60 bg-muted/20 hover:bg-muted/40',
          )}
          onClick={() => toggleGroupCollapsed(node.key)}
        >
          <td
            colSpan={orderColCount - 1}
            className="px-3 py-2"
            style={isLevel1 ? { boxShadow: `inset 3px 0 0 ${accent}` } : undefined}
          >
            <div className={cn('flex flex-wrap items-center gap-2', isLevel1 ? 'pl-1' : 'pl-6')}>
              {collapsed ? (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
              )}
              <GroupLabelDisplay field={node.field} label={node.label} depth={node.depth} isOrders />
              <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                {node.count}
              </Badge>
            </div>
          </td>
          <td className="whitespace-nowrap px-3 py-2 text-right text-xs font-semibold tabular-nums text-foreground">
            {node.totalAmount > 0 ? money(node.totalAmount) : '—'}
          </td>
        </tr>
        {!collapsed &&
          (node.children.length > 0
            ? node.children.map((child) => renderOrderSubGroup(child))
            : node.items.map(renderOrderRow))}
      </Fragment>
    );
  };

  const renderOrderGroupCard = (node: GroupNode<Order>): ReactNode => {
    const collapsed = collapsedKeys.has(node.key);
    const accent = groupAccentColor(node.field, node.label, true);

    return (
      <Card
        key={node.key}
        className="gap-0 overflow-hidden py-0"
        style={{ borderLeftWidth: '3px', borderLeftColor: accent }}
      >
        <div
          className={cn(
            'flex cursor-pointer select-none flex-wrap items-center gap-2.5 bg-muted/55 px-4 py-3 transition-colors hover:bg-muted/80',
            !collapsed && 'border-b',
          )}
          onClick={() => toggleGroupCollapsed(node.key)}
        >
          {collapsed ? (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          )}
          <GroupLabelDisplay field={node.field} label={node.label} depth={0} isOrders />
          <Badge variant="secondary" className="h-5 px-2 text-[11px] tabular-nums">
            {node.count} {node.count === 1 ? 'order' : 'orders'}
          </Badge>
          <span className="ml-auto text-sm font-semibold tabular-nums text-foreground">
            {node.totalAmount > 0 ? money(node.totalAmount) : '—'}
          </span>
        </div>

        {!collapsed && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/25 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  <th className="px-3 py-2">Order</th>
                  {!scopedJob && <th className="px-3 py-2">Job</th>}
                  <th className="px-3 py-2">Supplier / Contact</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Order Date</th>
                  <th className="px-3 py-2">Expected Delivery</th>
                  <th className="px-3 py-2 text-right">Items</th>
                  <th className="px-3 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {node.children.length > 0
                  ? node.children.map((child) => renderOrderSubGroup(child))
                  : node.items.map(renderOrderRow)}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Card className="gap-1 px-4 py-3">
          <div className="text-xs text-muted-foreground">Selections</div>
          <div className="text-xl font-semibold tabular-nums text-foreground">{summarySelections.length}</div>
        </Card>
        <Card className="gap-1 px-4 py-3">
          <div className="text-xs text-muted-foreground">Not ordered</div>
          <div className="text-xl font-semibold tabular-nums text-foreground">{notOrderedCount}</div>
        </Card>
        <Card className="gap-1 px-4 py-3">
          <div className="text-xs text-muted-foreground">Partially received</div>
          <div className="text-xl font-semibold tabular-nums text-foreground">{partialCount}</div>
        </Card>
        <Card
          className={cn(
            'cursor-pointer gap-1 px-4 py-3 transition-colors hover:bg-muted/50',
            totalAtRiskCount > 0 && 'border-destructive/40',
          )}
          onClick={() => {
            setTab('at-risk');
            setStatus('');
          }}
        >
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {totalAtRiskCount > 0 && <AlertTriangle className="size-3.5 text-destructive" />}
            <span>At Risk</span>
          </div>
          <div
            className={cn(
              'text-xl font-semibold tabular-nums',
              totalAtRiskCount > 0 ? 'text-destructive' : 'text-foreground',
            )}
          >
            {totalAtRiskCount}
          </div>
        </Card>
        <Card className="col-span-2 gap-1 px-4 py-3 sm:col-span-1">
          <div className="text-xs text-muted-foreground">Open order total</div>
          <div className="text-xl font-semibold tabular-nums text-foreground">{money(openOrderTotal)}</div>
        </Card>
      </div>

      {/* Sub-tabs + quick add buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center rounded-lg border bg-muted/40 p-1">
          {(
            [
              { id: 'selections', label: 'Selections', count: filteredSelections.length },
              { id: 'orders', label: 'Orders', count: filteredOrders.length },
              { id: 'at-risk', label: 'At Risk', count: atRiskSelections.length, alert: atRiskSelections.length > 0 },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setStatus('');
              }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                tab === t.id
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{t.label}</span>
              <Badge
                variant={t.id === 'at-risk' && 'alert' in t && t.alert ? 'destructive' : 'secondary'}
                className="h-5 px-1.5 text-[11px] tabular-nums"
              >
                {t.count}
              </Badge>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {renderExtraActions?.({ filters, scopedJob })}
          <Button size="sm" variant="outline" onClick={() => setPrintOpen(true)}>
            <Printer className="size-4" /> Print sheet…
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAddingOrder(true)}>
            <Plus className="size-4" /> Add Order
          </Button>
          <Button size="sm" onClick={() => setAddingSelection(true)}>
            <Plus className="size-4" /> Add Selection
          </Button>
        </div>
      </div>

      {/* View Presets + Personal Saved Views */}
      <ViewPresetStrip
        presets={visiblePresets}
        savedViews={visibleSavedViews}
        activePresetId={activePresetId}
        onSelectPreset={applyPreset}
        onSelectSaved={applySavedView}
        onSaveCurrent={handleSaveCurrentView}
        onDeleteSaved={handleDeleteSavedView}
      />

      {/* Multi-level Group & Sort Bar */}
      {tab === 'orders' ? (
        <GroupSortControls
          groupBy={orderGroupBy}
          onGroupByChange={(next) => {
            setOrderGroupBy(next);
            setActivePresetId(null);
            setCollapsedKeys(new Set());
          }}
          groupFields={ORDER_GROUP_FIELDS}
          sortBy={orderSortBy}
          onSortByChange={(next) => {
            setOrderSortBy(next);
            setActivePresetId(null);
          }}
          sortFields={ORDER_SORT_FIELDS}
          hasGroups={orderGroupTree.length > 0}
          allCollapsed={allCollapsed}
          onToggleAllCollapsed={toggleAllCollapsed}
        />
      ) : (
        <GroupSortControls
          groupBy={selectionGroupBy}
          onGroupByChange={(next) => {
            setSelectionGroupBy(next);
            setActivePresetId(null);
            setCollapsedKeys(new Set());
          }}
          groupFields={SELECTION_GROUP_FIELDS}
          sortBy={selectionSortBy}
          onSortByChange={(next) => {
            setSelectionSortBy(next);
            setActivePresetId(null);
          }}
          sortFields={SELECTION_SORT_FIELDS}
          hasGroups={selectionGroupTree.length > 0}
          allCollapsed={allCollapsed}
          onToggleAllCollapsed={toggleAllCollapsed}
        />
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput compact value={search} onChange={setSearch} placeholder="Search product, finish, PO…" />

        {!scopedJob && (
          <select
            aria-label="Filter by job"
            className="h-8 w-auto max-w-[180px] rounded-md border bg-card px-2.5 text-xs text-foreground"
            value={jobId}
            onChange={(e) => {
              setJobId(e.target.value);
              setProjectId('');
            }}
          >
            <option value="">All jobs</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        )}

        {visibleProjects.length > 0 && (
          <select
            aria-label="Filter by project"
            className="h-8 w-auto max-w-[180px] rounded-md border bg-card px-2.5 text-xs text-foreground"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">All projects</option>
            {visibleProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}

        {tab !== 'orders' && (
          <>
            <select
              aria-label="Filter by area"
              className="h-8 w-auto max-w-[150px] rounded-md border bg-card px-2.5 text-xs text-foreground"
              value={area}
              onChange={(e) => setArea(e.target.value)}
            >
              <option value="">All areas</option>
              {areas.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by trade"
              className="h-8 w-auto max-w-[150px] rounded-md border bg-card px-2.5 text-xs text-foreground"
              value={trade}
              onChange={(e) => setTrade(e.target.value)}
            >
              <option value="">All trades</option>
              {trades.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by ordered by"
              className="h-8 w-auto max-w-[150px] rounded-md border bg-card px-2.5 text-xs text-foreground"
              value={orderedBy}
              onChange={(e) => setOrderedBy(e.target.value)}
            >
              <option value="">Ordered by: All</option>
              {ORDERED_BY_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </>
        )}

        <select
          aria-label="Filter by status"
          className="h-8 w-auto max-w-[160px] rounded-md border bg-card px-2.5 text-xs text-foreground"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {(tab === 'orders' ? ORDER_STATUSES : SELECTION_STATUSES).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        {supplierOptions.length > 0 && (
          <select
            aria-label="Filter by supplier"
            className="h-8 w-auto max-w-[170px] rounded-md border bg-card px-2.5 text-xs text-foreground"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
          >
            <option value="">All suppliers</option>
            {supplierOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}

        {hasFilters && (
          <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={clearFilters}>
            <X className="size-3.5" /> Clear
          </Button>
        )}
      </div>

      {/* Bulk action bar for Selections / At Risk */}
      {tab !== 'orders' && selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-primary/10 px-4 py-2.5 text-sm">
          <span className="font-medium text-foreground">
            {selectedIds.length} selection{selectedIds.length === 1 ? '' : 's'} selected
          </span>
          <Button size="sm" onClick={handleBulkCreateOrder}>
            <PackagePlus className="size-4" /> Create Order from selected
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelectedIds([])}>
            Clear selection
          </Button>
        </div>
      )}

      {/* Selections / At Risk Table (distinct cards when grouped, single table when flat) */}
      {tab !== 'orders' ? (
        displayedSelections.length === 0 ? (
          <Card className="overflow-hidden py-0">
            <div className="px-6 py-10 text-center text-sm text-muted-foreground">
              {tab === 'at-risk'
                ? 'No at-risk selections match the current filters.'
                : 'No selections found. Add a selection to start tracking fixtures and materials.'}
            </div>
          </Card>
        ) : selectionGroupTree.length > 0 ? (
          <div className="flex flex-col gap-4">
            {selectionGroupTree.map((node) => renderSelectionGroupCard(node))}
          </div>
        ) : (
          <Card className="overflow-hidden py-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b bg-muted/40 text-xs font-medium text-muted-foreground">
                    <th className="w-9 px-3 py-2.5">
                      <input
                        type="checkbox"
                        aria-label="Select all visible selections"
                        checked={allVisibleSelected}
                        onChange={toggleAllVisible}
                      />
                    </th>
                    <th className="px-3 py-2.5">Selection</th>
                    {!scopedJob && <th className="px-3 py-2.5">Job</th>}
                    <th className="px-3 py-2.5">Area / Trade</th>
                    <th className="px-3 py-2.5">Qty</th>
                    <th className="px-3 py-2.5">Supplier</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Ordered by</th>
                    <th className="px-3 py-2.5">Needed / ETA</th>
                    <th className="px-3 py-2.5">Orders</th>
                  </tr>
                </thead>
                <tbody className="divide-y">{displayedSelections.map(renderSelectionRow)}</tbody>
              </table>
            </div>
          </Card>
        )
      ) : filteredOrders.length === 0 ? (
        /* Orders Table */
        <Card className="overflow-hidden py-0">
          <div className="px-6 py-10 text-center text-sm text-muted-foreground">
            No orders match the current filters.
          </div>
        </Card>
      ) : orderGroupTree.length > 0 ? (
        <div className="flex flex-col gap-4">
          {orderGroupTree.map((node) => renderOrderGroupCard(node))}
        </div>
      ) : (
        <Card className="overflow-hidden py-0">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-xs font-medium text-muted-foreground">
                  <th className="px-3 py-2.5">Order</th>
                  {!scopedJob && <th className="px-3 py-2.5">Job</th>}
                  <th className="px-3 py-2.5">Supplier / Contact</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Order Date</th>
                  <th className="px-3 py-2.5">Expected Delivery</th>
                  <th className="px-3 py-2.5 text-right">Items</th>
                  <th className="px-3 py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y">{filteredOrders.map(renderOrderRow)}</tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Modals */}
      {addingSelection && (
        <SelectionModal
          presetJobId={activeJobId || undefined}
          presetProjectId={projectId || undefined}
          onClose={() => setAddingSelection(false)}
          onOpenOrder={(o) => {
            setAddingSelection(false);
            setEditingOrderId(o.id);
          }}
        />
      )}
      {addingOrder && (
        <OrderModal
          presetJobId={activeJobId || undefined}
          presetProjectId={projectId || undefined}
          onClose={() => setAddingOrder(false)}
          onOpenSelection={(s) => {
            setAddingOrder(false);
            setEditingSelectionId(s.id);
          }}
        />
      )}
      {activeSelection && (
        <SelectionModal
          key={activeSelection.id}
          selection={activeSelection}
          onClose={() => setEditingSelectionId(null)}
          onOpenOrder={(o: Order) => {
            setEditingSelectionId(null);
            setEditingOrderId(o.id);
          }}
        />
      )}
      {activeOrder && (
        <OrderModal
          key={activeOrder.id}
          order={activeOrder}
          onClose={() => setEditingOrderId(null)}
          onOpenSelection={(s: Selection) => {
            setEditingOrderId(null);
            setEditingSelectionId(s.id);
          }}
        />
      )}
      {printOpen && (
        <PrintSheetDialog
          filters={{
            jobId: activeJobId || undefined,
            projectId: projectId || undefined,
            area: area || undefined,
            trade: trade || undefined,
            status: status || undefined,
            orderedBy: orderedBy || undefined,
            supplier: supplier || undefined,
            search: search.trim() || undefined,
          }}
          initialTarget={tab === 'orders' ? 'orders' : 'selections'}
          initialSelectionGroupBy={selectionGroupBy}
          initialSelectionSortBy={selectionSortBy}
          initialOrderGroupBy={orderGroupBy}
          initialOrderSortBy={orderSortBy}
          onClose={() => setPrintOpen(false)}
        />
      )}
    </div>
  );
}
