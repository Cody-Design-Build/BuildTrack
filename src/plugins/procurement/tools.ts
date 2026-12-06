// Agent MCP tools for Procurement (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { find, names, refuseIf, toolsFor, type PluginTools } from '../../agent/sdk';
import { todayYmd } from '../../model';
import { projectRefs } from '../registry';
import base from './base';
import {
  atRiskReasons,
  buildOrder,
  buildSelection,
  contactLabel,
  deleteOrder,
  deleteSelection,
  isAtRisk,
  linkSelectionOrder,
  orderTotal,
  ordersForSelection,
  putOrder,
  putSelection,
  selectionsForOrder,
  supplierLabel,
  whyNotOrder,
  whyNotSelection,
} from './rules';
import {
  ORDER_STATUSES,
  ORDERED_BY_OPTIONS,
  SELECTION_STATUSES,
  type Order,
  type ProcurementDb as Db,
  type Selection,
} from './types';

const defineTool = toolsFor<Db>();

function projectMap(db: Db): Map<string, string> {
  return new Map(projectRefs(db).map((p) => [p.id, p.name]));
}

function summarizeSelection(db: Db, s: Selection, projects: Map<string, string>, today = todayYmd()) {
  const n = names(db);
  const reasons = atRiskReasons(s, today);
  return {
    ...s,
    job: s.jobId ? n.job(s.jobId) : '',
    project: s.projectId ? projects.get(s.projectId) ?? '' : '',
    supplier: supplierLabel(db, s),
    atRisk: reasons.length > 0,
    atRiskReasons: reasons,
    linkedOrders: ordersForSelection(db, s).map((o) => ({
      id: o.id,
      title: o.title,
      status: o.status,
      orderNumber: o.orderNumber,
      expectedDelivery: o.expectedDelivery ?? null,
    })),
  };
}

