// Pure procurement domain rules (zero React/browser imports — shared by the UI and the agent server).
import { STATUS_TONE } from '../../colors';
import type { Db } from '../../data';
import { round2, todayYmd, uid } from '../../model';

const nowIso = () => new Date().toISOString().slice(0, 19);
import {
  ORDER_STATUSES,
  ORDERED_BY_OPTIONS,
  SELECTION_STATUSES,
  type Order,
  type OrderStatus,
  type OrderedBy,
  type ProcurementDb,
  type Selection,
  type SelectionStatus,
} from './types';

export const SELECTION_STATUS_COLOR: Record<SelectionStatus, string> = {
  'Not ordered': STATUS_TONE.draft,
  'Order started': STATUS_TONE.pending,
  Blocked: STATUS_TONE.alert,
  Ordered: STATUS_TONE.open,
  'Partially received': STATUS_TONE.progress,
  Received: STATUS_TONE.done,
  Cancelled: STATUS_TONE.void,
};

export const ORDER_STATUS_COLOR: Record<OrderStatus, string> = {
  Preparing: STATUS_TONE.draft,
  'Quote requested': STATUS_TONE.info,
  'Quote received': STATUS_TONE.pending,
  Blocked: STATUS_TONE.alert,
  Ordered: STATUS_TONE.open,
  Shipped: STATUS_TONE.info,
  'Partially received': STATUS_TONE.progress,
  Received: STATUS_TONE.done,
  'Not selected': STATUS_TONE.void,
  Cancelled: STATUS_TONE.void,
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Strict yyyy-mm-dd calendar date check. */
export function isValidYmd(s: string): boolean {
  if (!YMD_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Whole calendar days from `fromYmd` to `toYmd` (negative if `toYmd` is in the past). */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * At-risk detection (domain invariant #5):
 * Flagged when `orderStatus` is neither `Received` nor `Cancelled`, and any of:
 *   - `orderStatus === 'Blocked'`
 *   - both `neededOnSite` and `expectedDelivery` are set and `expectedDelivery > neededOnSite`
 *   - `neededOnSite` is within 14 days (or past) and `orderStatus` is `Not ordered` or `Order started`
 */
export function atRiskReasons(selection: Selection, today = todayYmd()): string[] {
  if (selection.orderStatus === 'Received' || selection.orderStatus === 'Cancelled') return [];
  const reasons: string[] = [];
  if (selection.orderStatus === 'Blocked') reasons.push('Blocked');
  if (selection.neededOnSite && selection.expectedDelivery && selection.expectedDelivery > selection.neededOnSite) {
    reasons.push('ETA after needed on site');
  }
  if (
    selection.neededOnSite &&
    (selection.orderStatus === 'Not ordered' || selection.orderStatus === 'Order started') &&
    isValidYmd(selection.neededOnSite) &&
    isValidYmd(today) &&
    daysBetweenYmd(today, selection.neededOnSite) <= 14
  ) {
    reasons.push(daysBetweenYmd(today, selection.neededOnSite) < 0 ? 'Past needed-on-site date' : 'Needed within 14 days');
  }
  return reasons;
}

export function isAtRisk(selection: Selection, today = todayYmd()): boolean {
  return atRiskReasons(selection, today).length > 0;
}

/** Order total: explicit `total` when present, otherwise `subtotal + tax + shipping` when any component is set. */
export function orderTotal(order: Pick<Order, 'subtotal' | 'tax' | 'shipping' | 'total'>): number | undefined {
  if (typeof order.total === 'number' && Number.isFinite(order.total)) return round2(order.total);
  const parts = [order.subtotal, order.tax, order.shipping].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (parts.length === 0) return undefined;
  return round2(parts.reduce((sum, n) => sum + n, 0));
}

/** Single source of truth: derive an Order's linked Selections from `Selection.orderIds`. */
export function selectionsForOrder(db: Pick<ProcurementDb, 'selections'>, orderId: string): Selection[] {
  return db.selections.filter((s) => s.orderIds.includes(orderId));
}

/** Resolve a Selection's `orderIds` to existing Orders, preserving link order. */
export function ordersForSelection(db: Pick<ProcurementDb, 'orders'>, selection: Pick<Selection, 'orderIds'>): Order[] {
  const byId = new Map(db.orders.map((o) => [o.id, o]));
  return selection.orderIds.map((id) => byId.get(id)).filter((o): o is Order => o !== undefined);
}

/** Display name for a supplier (Account name when matched, else free-text fallback). */
export function supplierLabel(db: Pick<Db, 'accounts'>, rec: { supplierId?: string; supplierName?: string }): string {
  if (rec.supplierId) {
    const acc = db.accounts.find((a) => a.id === rec.supplierId);
    if (acc) return acc.name;
  }
  return rec.supplierName?.trim() ?? '';
}

/** Display name for a supplier contact (Person name when matched, else free-text fallback). */
export function contactLabel(db: Pick<Db, 'people'>, rec: { contactId?: string; contactName?: string }): string {
  if (rec.contactId) {
    const p = db.people.find((x) => x.id === rec.contactId);
    if (p) return `${p.firstName} ${p.lastName}`.trim();
  }
  return rec.contactName?.trim() ?? '';
}

const optStr = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

const optNum = (v: number | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const dedupeIds = (ids: readonly string[] | undefined): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids ?? []) {
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
};

export type SelectionInput = {
  id?: string;
  title: string;
  jobId?: string;
  projectId?: string;
  area?: string;
  trade?: string;
  product?: string;
  finish?: string;
  quantity?: number;
  unit?: string;
  referencePrice?: number;
  supplierId?: string;
  supplierName?: string;
  productUrl?: string;
  orderStatus?: SelectionStatus;
  orderedBy?: OrderedBy;
  neededOnSite?: string;
  expectedDelivery?: string;
  orderIds?: string[];
  notes?: string;
  sourceUrl?: string;
};

export function whyNotSelection(db: ProcurementDb, input: SelectionInput): string {
  if (!input.title?.trim()) return 'Enter a title for the selection.';
  const status = input.orderStatus ?? 'Not ordered';
  if (!SELECTION_STATUSES.includes(status)) return `Invalid selection status "${status}".`;
  const orderedBy = input.orderedBy ?? 'Contractor';
  if (!ORDERED_BY_OPTIONS.includes(orderedBy)) return `Invalid orderedBy value "${orderedBy}".`;
  const jobId = optStr(input.jobId);
  if (jobId && !db.jobs.some((j) => j.id === jobId)) return `No job with id "${jobId}".`;
  const supplierId = optStr(input.supplierId);
  if (supplierId && !db.accounts.some((a) => a.id === supplierId)) return `No supplier account with id "${supplierId}".`;
  const needed = optStr(input.neededOnSite);
  if (needed && !isValidYmd(needed)) return 'Needed on site must be yyyy-mm-dd (leave blank if unknown; put ranges in notes).';
  const eta = optStr(input.expectedDelivery);
  if (eta && !isValidYmd(eta)) return 'Expected delivery must be yyyy-mm-dd (leave blank if unknown; put ranges in notes).';
  if (input.quantity !== undefined && (!Number.isFinite(input.quantity) || input.quantity < 0)) {
    return 'Quantity must be a non-negative number.';
  }
  if (input.referencePrice !== undefined && (!Number.isFinite(input.referencePrice) || input.referencePrice < 0)) {
    return 'Reference price must be a non-negative number.';
  }
  for (const oid of dedupeIds(input.orderIds)) {
    if (!db.orders.some((o) => o.id === oid)) return `No order with id "${oid}".`;
  }
  return '';
}

export function buildSelection(input: SelectionInput, existing?: Selection): Selection {
  const has = <K extends keyof SelectionInput>(k: K) => Object.prototype.hasOwnProperty.call(input, k);
  const jobId = has('jobId') ? optStr(input.jobId) : existing?.jobId;
  const projectId = has('projectId') ? optStr(input.projectId) : existing?.projectId;
  const quantity = has('quantity') ? optNum(input.quantity) : existing?.quantity;
  const referencePrice = has('referencePrice') ? optNum(input.referencePrice) : existing?.referencePrice;
  const supplierId = has('supplierId') ? optStr(input.supplierId) : existing?.supplierId;
  const supplierName = has('supplierName') ? optStr(input.supplierName) : existing?.supplierName;
  const neededOnSite = has('neededOnSite') ? optStr(input.neededOnSite) : existing?.neededOnSite;
  const expectedDelivery = has('expectedDelivery') ? optStr(input.expectedDelivery) : existing?.expectedDelivery;
  const sourceUrl = has('sourceUrl') ? optStr(input.sourceUrl) : existing?.sourceUrl;

  const out: Selection = {
    id: existing?.id ?? optStr(input.id) ?? uid('sel_'),
    title: input.title.trim(),
    ...(jobId ? { jobId } : {}),
    ...(projectId ? { projectId } : {}),
    area: (has('area') ? input.area : existing?.area)?.trim() ?? '',
    trade: (has('trade') ? input.trade : existing?.trade)?.trim() ?? '',
    product: (has('product') ? input.product : existing?.product)?.trim() ?? '',
    finish: (has('finish') ? input.finish : existing?.finish)?.trim() ?? '',
    ...(quantity !== undefined ? { quantity } : {}),
    unit: (has('unit') ? input.unit : existing?.unit)?.trim() ?? '',
    ...(referencePrice !== undefined ? { referencePrice: round2(referencePrice) } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(supplierName ? { supplierName } : {}),
    productUrl: (has('productUrl') ? input.productUrl : existing?.productUrl)?.trim() ?? '',
    orderStatus: input.orderStatus ?? existing?.orderStatus ?? 'Not ordered',
    orderedBy: input.orderedBy ?? existing?.orderedBy ?? 'Contractor',
    ...(neededOnSite ? { neededOnSite } : {}),
    ...(expectedDelivery ? { expectedDelivery } : {}),
    orderIds: has('orderIds') ? dedupeIds(input.orderIds) : [...(existing?.orderIds ?? [])],
    notes: (has('notes') ? input.notes : existing?.notes)?.trim() ?? '',
    ...(sourceUrl ? { sourceUrl } : {}),
    updated: nowIso(),
  };
  return out;
}

export function putSelection(db: ProcurementDb, selection: Selection): ProcurementDb {
  if (whyNotSelection(db, selection)) return db;
  const exists = db.selections.some((s) => s.id === selection.id);
  const selections = exists
    ? db.selections.map((s) => (s.id === selection.id ? selection : s))
    : [...db.selections, selection];
  return { ...db, selections };
}

export function deleteSelection(db: ProcurementDb, id: string): ProcurementDb {
  if (!db.selections.some((s) => s.id === id)) return db;
  return { ...db, selections: db.selections.filter((s) => s.id !== id) };
}

export type OrderInput = {
  id?: string;
  title: string;
  jobId?: string;
  projectId?: string;
  status?: OrderStatus;
  supplierId?: string;
  supplierName?: string;
  contactId?: string;
  contactName?: string;
  quoteNumber?: string;
  orderNumber?: string;
  orderDate?: string;
  expectedDelivery?: string;
  subtotal?: number;
  tax?: number;
  shipping?: number;
  total?: number;
  notes?: string;
};

export function whyNotOrder(db: ProcurementDb, input: OrderInput): string {
  if (!input.title?.trim()) return 'Enter a title for the order.';
  const status = input.status ?? 'Preparing';
  if (!ORDER_STATUSES.includes(status)) return `Invalid order status "${status}".`;
  const jobId = optStr(input.jobId);
  if (jobId && !db.jobs.some((j) => j.id === jobId)) return `No job with id "${jobId}".`;
  const supplierId = optStr(input.supplierId);
  if (supplierId && !db.accounts.some((a) => a.id === supplierId)) return `No supplier account with id "${supplierId}".`;
  const contactId = optStr(input.contactId);
  if (contactId && !db.people.some((p) => p.id === contactId)) return `No person with id "${contactId}".`;
  const orderDate = optStr(input.orderDate);
  if (orderDate && !isValidYmd(orderDate)) return 'Order date must be yyyy-mm-dd.';
  const eta = optStr(input.expectedDelivery);
  if (eta && !isValidYmd(eta)) return 'Expected delivery must be yyyy-mm-dd (leave blank if unknown; put ranges in notes).';
  for (const [label, val] of [
    ['Subtotal', input.subtotal],
    ['Tax', input.tax],
    ['Shipping', input.shipping],
    ['Total', input.total],
  ] as const) {
    if (val !== undefined && (!Number.isFinite(val) || val < 0)) {
      return `${label} must be a non-negative number.`;
    }
  }
  return '';
}

export function buildOrder(input: OrderInput, existing?: Order): Order {
  const has = <K extends keyof OrderInput>(k: K) => Object.prototype.hasOwnProperty.call(input, k);
  const jobId = has('jobId') ? optStr(input.jobId) : existing?.jobId;
  const projectId = has('projectId') ? optStr(input.projectId) : existing?.projectId;
  const supplierId = has('supplierId') ? optStr(input.supplierId) : existing?.supplierId;
  const supplierName = has('supplierName') ? optStr(input.supplierName) : existing?.supplierName;
  const contactId = has('contactId') ? optStr(input.contactId) : existing?.contactId;
  const contactName = has('contactName') ? optStr(input.contactName) : existing?.contactName;
  const orderDate = has('orderDate') ? optStr(input.orderDate) : existing?.orderDate;
  const expectedDelivery = has('expectedDelivery') ? optStr(input.expectedDelivery) : existing?.expectedDelivery;
  const subtotal = has('subtotal') ? optNum(input.subtotal) : existing?.subtotal;
  const tax = has('tax') ? optNum(input.tax) : existing?.tax;
  const shipping = has('shipping') ? optNum(input.shipping) : existing?.shipping;
  const explicitTotal = has('total') ? optNum(input.total) : existing?.total;
  const computedTotal = explicitTotal !== undefined ? round2(explicitTotal) : orderTotal({ subtotal, tax, shipping });

  return {
    id: existing?.id ?? optStr(input.id) ?? uid('ord_'),
    title: input.title.trim(),
    ...(jobId ? { jobId } : {}),
    ...(projectId ? { projectId } : {}),
    status: input.status ?? existing?.status ?? 'Preparing',
    ...(supplierId ? { supplierId } : {}),
    ...(supplierName ? { supplierName } : {}),
    ...(contactId ? { contactId } : {}),
    ...(contactName ? { contactName } : {}),
    quoteNumber: (has('quoteNumber') ? input.quoteNumber : existing?.quoteNumber)?.trim() ?? '',
    orderNumber: (has('orderNumber') ? input.orderNumber : existing?.orderNumber)?.trim() ?? '',
    ...(orderDate ? { orderDate } : {}),
    ...(expectedDelivery ? { expectedDelivery } : {}),
    ...(subtotal !== undefined ? { subtotal: round2(subtotal) } : {}),
    ...(tax !== undefined ? { tax: round2(tax) } : {}),
    ...(shipping !== undefined ? { shipping: round2(shipping) } : {}),
    ...(computedTotal !== undefined ? { total: computedTotal } : {}),
    notes: (has('notes') ? input.notes : existing?.notes)?.trim() ?? '',
    updated: nowIso(),
  };
}

/**
 * Save an Order. Never modifies any linked Selection's `expectedDelivery` (domain invariant #3).
 */
export function putOrder(db: ProcurementDb, order: Order): ProcurementDb {
  if (whyNotOrder(db, order)) return db;
  const exists = db.orders.some((o) => o.id === order.id);
  const orders = exists ? db.orders.map((o) => (o.id === order.id ? order : o)) : [...db.orders, order];
  return { ...db, orders };
}

/**
 * Delete an Order and strip its id from any linked Selections' `orderIds` (single-source integrity).
 */
export function deleteOrder(db: ProcurementDb, id: string): ProcurementDb {
  if (!db.orders.some((o) => o.id === id)) return db;
  const orders = db.orders.filter((o) => o.id !== id);
  const now = nowIso();
  const selections = db.selections.map((s) =>
    s.orderIds.includes(id) ? { ...s, orderIds: s.orderIds.filter((oid) => oid !== id), updated: now } : s,
  );
  return { ...db, orders, selections };
}

/**
 * Cleanly add or remove an `orderId` on a Selection (domain invariant #4).
 * Never mutates either record's `expectedDelivery`.
 */
export function linkSelectionOrder(
  db: ProcurementDb,
  selectionId: string,
  orderId: string,
  action: 'add' | 'remove',
): ProcurementDb {
  const sel = db.selections.find((s) => s.id === selectionId);
  if (!sel) return db;
  if (action === 'add') {
    if (!db.orders.some((o) => o.id === orderId)) return db;
    if (sel.orderIds.includes(orderId)) return db;
    return putSelection(db, { ...sel, orderIds: [...sel.orderIds, orderId], updated: nowIso() });
  }
  if (!sel.orderIds.includes(orderId)) return db;
  return putSelection(db, { ...sel, orderIds: sel.orderIds.filter((id) => id !== orderId), updated: nowIso() });
}

/**
 * Bulk-create an Order from one or more Selections, pre-populating shared Job, Project, and Supplier
 * and linking all chosen Selections to the new Order via `Selection.orderIds`.
 */
export function createOrderFromSelections(
  db: ProcurementDb,
  selectionIds: string[],
  overrides: Partial<OrderInput> = {},
): { db: ProcurementDb; order: Order } {
  const chosen = db.selections.filter((s) => selectionIds.includes(s.id));
  const shared = <T,>(vals: (T | undefined)[]): T | undefined => {
    const present = [...new Set(vals.filter((v): v is T => v !== undefined && v !== ''))];
    return present.length === 1 ? present[0] : undefined;
  };
  const jobId = overrides.jobId ?? shared(chosen.map((s) => s.jobId));
  const projectId = overrides.projectId ?? shared(chosen.map((s) => s.projectId));
  const supplierId = overrides.supplierId ?? shared(chosen.map((s) => s.supplierId));
  const supplierName = overrides.supplierName ?? (!supplierId ? shared(chosen.map((s) => s.supplierName)) : undefined);
  const defaultTitle =
    overrides.title?.trim() ||
    (chosen.length === 1
      ? chosen[0].title
      : supplierId || supplierName
        ? `${supplierLabel(db, { supplierId, supplierName })} — ${chosen.length} selections`
        : `Consolidated Order (${chosen.length} selections)`);

  const order = buildOrder({
    ...overrides,
    title: defaultTitle,
    jobId,
    projectId,
    supplierId,
    supplierName,
  });

  let next = putOrder(db, order);
  if (next === db) return { db, order };
  const now = nowIso();
  next = {
    ...next,
    selections: next.selections.map((s) =>
      selectionIds.includes(s.id) && !s.orderIds.includes(order.id)
        ? { ...s, orderIds: [...s.orderIds, order.id], updated: now }
        : s,
    ),
  };
  return { db: next, order };
}

/**
 * Preserve text fallbacks when a linked supplier Account or contact Person is deleted from BuildTrack.
 */
export function removePartyFromProcurement(db: ProcurementDb, partyId: string): ProcurementDb {
  const accName = db.accounts.find((a) => a.id === partyId)?.name;
  const person = db.people.find((p) => p.id === partyId);
  const personName = person ? `${person.firstName} ${person.lastName}`.trim() : undefined;

  let changed = false;
  const selections = db.selections.map((s) => {
    if (s.supplierId !== partyId) return s;
    changed = true;
    const { supplierId: _, ...rest } = s;
    const fallback = s.supplierName || accName;
    return fallback ? { ...rest, supplierName: fallback } : rest;
  });

  const orders = db.orders.map((o) => {
    if (o.supplierId !== partyId && o.contactId !== partyId) return o;
    changed = true;
    const copy = { ...o };
    if (copy.supplierId === partyId) {
      delete copy.supplierId;
      if (!copy.supplierName && accName) copy.supplierName = accName;
    }
    if (copy.contactId === partyId) {
      delete copy.contactId;
      if (!copy.contactName && personName) copy.contactName = personName;
    }
    return copy;
  });

  return changed ? { ...db, selections, orders } : db;
}
