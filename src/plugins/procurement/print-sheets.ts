// Pure data shaping and black-on-white HTML generation for printable physical check-in sheets.
// Zero React or browser imports so unit tests can verify all 5 layouts, custom multi-grouping, defaults, and price-hiding.
import type { Job } from '../../data';
import { fmtDate, money, todayYmd } from '../../model';
import {
  buildLookups,
  DEFAULT_ORDER_SORT,
  DEFAULT_SELECTION_SORT,
  groupOrders,
  groupSelections,
  orderGroupLabel,
  orderSortLabel,
  selectionGroupLabel,
  selectionSortLabel,
  sortOrders,
  sortSelections,
  type GroupNode,
  type OrderGroupField,
  type OrderSortField,
  type SelectionGroupField,
  type SelectionSortField,
  type SortSpec,
} from './grouping';
import {
  contactLabel,
  orderTotal,
  ordersForSelection,
  selectionsForOrder,
  supplierLabel,
} from './rules';
import type { Order, ProcurementDb, Selection } from './types';

export type PrintSheetLayout =
  | 'current-view'
  | 'delivery-checkin'
  | 'area-walkthrough'
  | 'trade-handoff'
  | 'receiving-schedule';

export type PrintOrientation = 'landscape' | 'portrait';
export type ReceivingSortBy = 'expectedDelivery' | 'neededOnSite';

export interface PrintSheetFilters {
  jobId?: string;
  projectId?: string;
  area?: string;
  trade?: string;
  status?: string;
  orderedBy?: string;
  supplier?: string;
  search?: string;
}

export interface PrintSheetOptions {
  layout: PrintSheetLayout;
  filters?: PrintSheetFilters;
  /** OFF by default so field/subcontractor/driver sheets never leak pricing accidentally. */
  includePrices?: boolean;
  /** ON by default for physical check-ins; hides Received and Cancelled records. */
  hideCompleted?: boolean;
  /** Landscape by default for wide receiving tables. */
  orientation?: PrintOrientation;
  /** Sort field for the Incoming Receiving Schedule layout. */
  receivingSortBy?: ReceivingSortBy;
  /** Printed date stamp (yyyy-mm-dd), defaults to today. */
  printedDate?: string;
  /** For 'current-view': whether to print Selections or Orders. */
  target?: 'selections' | 'orders';
  /** For 'current-view': multi-level grouping for Selections (up to 3 levels). */
  selectionGroupBy?: SelectionGroupField[];
  /** For 'current-view': multi-level sort for Selections. */
  selectionSortBy?: SortSpec<SelectionSortField>[];
  /** For 'current-view': multi-level grouping for Orders (up to 3 levels). */
  orderGroupBy?: OrderGroupField[];
  /** For 'current-view': multi-level sort for Orders. */
  orderSortBy?: SortSpec<OrderSortField>[];
  /** For 'current-view': start each top-level group on a new printed page (ideal for tear-off handouts). */
  pageBreakTopGroup?: boolean;
  /** Optional project name lookup for grouping by Project. */
  projects?: readonly { id: string; name: string }[];
}

export interface ResolvedPrintSheetOptions {
  layout: PrintSheetLayout;
  filters: PrintSheetFilters;
  includePrices: boolean;
  hideCompleted: boolean;
  orientation: PrintOrientation;
  receivingSortBy: ReceivingSortBy;
  printedDate: string;
  target: 'selections' | 'orders';
  selectionGroupBy: SelectionGroupField[];
  selectionSortBy: SortSpec<SelectionSortField>[];
  orderGroupBy: OrderGroupField[];
  orderSortBy: SortSpec<OrderSortField>[];
  pageBreakTopGroup: boolean;
  projects: readonly { id: string; name: string }[];
}

export const PRINT_SHEET_LAYOUTS: {
  id: PrintSheetLayout;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    id: 'current-view',
    label: 'Current View (Custom Groups & Sort)',
    shortLabel: 'Current View',
    description: 'Mirrors your multi-level grouping and sort order, with optional page breaks per top group.',
  },
  {
    id: 'delivery-checkin',
    label: 'Delivery / Receiving Check-In',
    shortLabel: 'Delivery Check-In',
    description: 'Grouped by Order / Supplier with Qty Rec’d, storage write-in, and receiving sign-off footer.',
  },
  {
    id: 'area-walkthrough',
    label: 'Jobsite Room / Area Walk-Through',
    shortLabel: 'Area Walk-Through',
    description: 'Grouped by Room / Area for pre-rough-in or trim walk-throughs with staged location notes.',
  },
  {
    id: 'trade-handoff',
    label: 'Trade / Subcontractor Handoff',
    shortLabel: 'Trade Handoff',
    description: 'Grouped by Trade to hand directly to a subcontractor on rough-in or trim day.',
  },
  {
    id: 'receiving-schedule',
    label: 'Incoming Receiving Schedule',
    shortLabel: 'Receiving Schedule',
    description: 'Sorted by Expected Delivery or Needed on Site across one job or all active jobs.',
  },
];

export const DEFAULT_PRINT_SHEET_OPTIONS: Omit<
  ResolvedPrintSheetOptions,
  | 'layout'
  | 'filters'
  | 'printedDate'
  | 'target'
  | 'selectionGroupBy'
  | 'selectionSortBy'
  | 'orderGroupBy'
  | 'orderSortBy'
  | 'projects'
> = {
  includePrices: false,
  hideCompleted: true,
  orientation: 'landscape',
  receivingSortBy: 'expectedDelivery',
  pageBreakTopGroup: false,
};

