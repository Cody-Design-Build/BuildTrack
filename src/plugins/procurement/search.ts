import type { ProcurementLookups } from './grouping';
import { contactLabel, orderTotal, supplierLabel } from './rules';
import type { Order, ProcurementDb, Selection } from './types';

export function procurementSearch(db: ProcurementDb, lookups: ProcurementLookups, query = '', jobId?: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return () => true;

  const matches = new Set<Selection | Order>();
  const containsAll = (text: string) => terms.every(term => text.includes(term));
  function common(row: Selection | Order) {
    return [row.title, supplierLabel(db, row), row.supplierName, row.notes, row.expectedDelivery,
      lookups.jobs.get(row.jobId ?? ''), lookups.projects.get(row.projectId ?? '')];
  }

  const orders = new Map<string, { order: Order; text: string }>();
  for (const order of db.orders) {
    if (jobId && order.jobId !== jobId) continue;
    const text = [...common(order), order.orderNumber, order.quoteNumber, contactLabel(db, order),
      order.contactName, order.status, order.orderDate, order.subtotal, order.shipping, order.tax,
      orderTotal(order)].join(' ').toLowerCase();
    orders.set(order.id, { order, text });
    if (containsAll(text)) matches.add(order);
  }
  for (const item of db.selections) {
    if (jobId && item.jobId !== jobId) continue;
    const text = [...common(item), item.product, item.finish, item.area, item.trade, item.orderStatus,
      item.orderedBy, item.quantity, item.unit, item.referencePrice, item.neededOnSite,
      item.productUrl, item.sourceUrl].join(' ').toLowerCase();
    if (containsAll(text)) matches.add(item);
    // Match each pair independently so one item doesn't pull in its siblings.
    for (const id of item.orderIds) {
      const linked = orders.get(id);
      if (linked && containsAll(text + ' ' + linked.text)) {
        matches.add(item);
        matches.add(linked.order);
      }
    }
  }
  return (row: Selection | Order) => matches.has(row);
}
