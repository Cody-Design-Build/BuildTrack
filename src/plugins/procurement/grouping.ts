// Pure multi-level grouping, workflow-aware multi-sorting, and view presets for Procurement.
// Zero React or browser imports so UI screens, print sheets, and Node unit tests share one engine.
import { todayYmd } from '../../model';
import { isAtRisk, orderTotal, ordersForSelection, supplierLabel } from './rules';
import type { Order, OrderStatus, ProcurementDb, Selection, SelectionStatus } from './types';

export type SelectionGroupField =
  | 'job'
  | 'project'
  | 'area'
  | 'trade'
  | 'supplier'
  | 'status'
  | 'orderedBy'
  | 'order'
  | 'atRisk';

export type OrderGroupField = 'job' | 'project' | 'supplier' | 'status';

export type SelectionSortField =
  | 'neededOnSite'
  | 'expectedDelivery'
  | 'status'
  | 'title'
  | 'area'
  | 'trade'
  | 'supplier'
  | 'orderedBy'
  | 'job'
  | 'atRisk';

export type OrderSortField =
  | 'expectedDelivery'
  | 'orderDate'
  | 'status'
  | 'supplier'
  | 'total'
  | 'title'
  | 'job';

export type SortDir = 'asc' | 'desc';

export interface SortSpec<F extends string> {
  field: F;
  dir: SortDir;
}

export interface GroupNode<T> {
  key: string;
  field: string;
  label: string;
  depth: number;
  items: T[];
  children: GroupNode<T>[];
  /** Total leaf records under this group (recursive). */
  count: number;
  /** Number of At Risk selections under this group (selections only). */
  atRiskCount: number;
  /** Summed order total under this group (orders only). */
  totalAmount: number;
}

export interface ProcurementLookups {
  jobs: Map<string, string>;
  projects: Map<string, string>;
}

export const SELECTION_GROUP_FIELDS: { id: SelectionGroupField; label: string }[] = [
  { id: 'supplier', label: 'Supplier' },
  { id: 'area', label: 'Area' },
  { id: 'trade', label: 'Trade' },
  { id: 'status', label: 'Status' },
  { id: 'job', label: 'Job' },
  { id: 'project', label: 'Project' },
  { id: 'orderedBy', label: 'Ordered by' },
  { id: 'order', label: 'Order / PO' },
  { id: 'atRisk', label: 'At Risk' },
];

export const ORDER_GROUP_FIELDS: { id: OrderGroupField; label: string }[] = [
  { id: 'supplier', label: 'Supplier' },
  { id: 'status', label: 'Status' },
  { id: 'job', label: 'Job' },
  { id: 'project', label: 'Project' },
];

export const SELECTION_SORT_FIELDS: { id: SelectionSortField; label: string }[] = [
  { id: 'neededOnSite', label: 'Needed on site' },
  { id: 'expectedDelivery', label: 'Expected delivery' },
  { id: 'status', label: 'Status' },
  { id: 'atRisk', label: 'At Risk' },
  { id: 'supplier', label: 'Supplier' },
  { id: 'area', label: 'Area' },
  { id: 'trade', label: 'Trade' },
  { id: 'orderedBy', label: 'Ordered by' },
  { id: 'job', label: 'Job' },
  { id: 'title', label: 'Title' },
];

export const ORDER_SORT_FIELDS: { id: OrderSortField; label: string }[] = [
  { id: 'expectedDelivery', label: 'Expected delivery' },
  { id: 'orderDate', label: 'Order date' },
  { id: 'status', label: 'Status' },
  { id: 'supplier', label: 'Supplier' },
  { id: 'total', label: 'Total' },
  { id: 'job', label: 'Job' },
  { id: 'title', label: 'Title' },
];

/** Workflow urgency order for Selection statuses (not alphabetical). */
export const SELECTION_STATUS_RANK: Record<SelectionStatus, number> = {
  Blocked: 0,
  'Not ordered': 1,
  'Order started': 2,
  Ordered: 3,
  'Partially received': 4,
  Received: 5,
  Cancelled: 6,
};

/** Workflow urgency order for Order statuses (not alphabetical). */
export const ORDER_STATUS_RANK: Record<OrderStatus, number> = {
  Blocked: 0,
  Preparing: 1,
  'Quote requested': 2,
  'Quote received': 3,
  Ordered: 4,
  Shipped: 5,
  'Partially received': 6,
  Received: 7,
  'Not selected': 8,
  Cancelled: 9,
};