export function resolvePrintOptions(opts: PrintSheetOptions): ResolvedPrintSheetOptions {
  return {
    layout: opts.layout,
    filters: opts.filters ?? {},
    includePrices: opts.includePrices ?? false,
    hideCompleted: opts.hideCompleted ?? true,
    orientation: opts.orientation ?? 'landscape',
    receivingSortBy: opts.receivingSortBy ?? 'expectedDelivery',
    printedDate: opts.printedDate ?? todayYmd(),
    target: opts.target ?? 'selections',
    selectionGroupBy: opts.selectionGroupBy ?? [],
    selectionSortBy: opts.selectionSortBy?.length ? opts.selectionSortBy : DEFAULT_SELECTION_SORT,
    orderGroupBy: opts.orderGroupBy ?? [],
    orderSortBy: opts.orderSortBy?.length ? opts.orderSortBy : DEFAULT_ORDER_SORT,
    pageBreakTopGroup: opts.pageBreakTopGroup ?? false,
    projects: opts.projects ?? [],
  };
}

export interface DeliveryCheckinGroup {
  key: string;
  order?: Order;
  job?: Job;
  supplier: string;
  contact: string;
  selections: Selection[];
}

export interface KeyedSelectionGroup {
  key: string;
  label: string;
  selections: Selection[];
}

export interface ReceivingScheduleRow {
  selection: Selection;
  job?: Job;
  supplier: string;
  orderNumbers: string;
  primaryOrder?: Order;
}

export interface BuiltPrintSheetData {
  options: ResolvedPrintSheetOptions;
  job?: Job;
  deliveryGroups: DeliveryCheckinGroup[];
  areaGroups: KeyedSelectionGroup[];
  tradeGroups: KeyedSelectionGroup[];
  receivingRows: ReceivingScheduleRow[];
  /** Custom multi-grouped tree for 'current-view' (selections). */
  customSelectionGroups: GroupNode<Selection>[];
  /** Flat sorted selections for 'current-view' when selectionGroupBy is empty. */
  customSelectionsFlat: Selection[];
  /** Custom multi-grouped tree for 'current-view' (orders). */
  customOrderGroups: GroupNode<Order>[];
  /** Flat sorted orders for 'current-view' when orderGroupBy is empty. */
  customOrdersFlat: Order[];
  itemCount: number;
  groupCount: number;
}

const INCOMING_SELECTION_STATUSES = new Set(['Ordered', 'Partially received']);
const INCOMING_ORDER_STATUSES = new Set(['Ordered', 'Shipped', 'Partially received']);
const CLOSED_SELECTION_STATUSES = new Set(['Received', 'Cancelled']);
const CLOSED_ORDER_STATUSES = new Set(['Received', 'Cancelled', 'Not selected']);

