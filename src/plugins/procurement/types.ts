import type { Db } from '../../data';

export const SELECTION_STATUSES = [
  'Not ordered',
  'Order started',
  'Blocked',
  'Ordered',
  'Partially received',
  'Received',
  'Cancelled',
] as const;

export type SelectionStatus = (typeof SELECTION_STATUSES)[number];

export const ORDERED_BY_OPTIONS = ['Contractor', 'Designer', 'Owner', 'To confirm'] as const;

export type OrderedBy = (typeof ORDERED_BY_OPTIONS)[number];

export const DEFAULT_AREAS = [
  'Exterior',
  'Kitchen',
  'Master Bath',
  "Kids' Bath",
  'Guest Bath',
  'Laundry',
  'Throughout',
  'Deck',
] as const;

export const DEFAULT_TRADES = [
  'Plumbing',
  'Cabinetry',
  'Electrical',
  'Lighting',
  'Tile',
  'Flooring',
  'Doors & Windows',
  'Appliances',
  'Hardware',
  'Countertops',
  'HVAC',
  'Other',
] as const;

export interface Selection {
  id: string;
  title: string;
  jobId?: string;
  projectId?: string;
  area: string;
  trade: string;
  product: string;
  finish: string;
  quantity?: number;
  unit: string;
  referencePrice?: number;
  supplierId?: string;
  supplierName?: string;
  productUrl: string;
  orderStatus: SelectionStatus;
  orderedBy: OrderedBy;
  /** yyyy-mm-dd — hard jobsite schedule need (independent of supplier ETA). */
  neededOnSite?: string;
  /** yyyy-mm-dd — supplier ETA for outstanding quantity/components (independent of Order ETA). */
  expectedDelivery?: string;
  /** Single source of truth for Selection <-> Order links. */
  orderIds: string[];
  /** Delivery windows/ranges, backorder, and receiving context. */
  notes: string;
  /** Optional legacy link (e.g. Notion source). */
  sourceUrl?: string;
  /** ISO timestamp. */
  updated: string;
}

export const ORDER_STATUSES = [
  'Preparing',
  'Quote requested',
  'Quote received',
  'Blocked',
  'Ordered',
  'Shipped',
  'Partially received',
  'Received',
  'Not selected',
  'Cancelled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Order {
  id: string;
  title: string;
  jobId?: string;
  projectId?: string;
  status: OrderStatus;
  supplierId?: string;
  supplierName?: string;
  contactId?: string;
  contactName?: string;
  quoteNumber: string;
  orderNumber: string;
  /** yyyy-mm-dd */
  orderDate?: string;
  /** yyyy-mm-dd — consolidated order ETA (independent of Selection ETAs). */
  expectedDelivery?: string;
  subtotal?: number;
  tax?: number;
  shipping?: number;
  /** Explicit order total, or auto-calculated from subtotal + tax + shipping when omitted. */
  total?: number;
  /** Tracking #, carrier, partial receipt / return notes. */
  notes: string;
  /** ISO timestamp. */
  updated: string;
}

/** What the Procurement plugin adds to Db: owned strictly by this plugin. */
export type ProcurementDb = Db & {
  selections: Selection[];
  orders: Order[];
};