export interface ProcurementViewPreset {
  id: string;
  name: string;
  description: string;
  target: 'selections' | 'orders';
  selectionGroupBy: SelectionGroupField[];
  selectionSortBy: SortSpec<SelectionSortField>[];
  orderGroupBy: OrderGroupField[];
  orderSortBy: SortSpec<OrderSortField>[];
}

export const DEFAULT_SELECTION_SORT: SortSpec<SelectionSortField>[] = [
  { field: 'neededOnSite', dir: 'asc' },
  { field: 'status', dir: 'asc' },
  { field: 'title', dir: 'asc' },
];

export const DEFAULT_ORDER_SORT: SortSpec<OrderSortField>[] = [
  { field: 'expectedDelivery', dir: 'asc' },
  { field: 'status', dir: 'asc' },
  { field: 'title', dir: 'asc' },
];

export const PROCUREMENT_VIEW_PRESETS: ProcurementViewPreset[] = [
  {
    id: 'flat-all',
    name: 'All (Flat)',
    description: 'Ungrouped list sorted by Needed on site and Status',
    target: 'selections',
    selectionGroupBy: [],
    selectionSortBy: DEFAULT_SELECTION_SORT,
    orderGroupBy: [],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'purchasing',
    name: 'Purchasing',
    description: 'Grouped by Supplier → Status, sorted by Needed on site',
    target: 'selections',
    selectionGroupBy: ['supplier', 'status'],
    selectionSortBy: [
      { field: 'neededOnSite', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
    orderGroupBy: ['supplier', 'status'],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'room-walkthrough',
    name: 'Room Walk-Through',
    description: 'Grouped by Area → Trade, sorted by Status then Title',
    target: 'selections',
    selectionGroupBy: ['area', 'trade'],
    selectionSortBy: [
      { field: 'status', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
    orderGroupBy: ['supplier'],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'trade-handoff',
    name: 'Trade Handoff',
    description: 'Grouped by Trade → Area, sorted by Needed on site',
    target: 'selections',
    selectionGroupBy: ['trade', 'area'],
    selectionSortBy: [
      { field: 'neededOnSite', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
    orderGroupBy: ['supplier'],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'pm-risk',
    name: 'PM Risk Review',
    description: 'Grouped by Status → Ordered by, urgent items first',
    target: 'selections',
    selectionGroupBy: ['status', 'orderedBy'],
    selectionSortBy: [
      { field: 'neededOnSite', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
    orderGroupBy: ['status', 'supplier'],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'receiving-by-job',
    name: 'Receiving Schedule',
    description: 'Grouped by Job, sorted by Expected delivery',
    target: 'selections',
    selectionGroupBy: ['job'],
    selectionSortBy: [
      { field: 'expectedDelivery', dir: 'asc' },
      { field: 'neededOnSite', dir: 'asc' },
    ],
    orderGroupBy: ['job'],
    orderSortBy: [{ field: 'expectedDelivery', dir: 'asc' }],
  },
  {
    id: 'orders-flat',
    name: 'All Orders',
    description: 'Ungrouped orders sorted by Expected delivery',
    target: 'orders',
    selectionGroupBy: [],
    selectionSortBy: DEFAULT_SELECTION_SORT,
    orderGroupBy: [],
    orderSortBy: DEFAULT_ORDER_SORT,
  },
  {
    id: 'orders-by-supplier',
    name: 'Orders by Supplier',
    description: 'Grouped by Supplier → Status, sorted by Expected delivery',
    target: 'orders',
    selectionGroupBy: ['supplier', 'status'],
    selectionSortBy: DEFAULT_SELECTION_SORT,
    orderGroupBy: ['supplier', 'status'],
    orderSortBy: [
      { field: 'expectedDelivery', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
  },
  {
    id: 'orders-by-status',
    name: 'Orders by Status',
    description: 'Grouped by Status → Job, urgent statuses first',
    target: 'orders',
    selectionGroupBy: ['status'],
    selectionSortBy: DEFAULT_SELECTION_SORT,
    orderGroupBy: ['status', 'job'],
    orderSortBy: [
      { field: 'expectedDelivery', dir: 'asc' },
      { field: 'title', dir: 'asc' },
    ],
  },
];

export interface SavedProcurementView {
  id: string;
  name: string;
  tab: 'selections' | 'orders' | 'at-risk';
  selectionGroupBy: SelectionGroupField[];
  selectionSortBy: SortSpec<SelectionSortField>[];
  orderGroupBy: OrderGroupField[];
  orderSortBy: SortSpec<OrderSortField>[];
  filters?: {
    jobId?: string;
    projectId?: string;
    area?: string;
    trade?: string;
    status?: string;
    orderedBy?: string;
    supplier?: string;
    search?: string;
  };
}

export function buildLookups(
  db: Pick<ProcurementDb, 'jobs'>,
  projects: readonly { id: string; name: string }[] = [],
): ProcurementLookups {
  return {
    jobs: new Map(db.jobs.map((j) => [j.id, j.name])),
    projects: new Map(projects.map((p) => [p.id, p.name])),
  };
}

function compareOptionalDate(a: string | undefined, b: string | undefined, dir: SortDir): number {
  const hasA = Boolean(a);
  const hasB = Boolean(b);
  if (!hasA && !hasB) return 0;
  // Always keep blank dates at the bottom regardless of asc/desc so real dates surface first
  if (!hasA) return 1;
  if (!hasB) return -1;
  const cmp = a!.localeCompare(b!);
  return dir === 'asc' ? cmp : -cmp;
}

function compareOptionalNumber(a: number | undefined, b: number | undefined, dir: SortDir): number {
  const hasA = a !== undefined && Number.isFinite(a);
  const hasB = b !== undefined && Number.isFinite(b);
  if (!hasA && !hasB) return 0;
  if (!hasA) return 1;
  if (!hasB) return -1;
  const cmp = a! - b!;
  return dir === 'asc' ? cmp : -cmp;
}

function compareStrings(a: string, b: string, dir: SortDir): number {
  const hasA = Boolean(a.trim());
  const hasB = Boolean(b.trim());
  if (!hasA && !hasB) return 0;
  if (!hasA) return 1;
  if (!hasB) return -1;
  const cmp = a.localeCompare(b, undefined, { sensitivity: 'base' });
  return dir === 'asc' ? cmp : -cmp;
}

function compareRank(a: number, b: number, dir: SortDir): number {
  return dir === 'asc' ? a - b : b - a;
}

export function sortSelections(
  db: ProcurementDb,
  items: Selection[],
  sorts: SortSpec<SelectionSortField>[],
  lookups: ProcurementLookups,
  today = todayYmd(),
): Selection[] {
  const rules = sorts.length > 0 ? sorts : DEFAULT_SELECTION_SORT;
  return [...items].sort((a, b) => {
    for (const rule of rules) {
      let cmp = 0;
      switch (rule.field) {
        case 'neededOnSite':
          cmp = compareOptionalDate(a.neededOnSite, b.neededOnSite, rule.dir);
          break;
        case 'expectedDelivery':
          cmp = compareOptionalDate(a.expectedDelivery, b.expectedDelivery, rule.dir);
          break;
        case 'status':
          cmp = compareRank(SELECTION_STATUS_RANK[a.orderStatus], SELECTION_STATUS_RANK[b.orderStatus], rule.dir);
          break;
        case 'atRisk':
          cmp = compareRank(isAtRisk(a, today) ? 0 : 1, isAtRisk(b, today) ? 0 : 1, rule.dir);
          break;
        case 'area':
          cmp = compareStrings(a.area, b.area, rule.dir);
          break;
        case 'trade':
          cmp = compareStrings(a.trade, b.trade, rule.dir);
          break;
        case 'supplier':
          cmp = compareStrings(supplierLabel(db, a), supplierLabel(db, b), rule.dir);
          break;
        case 'orderedBy':
          cmp = compareStrings(a.orderedBy, b.orderedBy, rule.dir);
          break;
        case 'job':
          cmp = compareStrings(a.jobId ? lookups.jobs.get(a.jobId) ?? '' : '', b.jobId ? lookups.jobs.get(b.jobId) ?? '' : '', rule.dir);
          break;
        case 'title':
          cmp = compareStrings(a.title, b.title, rule.dir);
          break;
      }
      if (cmp !== 0) return cmp;
    }
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  });
}

export function sortOrders(
  db: ProcurementDb,
  items: Order[],
  sorts: SortSpec<OrderSortField>[],
  lookups: ProcurementLookups,
): Order[] {
  const rules = sorts.length > 0 ? sorts : DEFAULT_ORDER_SORT;
  return [...items].sort((a, b) => {
    for (const rule of rules) {
      let cmp = 0;
      switch (rule.field) {
        case 'expectedDelivery':
          cmp = compareOptionalDate(a.expectedDelivery, b.expectedDelivery, rule.dir);
          break;
        case 'orderDate':
          cmp = compareOptionalDate(a.orderDate, b.orderDate, rule.dir);
          break;
        case 'status':
          cmp = compareRank(ORDER_STATUS_RANK[a.status], ORDER_STATUS_RANK[b.status], rule.dir);
          break;
        case 'supplier':
          cmp = compareStrings(supplierLabel(db, a), supplierLabel(db, b), rule.dir);
          break;
        case 'total':
          cmp = compareOptionalNumber(orderTotal(a), orderTotal(b), rule.dir);
          break;
        case 'job':
          cmp = compareStrings(a.jobId ? lookups.jobs.get(a.jobId) ?? '' : '', b.jobId ? lookups.jobs.get(b.jobId) ?? '' : '', rule.dir);
          break;
        case 'title':
          cmp = compareStrings(a.title, b.title, rule.dir);
          break;
      }
      if (cmp !== 0) return cmp;
    }
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  });
}

interface BucketMeta {
  bucketKey: string;
  label: string;
  /** Numeric sort rank for workflow-ordered buckets (lower comes first); undefined = alphabetical. */
  rank?: number;
  /** Empty / unassigned bucket sorts after populated buckets. */
  isEmpty?: boolean;
}

function selectionBucket(
  db: ProcurementDb,
  s: Selection,
  field: SelectionGroupField,
  lookups: ProcurementLookups,
  today: string,
): BucketMeta {
  switch (field) {
    case 'job': {
      const name = s.jobId ? lookups.jobs.get(s.jobId) : '';
      return name ? { bucketKey: s.jobId!, label: name } : { bucketKey: '__none', label: 'No job', isEmpty: true };
    }
    case 'project': {
      const name = s.projectId ? lookups.projects.get(s.projectId) : '';
      return name
        ? { bucketKey: s.projectId!, label: name }
        : { bucketKey: '__none', label: 'No project', isEmpty: true };
    }
    case 'area': {
      const v = s.area.trim();
      return v ? { bucketKey: v.toLowerCase(), label: v } : { bucketKey: '__none', label: 'Unspecified Area', isEmpty: true };
    }
    case 'trade': {
      const v = s.trade.trim();
      return v ? { bucketKey: v.toLowerCase(), label: v } : { bucketKey: '__none', label: 'Unspecified Trade', isEmpty: true };
    }
    case 'supplier': {
      const v = supplierLabel(db, s);
      return v ? { bucketKey: v.toLowerCase(), label: v } : { bucketKey: '__none', label: 'Unassigned Supplier', isEmpty: true };
    }
    case 'status':
      return { bucketKey: s.orderStatus, label: s.orderStatus, rank: SELECTION_STATUS_RANK[s.orderStatus] };
    case 'orderedBy':
      return { bucketKey: s.orderedBy, label: s.orderedBy };
    case 'order': {
      const linked = ordersForSelection(db, s);
      if (linked.length === 0) return { bucketKey: '__none', label: 'No order yet', isEmpty: true };
      const primary = linked[0];
      const lbl = primary.orderNumber ? `${primary.orderNumber} · ${primary.title}` : primary.title;
      return { bucketKey: primary.id, label: lbl };
    }
    case 'atRisk': {
      const risk = isAtRisk(s, today);
      return risk ? { bucketKey: 'risk', label: 'At Risk', rank: 0 } : { bucketKey: 'ok', label: 'On Track', rank: 1 };
    }
  }
}

function orderBucket(
  db: ProcurementDb,
  o: Order,
  field: OrderGroupField,
  lookups: ProcurementLookups,
): BucketMeta {
  switch (field) {
    case 'job': {
      const name = o.jobId ? lookups.jobs.get(o.jobId) : '';
      return name ? { bucketKey: o.jobId!, label: name } : { bucketKey: '__none', label: 'No job', isEmpty: true };
    }
    case 'project': {
      const name = o.projectId ? lookups.projects.get(o.projectId) : '';
      return name
        ? { bucketKey: o.projectId!, label: name }
        : { bucketKey: '__none', label: 'No project', isEmpty: true };
    }
    case 'supplier': {
      const v = supplierLabel(db, o);
      return v ? { bucketKey: v.toLowerCase(), label: v } : { bucketKey: '__none', label: 'Unassigned Supplier', isEmpty: true };
    }
    case 'status':
      return { bucketKey: o.status, label: o.status, rank: ORDER_STATUS_RANK[o.status] };
  }
}

function compareBucketMeta(a: BucketMeta, b: BucketMeta): number {
  if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
  if (a.isEmpty && !b.isEmpty) return 1;
  if (!a.isEmpty && b.isEmpty) return -1;
  return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
}

function buildTree<T, F extends string>(
  items: T[],
  fields: F[],
  depth: number,
  parentKey: string,
  bucketOf: (item: T, field: F) => BucketMeta,
  sortLeaves: (list: T[]) => T[],
  summarizeLeaf: (item: T) => { atRisk: number; amount: number },
): GroupNode<T>[] {
  if (fields.length === 0) return [];
  const [field, ...rest] = fields;
  const buckets = new Map<string, { meta: BucketMeta; list: T[] }>();
  for (const item of items) {
    const meta = bucketOf(item, field);
    const entry = buckets.get(meta.bucketKey) ?? { meta, list: [] };
    entry.list.push(item);
    buckets.set(meta.bucketKey, entry);
  }

  return [...buckets.values()]
    .sort((a, b) => compareBucketMeta(a.meta, b.meta))
    .map(({ meta, list }) => {
      const key = parentKey ? `${parentKey}/${field}:${meta.bucketKey}` : `${field}:${meta.bucketKey}`;
      if (rest.length === 0) {
        const sorted = sortLeaves(list);
        let atRiskCount = 0;
        let totalAmount = 0;
        for (const item of sorted) {
          const s = summarizeLeaf(item);
          atRiskCount += s.atRisk;
          totalAmount += s.amount;
        }
        return {
          key,
          field,
          label: meta.label,
          depth,
          items: sorted,
          children: [],
          count: sorted.length,
          atRiskCount,
          totalAmount,
        };
      }
      const children = buildTree(list, rest, depth + 1, key, bucketOf, sortLeaves, summarizeLeaf);
      return {
        key,
        field,
        label: meta.label,
        depth,
        items: [],
        children,
        count: children.reduce((sum, c) => sum + c.count, 0),
        atRiskCount: children.reduce((sum, c) => sum + c.atRiskCount, 0),
        totalAmount: children.reduce((sum, c) => sum + c.totalAmount, 0),
      };
    });
}

/** Collect every leaf item under a GroupNode recursively (useful for group-level bulk select). */
export function collectGroupItems<T>(node: GroupNode<T>): T[] {
  if (node.children.length === 0) return node.items;
  return node.children.flatMap(collectGroupItems);
}

/** Collect every group key recursively (useful for Collapse all / Expand all). */
export function collectGroupKeys<T>(nodes: GroupNode<T>[]): string[] {
  return nodes.flatMap((n) => [n.key, ...collectGroupKeys(n.children)]);
}

/** Multi-level grouping + multi-sorting for Selections (max 3 distinct levels). */
export function groupSelections(
  db: ProcurementDb,
  items: Selection[],
  groupBy: SelectionGroupField[],
  sorts: SortSpec<SelectionSortField>[],
  lookups: ProcurementLookups,
  today = todayYmd(),
): GroupNode<Selection>[] {
  const uniqueFields = [...new Set(groupBy)].slice(0, 3);
  return buildTree(
    items,
    uniqueFields,
    0,
    '',
    (s, f) => selectionBucket(db, s, f, lookups, today),
    (list) => sortSelections(db, list, sorts, lookups, today),
    (s) => ({ atRisk: isAtRisk(s, today) ? 1 : 0, amount: 0 }),
  );
}

/** Multi-level grouping + multi-sorting for Orders (max 3 distinct levels). */
export function groupOrders(
  db: ProcurementDb,
  items: Order[],
  groupBy: OrderGroupField[],
  sorts: SortSpec<OrderSortField>[],
  lookups: ProcurementLookups,
): GroupNode<Order>[] {
  const uniqueFields = [...new Set(groupBy)].slice(0, 3);
  return buildTree(
    items,
    uniqueFields,
    0,
    '',
    (o, f) => orderBucket(db, o, f, lookups),
    (list) => sortOrders(db, list, sorts, lookups),
    (o) => ({ atRisk: 0, amount: orderTotal(o) ?? 0 }),
  );
}

export function selectionGroupLabel(field: SelectionGroupField): string {
  return SELECTION_GROUP_FIELDS.find((f) => f.id === field)?.label ?? field;
}

export function orderGroupLabel(field: OrderGroupField): string {
  return ORDER_GROUP_FIELDS.find((f) => f.id === field)?.label ?? field;
}

export function selectionSortLabel(field: SelectionSortField): string {
  return SELECTION_SORT_FIELDS.find((f) => f.id === field)?.label ?? field;
}

export function orderSortLabel(field: OrderSortField): string {
  return ORDER_SORT_FIELDS.find((f) => f.id === field)?.label ?? field;
}