function matchesSelectionFilters(db: ProcurementDb, s: Selection, f: PrintSheetFilters): boolean {
  if (f.jobId && s.jobId !== f.jobId) return false;
  if (f.projectId && s.projectId !== f.projectId) return false;
  if (f.area && s.area !== f.area) return false;
  if (f.trade && s.trade !== f.trade) return false;
  if (f.status && s.orderStatus !== f.status) return false;
  if (f.orderedBy && s.orderedBy !== f.orderedBy) return false;
  if (f.supplier && supplierLabel(db, s) !== f.supplier) return false;
  const q = f.search?.trim().toLowerCase() ?? '';
  if (q) {
    const hay = `${s.title} ${s.product} ${s.finish} ${s.area} ${s.trade} ${supplierLabel(db, s)} ${s.notes}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function matchesOrderFilters(db: ProcurementDb, o: Order, f: PrintSheetFilters, matchStatus = false): boolean {
  if (f.jobId && o.jobId !== f.jobId) return false;
  if (f.projectId && o.projectId !== f.projectId) return false;
  if (matchStatus && f.status && o.status !== f.status) return false;
  if (f.supplier && supplierLabel(db, o) !== f.supplier) return false;
  const q = f.search?.trim().toLowerCase() ?? '';
  if (q) {
    const hay = `${o.title} ${o.orderNumber} ${o.quoteNumber} ${supplierLabel(db, o)} ${contactLabel(db, o)} ${o.notes}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function buildPrintSheetData(db: ProcurementDb, rawOpts: PrintSheetOptions): BuiltPrintSheetData {
  const options = resolvePrintOptions(rawOpts);
  const { filters, hideCompleted, layout, receivingSortBy, target, printedDate } = options;
  const jobById = new Map(db.jobs.map((j) => [j.id, j]));
  const scopedJob = filters.jobId ? jobById.get(filters.jobId) : undefined;
  const lookups = buildLookups(db, options.projects);

  // Base filtered selections
  let selections = db.selections.filter((s) => matchesSelectionFilters(db, s, filters));
  if (hideCompleted) {
    selections = selections.filter((s) => !CLOSED_SELECTION_STATUSES.has(s.orderStatus));
  }

  // Base filtered orders (for Delivery Check-In and Current View Orders)
  const candidateOrders = db.orders
    .filter((o) => matchesOrderFilters(db, o, filters, layout === 'current-view' && target === 'orders'))
    .filter((o) => (!hideCompleted ? true : !CLOSED_ORDER_STATUSES.has(o.status)))
    .sort((a, b) =>
      (a.expectedDelivery || '9999').localeCompare(b.expectedDelivery || '9999') ||
      supplierLabel(db, a).localeCompare(supplierLabel(db, b)) ||
      a.title.localeCompare(b.title),
    );

  // 1. Delivery / Receiving Check-In (grouped by Order, then unlinked by Supplier)
  const deliveryGroups: DeliveryCheckinGroup[] = [];
  const usedSelectionIds = new Set<string>();
  const allowedSelSet = new Set(selections.map((s) => s.id));
  for (const order of candidateOrders) {
    const linked = selectionsForOrder(db, order.id).filter((s) => allowedSelSet.has(s.id));
    if (linked.length === 0 && (filters.area || filters.trade || filters.orderedBy || filters.status)) {
      continue;
    }
    for (const s of linked) usedSelectionIds.add(s.id);
    deliveryGroups.push({
      key: `order:${order.id}`,
      order,
      job: order.jobId ? jobById.get(order.jobId) : scopedJob,
      supplier: supplierLabel(db, order) || 'Supplier not set',
      contact: contactLabel(db, order),
      selections: linked,
    });
  }

  const unlinked = selections.filter((s) => !usedSelectionIds.has(s.id));
  const bySup = new Map<string, Selection[]>();
  for (const s of unlinked) {
    const sup = supplierLabel(db, s) || 'Unassigned Supplier';
    const list = bySup.get(sup) ?? [];
    list.push(s);
    bySup.set(sup, list);
  }
  for (const [sup, list] of [...bySup.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    deliveryGroups.push({
      key: `supplier:${sup}`,
      job: list[0]?.jobId ? jobById.get(list[0].jobId) : scopedJob,
      supplier: sup,
      contact: '',
      selections: list.sort((a, b) => a.area.localeCompare(b.area) || a.title.localeCompare(b.title)),
    });
  }

  // 2. Jobsite Room / Area Walk-Through
  const areaMap = new Map<string, Selection[]>();
  for (const s of selections) {
    const key = s.area.trim() || 'Unspecified Area';
    const list = areaMap.get(key) ?? [];
    list.push(s);
    areaMap.set(key, list);
  }
  const areaGroups: KeyedSelectionGroup[] = [...areaMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, list]) => ({
      key: `area:${label}`,
      label,
      selections: list.sort((a, b) => a.trade.localeCompare(b.trade) || a.title.localeCompare(b.title)),
    }));

  // 3. Trade / Subcontractor Handoff
  const tradeMap = new Map<string, Selection[]>();
  for (const s of selections) {
    const key = s.trade.trim() || 'Other';
    const list = tradeMap.get(key) ?? [];
    list.push(s);
    tradeMap.set(key, list);
  }
  const tradeGroups: KeyedSelectionGroup[] = [...tradeMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, list]) => ({
      key: `trade:${label}`,
      label,
      selections: list.sort((a, b) => a.area.localeCompare(b.area) || a.title.localeCompare(b.title)),
    }));

  // 4. Incoming Receiving Schedule
  const incomingSelections = filters.status
    ? selections
    : selections.filter((s) => {
        if (INCOMING_SELECTION_STATUSES.has(s.orderStatus)) return true;
        const linkedOrders = ordersForSelection(db, s);
        return linkedOrders.some((o) => INCOMING_ORDER_STATUSES.has(o.status));
      });

  const receivingRows: ReceivingScheduleRow[] = incomingSelections
    .map((s) => {
      const linked = ordersForSelection(db, s);
      const primaryOrder = linked[0];
      const orderNums = linked
        .map((o) => o.orderNumber || o.quoteNumber || o.title)
        .filter(Boolean)
        .join(', ');
      return {
        selection: s,
        job: s.jobId ? jobById.get(s.jobId) : undefined,
        supplier: supplierLabel(db, s) || (primaryOrder ? supplierLabel(db, primaryOrder) : ''),
        orderNumbers: orderNums,
        primaryOrder,
      };
    })
    .sort((a, b) => {
      const dateOf = (r: ReceivingScheduleRow) =>
        receivingSortBy === 'neededOnSite'
          ? r.selection.neededOnSite || '9999-99-99'
          : r.selection.expectedDelivery || r.primaryOrder?.expectedDelivery || '9999-99-99';
      return dateOf(a).localeCompare(dateOf(b)) || a.selection.title.localeCompare(b.selection.title);
    });

  // 5. Current View (custom multi-level grouping + multi-level sorting)
  const customSelectionGroups =
    options.selectionGroupBy.length > 0
      ? groupSelections(db, selections, options.selectionGroupBy, options.selectionSortBy, lookups, printedDate)
      : [];
  const customSelectionsFlat =
    options.selectionGroupBy.length === 0
      ? sortSelections(db, selections, options.selectionSortBy, lookups, printedDate)
      : [];

  const customOrderGroups =
    options.orderGroupBy.length > 0
      ? groupOrders(db, candidateOrders, options.orderGroupBy, options.orderSortBy, lookups)
      : [];
  const customOrdersFlat =
    options.orderGroupBy.length === 0 ? sortOrders(db, candidateOrders, options.orderSortBy, lookups) : [];

  let itemCount = 0;
  let groupCount = 0;
  if (layout === 'current-view') {
    if (target === 'orders') {
      itemCount = candidateOrders.length;
      groupCount = customOrderGroups.length || (candidateOrders.length > 0 ? 1 : 0);
    } else {
      itemCount = selections.length;
      groupCount = customSelectionGroups.length || (selections.length > 0 ? 1 : 0);
    }
  } else if (layout === 'delivery-checkin') {
    groupCount = deliveryGroups.length;
    itemCount = deliveryGroups.reduce((sum, g) => sum + g.selections.length, 0);
  } else if (layout === 'area-walkthrough') {
    groupCount = areaGroups.length;
    itemCount = areaGroups.reduce((sum, g) => sum + g.selections.length, 0);
  } else if (layout === 'trade-handoff') {
    groupCount = tradeGroups.length;
    itemCount = tradeGroups.reduce((sum, g) => sum + g.selections.length, 0);
  } else {
    groupCount = 1;
    itemCount = receivingRows.length;
  }

  return {
    options,
    job: scopedJob,
    deliveryGroups,
    areaGroups,
    tradeGroups,
    receivingRows,
    customSelectionGroups,
    customSelectionsFlat,
    customOrderGroups,
    customOrdersFlat,
    itemCount,
    groupCount,
  };
}