function summarizeOrder(db: Db, o: Order, projects: Map<string, string>, includeLinkedSelections: boolean) {
  const n = names(db);
  const linked = selectionsForOrder(db, o.id);
  return {
    ...o,
    computedTotal: orderTotal(o) ?? null,
    job: o.jobId ? n.job(o.jobId) : '',
    project: o.projectId ? projects.get(o.projectId) ?? '' : '',
    supplier: supplierLabel(db, o),
    contact: contactLabel(db, o),
    linkedSelectionCount: linked.length,
    ...(includeLinkedSelections
      ? {
          linkedSelections: linked.map((s) => ({
            id: s.id,
            title: s.title,
            area: s.area,
            trade: s.trade,
            orderStatus: s.orderStatus,
            quantity: s.quantity ?? null,
            unit: s.unit,
            neededOnSite: s.neededOnSite ?? null,
            expectedDelivery: s.expectedDelivery ?? null,
          })),
        }
      : {}),
  };
}

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'list_selections',
      title: 'List procurement selections',
      description:
        'Lists procurement selections (fixtures, finishes, materials) with optional filters for job, project, status, area, trade, orderedBy, supplier, at-risk items, or text search.',
      input: z.object({
        jobId: z.string().optional(),
        projectId: z.string().optional(),
        orderStatus: z.enum(SELECTION_STATUSES).optional(),
        area: z.string().optional(),
        trade: z.string().optional(),
        orderedBy: z.enum(ORDERED_BY_OPTIONS).optional(),
        supplierId: z.string().optional(),
        atRiskOnly: z.boolean().optional(),
        search: z.string().optional(),
      }),
      run: ({ db }, f) => {
        const today = todayYmd();
        const projects = projectMap(db);
        const q = f.search?.trim().toLowerCase() ?? '';
        const area = f.area?.trim().toLowerCase() ?? '';
        const trade = f.trade?.trim().toLowerCase() ?? '';

        const items = db.selections
          .filter((s) => {
            if (f.jobId && s.jobId !== f.jobId) return false;
            if (f.projectId && s.projectId !== f.projectId) return false;
            if (f.orderStatus && s.orderStatus !== f.orderStatus) return false;
            if (area && s.area.toLowerCase() !== area) return false;
            if (trade && s.trade.toLowerCase() !== trade) return false;
            if (f.orderedBy && s.orderedBy !== f.orderedBy) return false;
            if (f.supplierId && s.supplierId !== f.supplierId) return false;
            if (f.atRiskOnly && !isAtRisk(s, today)) return false;
            if (q) {
              const hay = `${s.title} ${s.product} ${s.finish} ${s.area} ${s.trade} ${supplierLabel(db, s)} ${s.notes}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          })
          .map((s) => summarizeSelection(db, s, projects, today));

        return { count: items.length, atRiskCount: items.filter((s) => s.atRisk).length, selections: items };
      },
    }),

    defineTool({
      name: 'create_selection',
      title: 'Create a procurement selection',
      description:
        'Creates a new selection (fixture, finish, or material) to track through ordering and site delivery. Leave unknown dates blank and put delivery ranges in notes.',
      input: z.object({
        title: z.string(),
        jobId: z.string().optional(),
        projectId: z.string().optional(),
        area: z.string().optional(),
        trade: z.string().optional(),
        product: z.string().optional(),
        finish: z.string().optional(),
        quantity: z.number().optional(),
        unit: z.string().optional(),
        referencePrice: z.number().optional(),
        supplierId: z.string().optional(),
        supplierName: z.string().optional(),
        productUrl: z.string().optional(),
        orderStatus: z.enum(SELECTION_STATUSES).optional(),
        orderedBy: z.enum(ORDERED_BY_OPTIONS).optional(),
        neededOnSite: z.string().optional().describe('yyyy-mm-dd hard jobsite schedule date'),
        expectedDelivery: z.string().optional().describe('yyyy-mm-dd supplier ETA'),
        orderIds: z.array(z.string()).optional(),
        notes: z.string().optional(),
        sourceUrl: z.string().optional(),
      }),
      writes: true,
      skill: 'tracking-procurement',
      run: async (ctx, args) => {
        refuseIf(whyNotSelection(ctx.db, args));
        const selection = buildSelection(args);
        const next = putSelection(ctx.db, selection);
        await ctx.save(next);
        return summarizeSelection(next, selection, projectMap(next));
      },
    }),

    defineTool({
      name: 'update_selection',
      title: 'Update a procurement selection',
      description:
        'Updates fields on an existing selection. Use "Partially received" (never "Received") when only part of the quantity or components has arrived. Never silently copy neededOnSite into expectedDelivery.',
      input: z.object({
        selectionId: z.string(),
        title: z.string().optional(),
        jobId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        area: z.string().optional(),
        trade: z.string().optional(),
        product: z.string().optional(),
        finish: z.string().optional(),
        quantity: z.number().nullable().optional(),
        unit: z.string().optional(),
        referencePrice: z.number().nullable().optional(),
        supplierId: z.string().nullable().optional(),
        supplierName: z.string().nullable().optional(),
        productUrl: z.string().optional(),
        orderStatus: z.enum(SELECTION_STATUSES).optional(),
        orderedBy: z.enum(ORDERED_BY_OPTIONS).optional(),
        neededOnSite: z.string().nullable().optional().describe('yyyy-mm-dd, or null to clear'),
        expectedDelivery: z.string().nullable().optional().describe('yyyy-mm-dd, or null to clear'),
        orderIds: z.array(z.string()).optional(),
        notes: z.string().optional(),
        sourceUrl: z.string().nullable().optional(),
      }),
      writes: true,
      skill: 'tracking-procurement',
      run: async (ctx, { selectionId, ...patch }) => {
        const existing = find(ctx.db.selections, selectionId, 'selection', 'Use list_selections to find it.');
        const input = {
          title: patch.title ?? existing.title,
          ...('jobId' in patch ? { jobId: patch.jobId ?? undefined } : {}),
          ...('projectId' in patch ? { projectId: patch.projectId ?? undefined } : {}),
          ...('area' in patch ? { area: patch.area } : {}),
          ...('trade' in patch ? { trade: patch.trade } : {}),
          ...('product' in patch ? { product: patch.product } : {}),
          ...('finish' in patch ? { finish: patch.finish } : {}),
          ...('quantity' in patch ? { quantity: patch.quantity ?? undefined } : {}),
          ...('unit' in patch ? { unit: patch.unit } : {}),
          ...('referencePrice' in patch ? { referencePrice: patch.referencePrice ?? undefined } : {}),
          ...('supplierId' in patch ? { supplierId: patch.supplierId ?? undefined } : {}),
          ...('supplierName' in patch ? { supplierName: patch.supplierName ?? undefined } : {}),
          ...('productUrl' in patch ? { productUrl: patch.productUrl } : {}),
          ...('orderStatus' in patch ? { orderStatus: patch.orderStatus } : {}),
          ...('orderedBy' in patch ? { orderedBy: patch.orderedBy } : {}),
          ...('neededOnSite' in patch ? { neededOnSite: patch.neededOnSite ?? undefined } : {}),
          ...('expectedDelivery' in patch ? { expectedDelivery: patch.expectedDelivery ?? undefined } : {}),
          ...('orderIds' in patch ? { orderIds: patch.orderIds } : {}),
          ...('notes' in patch ? { notes: patch.notes } : {}),
          ...('sourceUrl' in patch ? { sourceUrl: patch.sourceUrl ?? undefined } : {}),
        };
        const updated = buildSelection(input, existing);
        refuseIf(whyNotSelection(ctx.db, updated));
        const next = putSelection(ctx.db, updated);
        await ctx.save(next);
        return summarizeSelection(next, updated, projectMap(next));
      },
    }),

    defineTool({
      name: 'delete_selection',
      title: 'Delete a procurement selection',
      description: 'Deletes a selection record. Linked orders are kept untouched.',
      input: z.object({ selectionId: z.string() }),
      writes: true,
      skill: 'tracking-procurement',
      confirm: ({ db }, { selectionId }) => {
        const s = find(db.selections, selectionId, 'selection', 'Use list_selections to find it.');
        const job = s.jobId ? names(db).job(s.jobId) : '';
        return `Delete selection "${s.title}"${job ? ` on ${job}` : ''}?`;
      },
      run: async (ctx, { selectionId }) => {
        const s = find(ctx.db.selections, selectionId, 'selection', 'Use list_selections to find it.');
        const next = deleteSelection(ctx.db, selectionId);
        await ctx.save(next);
        return { deleted: true, id: s.id, title: s.title };
      },
    }),

    defineTool({
      name: 'list_orders',
      title: 'List procurement orders',
      description:
        'Lists supplier orders/quotes/shipments with optional filters for job, project, status, supplier, or search, and optional expanded linkedSelections.',
      input: z.object({
        jobId: z.string().optional(),
        projectId: z.string().optional(),
        status: z.enum(ORDER_STATUSES).optional(),
        supplierId: z.string().optional(),
        includeLinkedSelections: z.boolean().optional(),
        search: z.string().optional(),
      }),
      run: ({ db }, f) => {
        const projects = projectMap(db);
        const q = f.search?.trim().toLowerCase() ?? '';
        const includeLinked = f.includeLinkedSelections ?? false;
        const items = db.orders
          .filter((o) => {
            if (f.jobId && o.jobId !== f.jobId) return false;
            if (f.projectId && o.projectId !== f.projectId) return false;
            if (f.status && o.status !== f.status) return false;
            if (f.supplierId && o.supplierId !== f.supplierId) return false;
            if (q) {
              const hay = `${o.title} ${o.orderNumber} ${o.quoteNumber} ${supplierLabel(db, o)} ${contactLabel(db, o)} ${o.notes}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          })
          .map((o) => summarizeOrder(db, o, projects, includeLinked));
        return { count: items.length, orders: items };
      },
    }),

    defineTool({
      name: 'create_order',
      title: 'Create a procurement order',
      description:
        'Creates a supplier quote, PO, or consolidated order. Optionally pass selectionIds to link them via Selection.orderIds. Never automatically overwrites Selection ETAs.',
      input: z.object({
        title: z.string(),
        jobId: z.string().optional(),
        projectId: z.string().optional(),
        status: z.enum(ORDER_STATUSES).optional(),
        supplierId: z.string().optional(),
        supplierName: z.string().optional(),
        contactId: z.string().optional(),
        contactName: z.string().optional(),
        quoteNumber: z.string().optional(),
        orderNumber: z.string().optional(),
        orderDate: z.string().optional().describe('yyyy-mm-dd'),
        expectedDelivery: z.string().optional().describe('yyyy-mm-dd consolidated order ETA'),
        subtotal: z.number().optional(),
        tax: z.number().optional(),
        shipping: z.number().optional(),
        total: z.number().optional(),
        notes: z.string().optional(),
        selectionIds: z.array(z.string()).optional().describe('Selections to link to this order'),
      }),
      writes: true,
      skill: 'tracking-procurement',
      run: async (ctx, { selectionIds, ...args }) => {
        refuseIf(whyNotOrder(ctx.db, args));
        for (const sid of selectionIds ?? []) {
          find(ctx.db.selections, sid, 'selection', 'Use list_selections to find it.');
        }
        const order = buildOrder(args);
        let next = putOrder(ctx.db, order);
        for (const sid of selectionIds ?? []) {
          next = linkSelectionOrder(next, sid, order.id, 'add');
        }
        await ctx.save(next);
        return summarizeOrder(next, order, projectMap(next), true);
      },
    }),

    defineTool({
      name: 'update_order',
      title: 'Update a procurement order',
      description:
        'Updates an existing supplier order. Changing Order.expectedDelivery never modifies linked Selections (ETAs are strictly independent).',
      input: z.object({
        orderId: z.string(),
        title: z.string().optional(),
        jobId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        status: z.enum(ORDER_STATUSES).optional(),
        supplierId: z.string().nullable().optional(),
        supplierName: z.string().nullable().optional(),
        contactId: z.string().nullable().optional(),
        contactName: z.string().nullable().optional(),
        quoteNumber: z.string().optional(),
        orderNumber: z.string().optional(),
        orderDate: z.string().nullable().optional(),
        expectedDelivery: z.string().nullable().optional(),
        subtotal: z.number().nullable().optional(),
        tax: z.number().nullable().optional(),
        shipping: z.number().nullable().optional(),
        total: z.number().nullable().optional(),
        notes: z.string().optional(),
      }),
      writes: true,
      skill: 'tracking-procurement',
      run: async (ctx, { orderId, ...patch }) => {
        const existing = find(ctx.db.orders, orderId, 'order', 'Use list_orders to find it.');
        const input = {
          title: patch.title ?? existing.title,
          ...('jobId' in patch ? { jobId: patch.jobId ?? undefined } : {}),
          ...('projectId' in patch ? { projectId: patch.projectId ?? undefined } : {}),
          ...('status' in patch ? { status: patch.status } : {}),
          ...('supplierId' in patch ? { supplierId: patch.supplierId ?? undefined } : {}),
          ...('supplierName' in patch ? { supplierName: patch.supplierName ?? undefined } : {}),
          ...('contactId' in patch ? { contactId: patch.contactId ?? undefined } : {}),
          ...('contactName' in patch ? { contactName: patch.contactName ?? undefined } : {}),
          ...('quoteNumber' in patch ? { quoteNumber: patch.quoteNumber } : {}),
          ...('orderNumber' in patch ? { orderNumber: patch.orderNumber } : {}),
          ...('orderDate' in patch ? { orderDate: patch.orderDate ?? undefined } : {}),
          ...('expectedDelivery' in patch ? { expectedDelivery: patch.expectedDelivery ?? undefined } : {}),
          ...('subtotal' in patch ? { subtotal: patch.subtotal ?? undefined } : {}),
          ...('tax' in patch ? { tax: patch.tax ?? undefined } : {}),
          ...('shipping' in patch ? { shipping: patch.shipping ?? undefined } : {}),
          ...('total' in patch ? { total: patch.total ?? undefined } : {}),
          ...('notes' in patch ? { notes: patch.notes } : {}),
        };
        const updated = buildOrder(input, existing);
        refuseIf(whyNotOrder(ctx.db, updated));
        const next = putOrder(ctx.db, updated);
        await ctx.save(next);
        return summarizeOrder(next, updated, projectMap(next), true);
      },
    }),

    defineTool({
      name: 'delete_order',
      title: 'Delete a procurement order',
      description: 'Deletes a supplier order and cleanly removes its id from any linked selections.',
      input: z.object({ orderId: z.string() }),
      writes: true,
      skill: 'tracking-procurement',
      confirm: ({ db }, { orderId }) => {
        const o = find(db.orders, orderId, 'order', 'Use list_orders to find it.');
        const linked = selectionsForOrder(db, orderId).length;
        return `Delete order "${o.title}"${linked ? ` (unlinks ${linked} selection${linked === 1 ? '' : 's'})` : ''}?`;
      },
      run: async (ctx, { orderId }) => {
        const o = find(ctx.db.orders, orderId, 'order', 'Use list_orders to find it.');
        const unlinked = selectionsForOrder(ctx.db, orderId).length;
        const next = deleteOrder(ctx.db, orderId);
        await ctx.save(next);
        return { deleted: true, id: o.id, title: o.title, unlinkedSelections: unlinked };
      },
    }),

    defineTool({
      name: 'link_selection_order',
      title: 'Link or unlink a selection and order',
      description:
        'Adds or removes an orderId on a Selection (the single source of truth for Selection <-> Order links). Does not change dates or statuses.',
      input: z.object({
        selectionId: z.string(),
        orderId: z.string(),
        action: z.enum(['add', 'remove']).default('add'),
      }),
      writes: true,
      skill: 'tracking-procurement',
      run: async (ctx, { selectionId, orderId, action }) => {
        find(ctx.db.selections, selectionId, 'selection', 'Use list_selections to find it.');
        if (action === 'add') {
          find(ctx.db.orders, orderId, 'order', 'Use list_orders to find it.');
        }
        const next = linkSelectionOrder(ctx.db, selectionId, orderId, action);
        if (next !== ctx.db) await ctx.save(next);
        const sel = next.selections.find((s) => s.id === selectionId)!;
        return summarizeSelection(next, sel, projectMap(next));
      },
    }),
  ],
} satisfies PluginTools;