function esc(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtQty(s: Selection): string {
  if (s.quantity === undefined) return '—';
  return `${s.quantity}${s.unit ? ` ${s.unit}` : ''}`;
}

function fmtPrice(n: number | undefined): string {
  return n !== undefined ? money(n, true) : '—';
}

function renderFilterSummary(data: BuiltPrintSheetData): string {
  const parts: string[] = [];
  const f = data.options.filters;
  if (data.job) parts.push(`Job: ${data.job.name}`);
  else parts.push('Scope: All Jobs');
  if (f.area) parts.push(`Area: ${f.area}`);
  if (f.trade) parts.push(`Trade: ${f.trade}`);
  if (f.supplier) parts.push(`Supplier: ${f.supplier}`);
  if (f.status) parts.push(`Status: ${f.status}`);
  if (f.orderedBy) parts.push(`Ordered by: ${f.orderedBy}`);
  if (data.options.hideCompleted) parts.push('Hiding Received & Cancelled');
  return parts.join(' · ');
}

function renderCustomSelectionTable(
  db: ProcurementDb,
  items: Selection[],
  showJobCol: boolean,
  includePrices: boolean,
): string {
  const jobById = new Map(db.jobs.map((j) => [j.id, j.name]));
  const rows = items
    .map((s) => {
      const desc = [s.product, s.finish].filter(Boolean).join(' · ');
      const dates = [
        s.neededOnSite ? `Need ${fmtDate(s.neededOnSite)}` : '',
        s.expectedDelivery ? `ETA ${fmtDate(s.expectedDelivery)}` : '',
      ]
        .filter(Boolean)
        .join(' / ');
      const sup = supplierLabel(db, s);
      return `<tr>
        <td class="col-chk"><span class="chk-box"></span></td>
        <td>
          <div class="item-title">${esc(s.title)}</div>
          ${desc ? `<div class="item-sub">${esc(desc)}</div>` : ''}
        </td>
        ${showJobCol ? `<td class="nowrap">${esc(s.jobId ? jobById.get(s.jobId) ?? '—' : '—')}</td>` : ''}
        <td class="nowrap">${esc([s.area, s.trade].filter(Boolean).join(' / ') || '—')}</td>
        <td class="nowrap num">${esc(fmtQty(s))}</td>
        <td class="nowrap">${esc(sup || '—')}</td>
        <td class="nowrap">${esc(s.orderStatus)}</td>
        <td class="nowrap">${esc(dates || '—')}</td>
        ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(s.referencePrice))}</td>` : ''}
        <td class="write-cell">
          ${s.notes ? `<div class="prefill-note">${esc(s.notes)}</div>` : ''}
          <div class="write-line"></div>
        </td>
      </tr>`;
    })
    .join('');

  return `<table class="check-table">
    <thead>
      <tr>
        <th class="col-chk">&#9744;</th>
        <th>Selection / Product &amp; Finish</th>
        ${showJobCol ? '<th>Job</th>' : ''}
        <th>Area / Trade</th>
        <th class="num">Qty</th>
        <th>Supplier</th>
        <th>Status</th>
        <th>Needed / ETA</th>
        ${includePrices ? '<th class="num">Ref. Price</th>' : ''}
        <th style="width:22%">Check-In / Notes</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderCustomOrderTable(
  db: ProcurementDb,
  items: Order[],
  showJobCol: boolean,
  includePrices: boolean,
): string {
  const jobById = new Map(db.jobs.map((j) => [j.id, j.name]));
  const rows = items
    .map((o) => {
      const sup = supplierLabel(db, o);
      const rep = contactLabel(db, o);
      const linkedCount = selectionsForOrder(db, o.id).length;
      const tot = orderTotal(o);
      return `<tr>
        <td class="col-chk"><span class="chk-box"></span></td>
        <td>
          <div class="item-title">${esc(o.title)}</div>
          ${o.orderNumber || o.quoteNumber ? `<div class="item-sub">${esc([o.orderNumber ? `PO ${o.orderNumber}` : '', o.quoteNumber ? `Quote ${o.quoteNumber}` : ''].filter(Boolean).join(' · '))}</div>` : ''}
        </td>
        ${showJobCol ? `<td class="nowrap">${esc(o.jobId ? jobById.get(o.jobId) ?? '—' : '—')}</td>` : ''}
        <td>
          <div>${esc(sup || '—')}</div>
          ${rep ? `<div class="item-sub">${esc(rep)}</div>` : ''}
        </td>
        <td class="nowrap">${esc(o.status)}</td>
        <td class="nowrap">${esc(o.orderDate ? fmtDate(o.orderDate) : '—')}</td>
        <td class="nowrap">${esc(o.expectedDelivery ? fmtDate(o.expectedDelivery) : '—')}</td>
        <td class="nowrap num">${linkedCount}</td>
        ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(tot))}</td>` : ''}
        <td class="write-cell">
          ${o.notes ? `<div class="prefill-note">${esc(o.notes)}</div>` : ''}
          <div class="write-line"></div>
        </td>
      </tr>`;
    })
    .join('');

  return `<table class="check-table">
    <thead>
      <tr>
        <th class="col-chk">&#9744;</th>
        <th>Order / PO &amp; Quote #</th>
        ${showJobCol ? '<th>Job</th>' : ''}
        <th>Supplier / Contact</th>
        <th>Status</th>
        <th>Order Date</th>
        <th>Expected Delivery</th>
        <th class="num">Items</th>
        ${includePrices ? '<th class="num">Total</th>' : ''}
        <th style="width:22%">Receiving / Notes</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderCustomSelectionNode(
  db: ProcurementDb,
  node: GroupNode<Selection>,
  index: number,
  showJobCol: boolean,
  includePrices: boolean,
  pageBreakTopGroup: boolean,
): string {
  const breakCls = node.depth === 0 && pageBreakTopGroup && index > 0 ? ' group-break' : '';
  const tag = node.depth === 0 ? 'h2' : node.depth === 1 ? 'h3' : 'h4';
  const headingCls = node.depth === 0 ? 'group-heading' : node.depth === 1 ? 'sub-group-heading' : 'deep-group-heading';
  const riskMeta = node.atRiskCount > 0 ? ` · ${node.atRiskCount} at risk` : '';
  const body =
    node.children.length > 0
      ? node.children
          .map((child, ci) => renderCustomSelectionNode(db, child, ci, showJobCol, includePrices, false))
          .join('')
      : renderCustomSelectionTable(db, node.items, showJobCol, includePrices);

  return `<section class="sub-group${breakCls}">
    <${tag} class="${headingCls}">${esc(node.label)} <span class="group-count">(${node.count}${esc(riskMeta)})</span></${tag}>
    ${body}
  </section>`;
}

function renderCustomOrderNode(
  db: ProcurementDb,
  node: GroupNode<Order>,
  index: number,
  showJobCol: boolean,
  includePrices: boolean,
  pageBreakTopGroup: boolean,
): string {
  const breakCls = node.depth === 0 && pageBreakTopGroup && index > 0 ? ' group-break' : '';
  const tag = node.depth === 0 ? 'h2' : node.depth === 1 ? 'h3' : 'h4';
  const headingCls = node.depth === 0 ? 'group-heading' : node.depth === 1 ? 'sub-group-heading' : 'deep-group-heading';
  const totalMeta = includePrices && node.totalAmount > 0 ? ` · ${money(node.totalAmount, true)}` : '';
  const body =
    node.children.length > 0
      ? node.children
          .map((child, ci) => renderCustomOrderNode(db, child, ci, showJobCol, includePrices, false))
          .join('')
      : renderCustomOrderTable(db, node.items, showJobCol, includePrices);

  return `<section class="sub-group${breakCls}">
    <${tag} class="${headingCls}">${esc(node.label)} <span class="group-count">(${node.count}${esc(totalMeta)})</span></${tag}>
    ${body}
  </section>`;
}

function renderCurrentView(db: ProcurementDb, data: BuiltPrintSheetData, companyName: string): string {
  const { includePrices, printedDate, target, selectionGroupBy, selectionSortBy, orderGroupBy, orderSortBy, pageBreakTopGroup } =
    data.options;
  const isOrders = target === 'orders';
  const showJobCol = !data.job;

  const groupDesc = isOrders
    ? orderGroupBy.length > 0
      ? `Grouped by ${orderGroupBy.map(orderGroupLabel).join(' → ')}`
      : 'Ungrouped'
    : selectionGroupBy.length > 0
      ? `Grouped by ${selectionGroupBy.map(selectionGroupLabel).join(' → ')}`
      : 'Ungrouped';

  const sortDesc = isOrders
    ? `Sorted by ${orderSortBy.map((s) => `${orderSortLabel(s.field)} ${s.dir === 'asc' ? '↑' : '↓'}`).join(', ')}`
    : `Sorted by ${selectionSortBy.map((s) => `${selectionSortLabel(s.field)} ${s.dir === 'asc' ? '↑' : '↓'}`).join(', ')}`;

  const titleSubject = isOrders ? 'Orders' : 'Selections';
  const header = `<header class="sheet-header">
    <div>
      <div class="company-kicker">${esc(companyName)} · Procurement ${esc(titleSubject)} Sheet</div>
      <h1 class="sheet-title">${esc(data.job ? `${data.job.name} — ${titleSubject}` : `Procurement ${titleSubject}`)}</h1>
      <div class="sub-line">${esc(groupDesc)} · ${esc(sortDesc)}</div>
      <div class="sub-line">${esc(data.job?.address ? `${data.job.address} · ` : '')}${esc(renderFilterSummary(data))}</div>
    </div>
    <div class="printed-meta">Printed ${esc(fmtDate(printedDate))}</div>
  </header>`;

  if (isOrders) {
    if (data.itemCount === 0) return `${header}<p class="empty-msg">No orders match the selected filters.</p>`;
    if (data.customOrderGroups.length > 0) {
      return `${header}${data.customOrderGroups
        .map((n, i) => renderCustomOrderNode(db, n, i, showJobCol, includePrices, pageBreakTopGroup))
        .join('')}`;
    }
    return `${header}${renderCustomOrderTable(db, data.customOrdersFlat, showJobCol, includePrices)}`;
  }

  if (data.itemCount === 0) return `${header}<p class="empty-msg">No selections match the selected filters.</p>`;
  if (data.customSelectionGroups.length > 0) {
    return `${header}${data.customSelectionGroups
      .map((n, i) => renderCustomSelectionNode(db, n, i, showJobCol, includePrices, pageBreakTopGroup))
      .join('')}`;
  }
  return `${header}${renderCustomSelectionTable(db, data.customSelectionsFlat, showJobCol, includePrices)}`;
}

function renderDeliveryCheckin(data: BuiltPrintSheetData, companyName: string): string {
  const { includePrices, printedDate } = data.options;
  if (data.deliveryGroups.length === 0) {
    return `<p class="empty-msg">No open orders or selections match the selected filters.</p>`;
  }

  return data.deliveryGroups
    .map((g, idx) => {
      const o = g.order;
      const tot = o ? orderTotal(o) : undefined;
      const rows = g.selections
        .map((s) => {
          const desc = [s.product, s.finish].filter(Boolean).join(' · ');
          return `<tr>
            <td class="col-chk"><span class="chk-box"></span></td>
            <td>
              <div class="item-title">${esc(s.title)}</div>
              ${desc ? `<div class="item-sub">${esc(desc)}</div>` : ''}
            </td>
            <td class="nowrap">${esc(s.area || '—')}</td>
            <td class="nowrap num">${esc(fmtQty(s))}</td>
            ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(s.referencePrice))}</td>` : ''}
            <td class="write-cell"><div class="write-box"></div></td>
            <td class="write-cell"><div class="write-line"></div></td>
          </tr>`;
        })
        .join('');

      const emptyOrderRow =
        g.selections.length === 0
          ? `<tr><td colspan="${includePrices ? 7 : 6}" class="muted">No linked selections listed on this order. Verify against packing slip.</td></tr>`
          : '';

      return `<section class="sheet-group ${idx > 0 ? 'group-break' : ''}">
        <header class="sheet-header">
          <div>
            <div class="company-kicker">${esc(companyName)} · Delivery / Receiving Check-In</div>
            <h1 class="sheet-title">${esc(o ? o.title : g.supplier)}</h1>
          </div>
          <div class="printed-meta">Printed ${esc(fmtDate(printedDate))}</div>
        </header>

        <div class="meta-grid">
          <div><span class="meta-lbl">Job:</span> <strong>${esc(g.job?.name || '—')}</strong>${g.job?.address ? ` — ${esc(g.job.address)}` : ''}</div>
          <div><span class="meta-lbl">Supplier:</span> <strong>${esc(g.supplier)}</strong>${g.contact ? ` (${esc(g.contact)})` : ''}</div>
          <div><span class="meta-lbl">Order / PO #:</span> ${esc(o?.orderNumber || '—')}</div>
          <div><span class="meta-lbl">Quote #:</span> ${esc(o?.quoteNumber || '—')}</div>
          <div><span class="meta-lbl">Order Date:</span> ${esc(o?.orderDate ? fmtDate(o.orderDate) : '—')}</div>
          <div><span class="meta-lbl">Expected Delivery:</span> ${esc(o?.expectedDelivery ? fmtDate(o.expectedDelivery) : '—')}</div>
          ${includePrices && tot !== undefined ? `<div><span class="meta-lbl">Order Total:</span> <strong>${esc(money(tot, true))}</strong></div>` : ''}
        </div>

        ${o?.notes ? `<div class="note-strip"><strong>Order Notes:</strong> ${esc(o.notes)}</div>` : ''}

        <table class="check-table">
          <thead>
            <tr>
              <th class="col-chk">&#9744;</th>
              <th>Item / Product &amp; Finish</th>
              <th>Area</th>
              <th class="num">Qty Ordered</th>
              ${includePrices ? '<th class="num">Ref. Price</th>' : ''}
              <th style="width:92px">Qty Rec&rsquo;d</th>
              <th style="width:28%">Condition / Storage Location</th>
            </tr>
          </thead>
          <tbody>${rows || emptyOrderRow}</tbody>
        </table>

        <footer class="signoff-footer">
          <div class="signoff-row">
            <div class="signoff-field wide"><span>Received by (signature)</span><div class="sig-line"></div></div>
            <div class="signoff-field"><span>Date</span><div class="sig-line"></div></div>
            <div class="signoff-field"><span>Packing slip #</span><div class="sig-line"></div></div>
          </div>
          <div class="signoff-notes">
            <span>Shortages / Damage notes</span>
            <div class="sig-line"></div>
            <div class="sig-line"></div>
          </div>
        </footer>
      </section>`;
    })
    .join('');
}

function renderAreaWalkthrough(data: BuiltPrintSheetData, companyName: string): string {
  const { includePrices, printedDate } = data.options;
  const header = `<header class="sheet-header">
    <div>
      <div class="company-kicker">${esc(companyName)} · Jobsite Room / Area Walk-Through</div>
      <h1 class="sheet-title">${esc(data.job ? `${data.job.name} — Area Walk-Through` : 'Jobsite Area Walk-Through')}</h1>
      <div class="sub-line">${esc(data.job?.address ? `${data.job.address} · ` : '')}${esc(renderFilterSummary(data))}</div>
    </div>
    <div class="printed-meta">Printed ${esc(fmtDate(printedDate))}</div>
  </header>`;

  if (data.areaGroups.length === 0) {
    return `${header}<p class="empty-msg">No selections match the selected filters.</p>`;
  }

  const sections = data.areaGroups
    .map((g) => {
      const rows = g.selections
        .map((s) => {
          const desc = [s.product, s.finish].filter(Boolean).join(' · ');
          const dates = [
            s.neededOnSite ? `Need ${fmtDate(s.neededOnSite)}` : '',
            s.expectedDelivery ? `ETA ${fmtDate(s.expectedDelivery)}` : '',
          ]
            .filter(Boolean)
            .join(' / ');
          return `<tr>
            <td class="col-chk"><span class="chk-box"></span></td>
            <td>
              <div class="item-title">${esc(s.title)}</div>
              ${desc ? `<div class="item-sub">${esc(desc)}</div>` : ''}
            </td>
            <td class="nowrap">${esc(s.trade || '—')}</td>
            <td class="nowrap num">${esc(fmtQty(s))}</td>
            <td class="nowrap">${esc(s.orderStatus)}</td>
            <td class="nowrap">${esc(s.orderedBy)}</td>
            <td class="nowrap">${esc(dates || '—')}</td>
            ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(s.referencePrice))}</td>` : ''}
            <td class="write-cell">
              ${s.notes ? `<div class="prefill-note">${esc(s.notes)}</div>` : ''}
              <div class="write-line"></div>
            </td>
          </tr>`;
        })
        .join('');

      return `<section class="sub-group">
        <h2 class="group-heading">${esc(g.label)} <span class="group-count">(${g.selections.length})</span></h2>
        <table class="check-table">
          <thead>
            <tr>
              <th class="col-chk">&#9744; On site</th>
              <th>Product &amp; Finish</th>
              <th>Trade</th>
              <th class="num">Qty</th>
              <th>Status</th>
              <th>Ordered By</th>
              <th>Needed / ETA</th>
              ${includePrices ? '<th class="num">Ref. Price</th>' : ''}
              <th style="width:24%">Staged Location / Notes</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </section>`;
    })
    .join('');

  return `${header}${sections}`;
}

function renderTradeHandoff(data: BuiltPrintSheetData, companyName: string): string {
  const { includePrices, printedDate } = data.options;
  const header = `<header class="sheet-header">
    <div>
      <div class="company-kicker">${esc(companyName)} · Trade / Subcontractor Handoff</div>
      <h1 class="sheet-title">${esc(data.job ? `${data.job.name} — Trade Handoff` : 'Trade / Subcontractor Handoff')}</h1>
      <div class="sub-line">${esc(data.job?.address ? `${data.job.address} · ` : '')}${esc(renderFilterSummary(data))}</div>
    </div>
    <div class="printed-meta">Printed ${esc(fmtDate(printedDate))}</div>
  </header>`;

  if (data.tradeGroups.length === 0) {
    return `${header}<p class="empty-msg">No selections match the selected filters.</p>`;
  }

  const sections = data.tradeGroups
    .map((g) => {
      const rows = g.selections
        .map((s) => `<tr>
          <td>
            <div class="item-title">${esc(s.title)}</div>
            ${s.product ? `<div class="item-sub">${esc(s.product)}</div>` : ''}
          </td>
          <td class="nowrap">${esc(s.finish || '—')}</td>
          <td class="nowrap">${esc(s.area || '—')}</td>
          <td class="nowrap num">${esc(fmtQty(s))}</td>
          <td class="nowrap">${esc(s.orderStatus)}</td>
          ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(s.referencePrice))}</td>` : ''}
          <td class="col-chk"><span class="chk-box"></span></td>
          <td class="write-cell">
            ${s.notes ? `<div class="prefill-note">${esc(s.notes)}</div>` : ''}
            <div class="write-line"></div>
          </td>
        </tr>`)
        .join('');

      return `<section class="sub-group">
        <h2 class="group-heading">${esc(g.label)} <span class="group-count">(${g.selections.length})</span></h2>
        <table class="check-table">
          <thead>
            <tr>
              <th>Product / Model #</th>
              <th>Finish</th>
              <th>Area</th>
              <th class="num">Qty</th>
              <th>Status</th>
              ${includePrices ? '<th class="num">Ref. Price</th>' : ''}
              <th class="col-chk">&#9744; Verified</th>
              <th style="width:26%">Spec Notes</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </section>`;
    })
    .join('');

  return `${header}${sections}`;
}

function renderReceivingSchedule(data: BuiltPrintSheetData, companyName: string): string {
  const { includePrices, printedDate, receivingSortBy } = data.options;
  const showJobCol = !data.job;
  const sortLabel = receivingSortBy === 'neededOnSite' ? 'Needed on Site' : 'Expected Delivery';

  const header = `<header class="sheet-header">
    <div>
      <div class="company-kicker">${esc(companyName)} · Incoming Receiving Schedule</div>
      <h1 class="sheet-title">${esc(data.job ? `${data.job.name} — Incoming Receiving` : 'Incoming Receiving Schedule — All Active Jobs')}</h1>
      <div class="sub-line">Sorted by ${esc(sortLabel)} · ${esc(renderFilterSummary(data))}</div>
    </div>
    <div class="printed-meta">Printed ${esc(fmtDate(printedDate))}</div>
  </header>`;

  if (data.receivingRows.length === 0) {
    return `${header}<p class="empty-msg">No incoming Ordered, Shipped, or Partially received items match the current filters.</p>`;
  }

  const rows = data.receivingRows
    .map((r) => {
      const s = r.selection;
      const desc = [s.product, s.finish].filter(Boolean).join(' · ');
      const eta = s.expectedDelivery || r.primaryOrder?.expectedDelivery;
      return `<tr>
        <td class="col-chk"><span class="chk-box"></span></td>
        ${showJobCol ? `<td class="nowrap">${esc(r.job?.name || '—')}</td>` : ''}
        <td>
          <div class="item-title">${esc(s.title)}</div>
          ${desc ? `<div class="item-sub">${esc(desc)}</div>` : ''}
        </td>
        <td>
          <div>${esc(r.supplier || '—')}</div>
          ${r.orderNumbers ? `<div class="item-sub">${esc(r.orderNumbers)}</div>` : ''}
        </td>
        <td class="nowrap num">${esc(fmtQty(s))}</td>
        <td class="nowrap">${esc(s.orderStatus)}</td>
        <td class="nowrap">${esc(eta ? fmtDate(eta) : '—')}</td>
        <td class="nowrap">${esc(s.neededOnSite ? fmtDate(s.neededOnSite) : '—')}</td>
        ${includePrices ? `<td class="nowrap num">${esc(fmtPrice(s.referencePrice))}</td>` : ''}
        <td class="write-cell">
          ${s.notes ? `<div class="prefill-note">${esc(s.notes)}</div>` : ''}
          <div class="write-line"></div>
        </td>
      </tr>`;
    })
    .join('');

  return `${header}
    <table class="check-table">
      <thead>
        <tr>
          <th class="col-chk">&#9744;</th>
          ${showJobCol ? '<th>Job</th>' : ''}
          <th>Item / Product &amp; Finish</th>
          <th>Supplier / Order #</th>
          <th class="num">Qty</th>
          <th>Status</th>
          <th>Expected Delivery</th>
          <th>Needed on Site</th>
          ${includePrices ? '<th class="num">Ref. Price</th>' : ''}
          <th style="width:22%">Received / Notes</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/**
 * Generates a self-contained, strictly black-on-white printable HTML document
 * (never inheriting BuildTrack app dark mode or theme tokens).
 */
export function renderPrintSheetHtml(db: ProcurementDb, rawOpts: PrintSheetOptions): string {
  const data = buildPrintSheetData(db, rawOpts);
  const { layout, orientation } = data.options;
  const companyName = db.companyName || 'BuildTrack';
  const layoutInfo = PRINT_SHEET_LAYOUTS.find((l) => l.id === layout)!;

  let bodyHtml = '';
  if (layout === 'current-view') bodyHtml = renderCurrentView(db, data, companyName);
  else if (layout === 'delivery-checkin') bodyHtml = renderDeliveryCheckin(data, companyName);
  else if (layout === 'area-walkthrough') bodyHtml = renderAreaWalkthrough(data, companyName);
  else if (layout === 'trade-handoff') bodyHtml = renderTradeHandoff(data, companyName);
  else bodyHtml = renderReceivingSchedule(data, companyName);

  const pageSize = orientation === 'portrait' ? 'letter portrait' : 'letter landscape';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(layoutInfo.label)} — ${esc(data.job?.name || companyName)}</title>
<style>
  @page {
    size: ${pageSize};
    margin: 0.4in;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #000000;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 11px;
    line-height: 1.35;
  }
  body {
    padding: 0.4in;
    width: ${orientation === 'portrait' ? '8.5in' : '11in'};
  }
  .sheet-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    border-bottom: 2px solid #000000;
    padding-bottom: 8px;
    margin-bottom: 10px;
  }
  .company-kicker {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #000000;
  }
  .sheet-title {
    margin: 2px 0 0 0;
    font-size: 17px;
    font-weight: 700;
    color: #000000;
  }
  .sub-line {
    margin-top: 3px;
    font-size: 10px;
    color: #222222;
  }
  .printed-meta {
    font-size: 10px;
    white-space: nowrap;
    color: #000000;
    text-align: right;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px 16px;
    border: 1px solid #000000;
    padding: 7px 10px;
    margin-bottom: 10px;
    font-size: 10.5px;
    break-inside: avoid;
  }
  .meta-lbl {
    font-weight: 600;
    color: #222222;
  }
  .note-strip {
    border: 1px solid #555555;
    padding: 5px 8px;
    margin-bottom: 10px;
    font-size: 10px;
    break-inside: avoid;
  }
  .group-break {
    page-break-before: always;
    break-before: page;
    margin-top: 24px;
  }
  .sub-group {
    margin-bottom: 12px;
  }
  .group-heading {
    margin: 14px 0 6px 0;
    font-size: 13px;
    font-weight: 700;
    background: #ededed;
    border: 1px solid #000000;
    border-left: 4px solid #000000;
    padding: 5px 8px;
    break-after: avoid;
    page-break-after: avoid;
  }
  .sub-group-heading {
    margin: 8px 0 4px 0;
    font-size: 11px;
    font-weight: 700;
    background: #f7f7f7;
    border-left: 3px solid #444444;
    border-bottom: 1px solid #999999;
    padding: 3px 8px;
    break-after: avoid;
    page-break-after: avoid;
  }
  .deep-group-heading {
    margin: 6px 0 3px 0;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #222222;
    break-after: avoid;
    page-break-after: avoid;
  }
  .group-count {
    font-weight: 400;
    font-size: 10.5px;
  }
  table.check-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 10px;
  }
  table.check-table thead {
    display: table-header-group;
  }
  table.check-table tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  table.check-table th {
    border: 1px solid #000000;
    background: #f2f2f2;
    color: #000000;
    font-weight: 700;
    font-size: 10px;
    text-align: left;
    padding: 5px 6px;
    vertical-align: bottom;
  }
  table.check-table td {
    border: 1px solid #000000;
    padding: 6px 6px;
    min-height: 30px;
    height: 32px;
    vertical-align: middle;
    color: #000000;
  }
  .col-chk {
    width: 44px;
    text-align: center !important;
    white-space: nowrap;
  }
  .chk-box {
    display: inline-block;
    width: 14px;
    height: 14px;
    border: 1.5px solid #000000;
    background: #ffffff;
    vertical-align: middle;
  }
  .item-title {
    font-weight: 600;
    color: #000000;
  }
  .item-sub {
    font-size: 9.5px;
    color: #333333;
    margin-top: 1px;
  }
  .prefill-note {
    font-size: 9.5px;
    color: #222222;
    margin-bottom: 4px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .num {
    text-align: right !important;
    font-variant-numeric: tabular-nums;
  }
  .write-cell {
    vertical-align: bottom !important;
  }
  .write-box {
    width: 100%;
    height: 20px;
    border: 1px solid #666666;
    background: #ffffff;
  }
  .write-line {
    width: 100%;
    height: 16px;
    border-bottom: 1px solid #666666;
  }
  .signoff-footer {
    margin-top: 14px;
    border: 1.5px solid #000000;
    padding: 10px 12px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .signoff-row {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr;
    gap: 16px;
    margin-bottom: 10px;
  }
  .signoff-field span, .signoff-notes span {
    display: block;
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #000000;
    margin-bottom: 14px;
  }
  .sig-line {
    border-bottom: 1px solid #000000;
    height: 16px;
    margin-bottom: 4px;
  }
  .muted {
    color: #333333;
    font-style: italic;
  }
  .empty-msg {
    padding: 20px 0;
    font-size: 12px;
    color: #222222;
  }
  @media print {
    body {
      width: auto;
      padding: 0;
      background: #ffffff !important;
      color: #000000 !important;
    }
    .group-break {
      margin-top: 0;
    }
  }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}
