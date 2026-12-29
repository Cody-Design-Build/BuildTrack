// Generic, pure CDB Surface -> BuildTrack Procurement importer (zero Node/React imports, zero company-specific data).
// Supports both key-mapped Surface exports ({ selections, orders }) and raw Surface schema snapshots ({ types, records }).
import type { Db } from '../../data';
import { money, round2, todayYmd } from '../../model';
import {
  atRiskReasons,
  isAtRisk,
  isValidYmd,
  orderTotal,
  whyNotOrder,
  whyNotSelection,
} from './rules';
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

export interface SurfaceFieldDef {
  id: string;
  key: string;
  name?: string;
  kind?: string;
}

export interface SurfaceTypeRow {
  id: string;
  key: string;
  name?: string;
  fields: SurfaceFieldDef[];
}

export interface SurfaceRecord {
  id: string;
  type_id?: string;
  type?: string;
  title?: string;
  fields?: Record<string, unknown>;
  body?: string | null;
  updated_at?: string | null;
  deleted_at?: string | null;
}

export type SurfaceImportSource =
  | { selections: SurfaceRecord[]; orders: SurfaceRecord[] }
  | { types: SurfaceTypeRow[]; records: SurfaceRecord[] };

export interface SurfaceImportOptions {
  /** BuildTrack Job id to attach every imported Selection and Order to. */
  targetJobId: string;
  /** Optional BuildTrack Project id to attach imported records to. */
  targetProjectId?: string;
  /** Optional Surface Job id filter; when set, only records linked to this Surface Job are imported. */
  surfaceJobId?: string;
  /** Reference date (yyyy-mm-dd) for at-risk audit summary. Defaults to today. */
  today?: string;
}

export interface MatchSummary {
  raw: string;
  matchedId?: string;
  matchedName?: string;
  count: number;
}

export interface SurfaceImportAudit {
  targetJobId: string;
  targetJobName: string;
  targetProjectId?: string;
  surfaceJobId?: string;
  today: string;
  selectionsImported: number;
  ordersImported: number;
  selectionsUpdated: number;
  ordersUpdated: number;
  linkedPairs: number;
  unlinkedSelections: number;
  unlinkedOrders: number;
  selectionStatusCounts: Record<string, number>;
  orderStatusCounts: Record<string, number>;
  supplierMatches: MatchSummary[];
  supplierUnmatched: MatchSummary[];
  contactMatches: MatchSummary[];
  contactUnmatched: MatchSummary[];
  atRiskItems: { id: string; title: string; status: SelectionStatus; neededOnSite?: string; expectedDelivery?: string; reasons: string[] }[];
  warnings: string[];
}

export interface SurfaceImportResult {
  db: ProcurementDb;
  selections: Selection[];
  orders: Order[];
  audit: SurfaceImportAudit;
}

const SELECTION_STATUS_MAP = new Map<string, SelectionStatus>(
  SELECTION_STATUSES.map((s) => [s.toLowerCase(), s]),
);
const ORDER_STATUS_MAP = new Map<string, OrderStatus>(
  ORDER_STATUSES.map((s) => [s.toLowerCase(), s]),
);
const ORDERED_BY_MAP = new Map<string, OrderedBy>(
  ORDERED_BY_OPTIONS.map((o) => [o.toLowerCase(), o]),
);

const SUFFIX_RE = /\b(inc|incorporated|llc|l\.l\.c|co|company|corp|corporation|ltd|limited|supply|distributors?)\b\.?/gi;

function normName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normBaseName(s: string): string {
  return normName(s.replace(SUFFIX_RE, ' '));
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[$,\s]/g, '').trim();
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asLinkIds(v: unknown): string[] {
  if (!v) return [];
  const list = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
    else if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      const id = ((item as { id: string }).id).trim();
      if (id) out.push(id);
    }
  }
  return out;
}

function parseSurfaceDate(v: unknown): { ymd?: string; rawNonDate?: string } {
  const s = asString(v);
  if (!s) return {};
  const prefix = s.slice(0, 10);
  if (isValidYmd(prefix) && (s.length === 10 || s[10] === 'T' || s[10] === ' ')) {
    return { ymd: prefix };
  }
  return { rawNonDate: s };
}

function normalizeArea(s: string): string {
  return s.replace(/[\u2018\u2019]/g, "'").trim();
}

function normalizeUpdated(raw: string | null | undefined): string {
  const s = asString(raw);
  if (s && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) return s.slice(0, 19);
  return new Date().toISOString().slice(0, 19);
}

/**
 * Resolve raw `{ types, records }` (fields keyed by field ID) or pre-keyed `{ selections, orders }`
 * into two clean lists of key-mapped Surface records, skipping soft-deleted rows.
 */
export function extractSurfaceTables(source: SurfaceImportSource): {
  selections: { id: string; title: string; fields: Record<string, unknown>; body: string; updatedAt?: string }[];
  orders: { id: string; title: string; fields: Record<string, unknown>; body: string; updatedAt?: string }[];
} {
  const mapRow = (rec: SurfaceRecord, idToKey?: Map<string, string>) => {
    const rawFields = rec.fields ?? {};
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawFields)) {
      const key = idToKey?.get(k) ?? k;
      fields[key] = v;
    }
    return {
      id: rec.id.trim(),
      title: (rec.title ?? '').trim(),
      fields,
      body: typeof rec.body === 'string' ? rec.body.trim() : '',
      updatedAt: rec.updated_at ?? undefined,
    };
  };

  if ('selections' in source && 'orders' in source) {
    return {
      selections: source.selections.filter((r) => !r.deleted_at).map((r) => mapRow(r)),
      orders: source.orders.filter((r) => !r.deleted_at).map((r) => mapRow(r)),
    };
  }

  const selType = source.types.find((t) => t.key === 'selection' || t.key === 'selections');
  const ordType = source.types.find((t) => t.key === 'order' || t.key === 'orders');
  const selMap = new Map((selType?.fields ?? []).map((f) => [f.id, f.key]));
  const ordMap = new Map((ordType?.fields ?? []).map((f) => [f.id, f.key]));

  const selections = source.records
    .filter((r) => !r.deleted_at && ((selType && r.type_id === selType.id) || r.type === 'selection'))
    .map((r) => mapRow(r, selMap));

  const orders = source.records
    .filter((r) => !r.deleted_at && ((ordType && r.type_id === ordType.id) || r.type === 'order'))
    .map((r) => mapRow(r, ordMap));

  return { selections, orders };
}

function createAccountMatcher(db: Db) {
  const byExact = new Map<string, { id: string; name: string }[]>();
  const byBase = new Map<string, { id: string; name: string }[]>();
  for (const a of db.accounts) {
    const exact = normName(a.name);
    if (exact) {
      const arr = byExact.get(exact) ?? [];
      arr.push({ id: a.id, name: a.name });
      byExact.set(exact, arr);
    }
    const base = normBaseName(a.name);
    if (base) {
      const arr = byBase.get(base) ?? [];
      arr.push({ id: a.id, name: a.name });
      byBase.set(base, arr);
    }
  }
  return (raw: string): { id: string; name: string } | undefined => {
    const exact = normName(raw);
    if (!exact) return undefined;
    const exactHits = byExact.get(exact);
    if (exactHits?.length === 1) return exactHits[0];
    const base = normBaseName(raw);
    if (!base) return undefined;
    const baseHits = byBase.get(base);
    if (baseHits?.length === 1) return baseHits[0];
    return undefined;
  };
}

function createPersonMatcher(db: Db) {
  const byExact = new Map<string, { id: string; name: string }[]>();
  for (const p of db.people) {
    const full = `${p.firstName} ${p.lastName}`.trim();
    const key = normName(full);
    if (!key) continue;
    const arr = byExact.get(key) ?? [];
    arr.push({ id: p.id, name: full });
    byExact.set(key, arr);
  }
  return (raw: string): { id: string; name: string } | undefined => {
    const key = normName(raw);
    if (!key) return undefined;
    const hits = byExact.get(key);
    return hits?.length === 1 ? hits[0] : undefined;
  };
}

/**
 * Pure, deterministic, non-destructive import of CDB Surface `selection` and `order` records
 * onto a BuildTrack `ProcurementDb`.
 */
export function importSurfaceProcurement(
  baseDb: ProcurementDb,
  source: SurfaceImportSource,
  options: SurfaceImportOptions,
): SurfaceImportResult {
  const targetJob = baseDb.jobs.find((j) => j.id === options.targetJobId);
  if (!targetJob) {
    throw new Error(`Target BuildTrack job "${options.targetJobId}" was not found in the backup.`);
  }
  const today = options.today ?? todayYmd();
  const warnings: string[] = [];

  const extracted = extractSurfaceTables(source);
  const jobFilter = options.surfaceJobId?.trim() || '';

  const rawOrders = jobFilter
    ? extracted.orders.filter((o) => asLinkIds(o.fields.job).includes(jobFilter))
    : extracted.orders;
  const rawSelections = jobFilter
    ? extracted.selections.filter((s) => asLinkIds(s.fields.job).includes(jobFilter))
    : extracted.selections;

  const matchAccount = createAccountMatcher(baseDb);
  const matchPerson = createPersonMatcher(baseDb);

  const supplierMatchedMap = new Map<string, MatchSummary>();
  const supplierUnmatchedMap = new Map<string, MatchSummary>();
  const contactMatchedMap = new Map<string, MatchSummary>();
  const contactUnmatchedMap = new Map<string, MatchSummary>();

  const trackMatch = (
    raw: string,
    hit: { id: string; name: string } | undefined,
    matched: Map<string, MatchSummary>,
    unmatched: Map<string, MatchSummary>,
  ) => {
    if (!raw) return;
    if (hit) {
      const cur = matched.get(raw) ?? { raw, matchedId: hit.id, matchedName: hit.name, count: 0 };
      cur.count += 1;
      matched.set(raw, cur);
    } else {
      const cur = unmatched.get(raw) ?? { raw, count: 0 };
      cur.count += 1;
      unmatched.set(raw, cur);
    }
  };

  // Reverse map: surfaceSelectionId -> Set<surfaceOrderId> (from Order.fields.selections)
  const reverseOrderLinks = new Map<string, Set<string>>();

  // 1. Map Orders
  const importedOrders: Order[] = rawOrders.map((r) => {
    const f = r.fields;
    const rawStatus = asString(f.status);
    const status = ORDER_STATUS_MAP.get(rawStatus.toLowerCase()) ?? 'Preparing';
    if (rawStatus && !ORDER_STATUS_MAP.has(rawStatus.toLowerCase())) {
      warnings.push(`Order ${r.id} ("${r.title}") had unknown status "${rawStatus}"; defaulted to "Preparing".`);
    }

    const supRaw = asString(f.supplier);
    const supMatch = matchAccount(supRaw);
    trackMatch(supRaw, supMatch, supplierMatchedMap, supplierUnmatchedMap);

    const contactRaw = asString(f.contact);
    const contactMatch = matchPerson(contactRaw);
    trackMatch(contactRaw, contactMatch, contactMatchedMap, contactUnmatchedMap);

    const orderDateParsed = parseSurfaceDate(f.ordered ?? f.order_date);
    const etaParsed = parseSurfaceDate(f.expected_delivery);
    const noteParts = [r.body];
    if (orderDateParsed.rawNonDate) {
      warnings.push(`Order ${r.id} had non-date order date "${orderDateParsed.rawNonDate}"; moved to notes.`);
      noteParts.push(`Order date note: ${orderDateParsed.rawNonDate}`);
    }
    if (etaParsed.rawNonDate) {
      warnings.push(`Order ${r.id} had non-date expected delivery "${etaParsed.rawNonDate}"; moved to notes.`);
      noteParts.push(`Expected delivery window: ${etaParsed.rawNonDate}`);
    }

    const subtotal = asNumber(f.subtotal);
    const tax = asNumber(f.tax);
    const shipping = asNumber(f.shipping);
    const explicitTotal = asNumber(f.total);
    const total =
      explicitTotal !== undefined
        ? round2(explicitTotal)
        : orderTotal({ subtotal, tax, shipping });

    for (const selSurfId of asLinkIds(f.selections)) {
      const set = reverseOrderLinks.get(selSurfId) ?? new Set<string>();
      set.add(r.id);
      reverseOrderLinks.set(selSurfId, set);
    }

    return {
      id: `sf-ord-${r.id}`,
      title: r.title || `Order ${r.id}`,
      jobId: targetJob.id,
      ...(options.targetProjectId ? { projectId: options.targetProjectId } : {}),
      status,
      ...(supMatch ? { supplierId: supMatch.id } : {}),
      ...(supRaw ? { supplierName: supRaw } : {}),
      ...(contactMatch ? { contactId: contactMatch.id } : {}),
      ...(contactRaw ? { contactName: contactRaw } : {}),
      quoteNumber: asString(f.quote_number),
      orderNumber: asString(f.order_number),
      ...(orderDateParsed.ymd ? { orderDate: orderDateParsed.ymd } : {}),
      ...(etaParsed.ymd ? { expectedDelivery: etaParsed.ymd } : {}),
      ...(subtotal !== undefined ? { subtotal: round2(subtotal) } : {}),
      ...(tax !== undefined ? { tax: round2(tax) } : {}),
      ...(shipping !== undefined ? { shipping: round2(shipping) } : {}),
      ...(total !== undefined ? { total } : {}),
      notes: noteParts.filter(Boolean).join('\n\n'),
      updated: normalizeUpdated(r.updatedAt),
    };
  });

  // Merge orders non-destructively first so we know every valid Order id in mergedDb
  const existingOrderIds = new Set(baseDb.orders.map((o) => o.id));
  const importedOrderMap = new Map(importedOrders.map((o) => [o.id, o]));
  let ordersUpdated = 0;
  const mergedOrders: Order[] = baseDb.orders.map((o) => {
    const repl = importedOrderMap.get(o.id);
    if (repl) {
      ordersUpdated += 1;
      return repl;
    }
    return o;
  });
  for (const o of importedOrders) {
    if (!existingOrderIds.has(o.id)) mergedOrders.push(o);
  }
  const allValidOrderIds = new Set(mergedOrders.map((o) => o.id));

  // 2. Map Selections (with deduplicated forward + reverse orderIds)
  const importedSelections: Selection[] = rawSelections.map((r) => {
    const f = r.fields;
    const rawStatus = asString(f.order_status);
    const orderStatus = SELECTION_STATUS_MAP.get(rawStatus.toLowerCase()) ?? 'Not ordered';
    if (rawStatus && !SELECTION_STATUS_MAP.has(rawStatus.toLowerCase())) {
      warnings.push(`Selection ${r.id} ("${r.title}") had unknown order_status "${rawStatus}"; defaulted to "Not ordered".`);
    }

    const rawOrderedBy = asString(f.ordered_by);
    const orderedBy = ORDERED_BY_MAP.get(rawOrderedBy.toLowerCase()) ?? 'To confirm';
    if (rawOrderedBy && !ORDERED_BY_MAP.has(rawOrderedBy.toLowerCase())) {
      warnings.push(`Selection ${r.id} ("${r.title}") had unknown ordered_by "${rawOrderedBy}"; defaulted to "To confirm".`);
    }

    const supRaw = asString(f.supplier);
    const supMatch = matchAccount(supRaw);
    trackMatch(supRaw, supMatch, supplierMatchedMap, supplierUnmatchedMap);

    const neededParsed = parseSurfaceDate(f.needed_on_site);
    const etaParsed = parseSurfaceDate(f.expected_delivery);
    const noteParts = [r.body];
    if (neededParsed.rawNonDate) {
      warnings.push(`Selection ${r.id} had non-date needed_on_site "${neededParsed.rawNonDate}"; moved to notes.`);
      noteParts.push(`Needed on site note: ${neededParsed.rawNonDate}`);
    }
    if (etaParsed.rawNonDate) {
      warnings.push(`Selection ${r.id} had non-date expected_delivery "${etaParsed.rawNonDate}"; moved to notes.`);
      noteParts.push(`Expected delivery window: ${etaParsed.rawNonDate}`);
    }

    // Deduplicate forward (selection.fields.orders) + reverse (order.fields.selections) links
    const rawLinkedOrderSurfIds = [
      ...asLinkIds(f.orders),
      ...(reverseOrderLinks.get(r.id) ?? []),
    ];
    const orderIds: string[] = [];
    const seenOids = new Set<string>();
    for (const surfOid of rawLinkedOrderSurfIds) {
      const btOid = `sf-ord-${surfOid}`;
      if (seenOids.has(btOid)) continue;
      if (!allValidOrderIds.has(btOid)) {
        warnings.push(`Selection ${r.id} ("${r.title}") referenced missing/out-of-scope order "${surfOid}"; skipped link.`);
        continue;
      }
      seenOids.add(btOid);
      orderIds.push(btOid);
    }

    const quantity = asNumber(f.quantity);
    const referencePrice = asNumber(f.reference_price);
    const sourceUrl = asString(f.notion_url);

    return {
      id: `sf-sel-${r.id}`,
      title: r.title || `Selection ${r.id}`,
      jobId: targetJob.id,
      ...(options.targetProjectId ? { projectId: options.targetProjectId } : {}),
      area: normalizeArea(asString(f.area)),
      trade: asString(f.trade),
      product: asString(f.product),
      finish: asString(f.finish),
      ...(quantity !== undefined ? { quantity } : {}),
      unit: asString(f.unit),
      ...(referencePrice !== undefined ? { referencePrice: round2(referencePrice) } : {}),
      ...(supMatch ? { supplierId: supMatch.id } : {}),
      ...(supRaw ? { supplierName: supRaw } : {}),
      productUrl: asString(f.product_link),
      orderStatus,
      orderedBy,
      ...(neededParsed.ymd ? { neededOnSite: neededParsed.ymd } : {}),
      ...(etaParsed.ymd ? { expectedDelivery: etaParsed.ymd } : {}),
      orderIds,
      notes: noteParts.filter(Boolean).join('\n\n'),
      ...(sourceUrl ? { sourceUrl } : {}),
      updated: normalizeUpdated(r.updatedAt),
    };
  });

  // Merge selections non-destructively
  const existingSelIds = new Set(baseDb.selections.map((s) => s.id));
  const importedSelMap = new Map(importedSelections.map((s) => [s.id, s]));
  let selectionsUpdated = 0;
  const mergedSelections: Selection[] = baseDb.selections.map((s) => {
    const repl = importedSelMap.get(s.id);
    if (repl) {
      selectionsUpdated += 1;
      return repl;
    }
    return s;
  });
  for (const s of importedSelections) {
    if (!existingSelIds.has(s.id)) mergedSelections.push(s);
  }

  const mergedDb: ProcurementDb = {
    ...baseDb,
    orders: mergedOrders,
    selections: mergedSelections,
  };

  // Validate every imported record against BuildTrack's own rules
  for (const o of importedOrders) {
    const err = whyNotOrder(mergedDb, o);
    if (err) throw new Error(`Imported order ${o.id} failed validation: ${err}`);
  }
  for (const s of importedSelections) {
    const err = whyNotSelection(mergedDb, s);
    if (err) throw new Error(`Imported selection ${s.id} failed validation: ${err}`);
  }

  // Build audit stats
  const selectionStatusCounts: Record<string, number> = {};
  for (const s of importedSelections) {
    selectionStatusCounts[s.orderStatus] = (selectionStatusCounts[s.orderStatus] ?? 0) + 1;
  }
  const orderStatusCounts: Record<string, number> = {};
  for (const o of importedOrders) {
    orderStatusCounts[o.status] = (orderStatusCounts[o.status] ?? 0) + 1;
  }

  const linkedOrderIds = new Set<string>();
  let linkedPairs = 0;
  let unlinkedSelections = 0;
  for (const s of importedSelections) {
    if (s.orderIds.length === 0) unlinkedSelections += 1;
    for (const oid of s.orderIds) {
      linkedPairs += 1;
      linkedOrderIds.add(oid);
    }
  }
  const unlinkedOrders = importedOrders.filter((o) => !linkedOrderIds.has(o.id)).length;

  const atRiskItems = importedSelections
    .filter((s) => isAtRisk(s, today))
    .map((s) => ({
      id: s.id,
      title: s.title,
      status: s.orderStatus,
      neededOnSite: s.neededOnSite,
      expectedDelivery: s.expectedDelivery,
      reasons: atRiskReasons(s, today),
    }));

  const sortSummary = (m: Map<string, MatchSummary>) =>
    [...m.values()].sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw));

  const audit: SurfaceImportAudit = {
    targetJobId: targetJob.id,
    targetJobName: targetJob.name,
    targetProjectId: options.targetProjectId,
    surfaceJobId: options.surfaceJobId,
    today,
    selectionsImported: importedSelections.length,
    ordersImported: importedOrders.length,
    selectionsUpdated,
    ordersUpdated,
    linkedPairs,
    unlinkedSelections,
    unlinkedOrders,
    selectionStatusCounts,
    orderStatusCounts,
    supplierMatches: sortSummary(supplierMatchedMap),
    supplierUnmatched: sortSummary(supplierUnmatchedMap),
    contactMatches: sortSummary(contactMatchedMap),
    contactUnmatched: sortSummary(contactUnmatchedMap),
    atRiskItems,
    warnings,
  };

  return { db: mergedDb, selections: importedSelections, orders: importedOrders, audit };
}

/** Renders a clean Markdown audit report for human review before any live import. */
export function formatSurfaceImportAudit(result: SurfaceImportResult): string {
  const { audit, orders } = result;
  const totalOrderValue = orders.reduce((sum, o) => sum + (orderTotal(o) ?? 0), 0);

  const lines: string[] = [
    `# Surface → BuildTrack Procurement Import Audit`,
    ``,
    `- **Target BuildTrack Job:** ${audit.targetJobName} (\`${audit.targetJobId}\`)`,
    ...(audit.targetProjectId ? [`- **Target Project:** \`${audit.targetProjectId}\``] : []),
    ...(audit.surfaceJobId ? [`- **Surface Job Filter:** \`${audit.surfaceJobId}\``] : []),
    `- **Audit Date:** ${audit.today}`,
    ``,
    `## Summary`,
    ``,
    `| Metric | Count |`,
    `|---|---:|`,
    `| Selections imported | ${audit.selectionsImported} (${audit.selectionsUpdated} updated) |`,
    `| Orders imported | ${audit.ordersImported} (${audit.ordersUpdated} updated) |`,
    `| Linked Selection ↔ Order pairs | ${audit.linkedPairs} |`,
    `| Selections without an Order | ${audit.unlinkedSelections} |`,
    `| Orders without linked Selections | ${audit.unlinkedOrders} |`,
    `| At-Risk Selections | ${audit.atRiskItems.length} |`,
    `| Imported Orders total value | ${money(totalOrderValue, true)} |`,
    ``,
    `## Selection Status Breakdown`,
    ``,
    `| Status | Count |`,
    `|---|---:|`,
    ...Object.entries(audit.selectionStatusCounts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `| ${k} | ${v} |`),
    ``,
    `## Order Status Breakdown`,
    ``,
    `| Status | Count |`,
    `|---|---:|`,
    ...Object.entries(audit.orderStatusCounts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `| ${k} | ${v} |`),
    ``,
    `## Supplier Matching`,
    ``,
    `### Matched to BuildTrack Accounts (${audit.supplierMatches.length})`,
    ``,
    ...(audit.supplierMatches.length === 0
      ? [`_None_`]
      : [
          `| Surface Supplier | BuildTrack Account | Records |`,
          `|---|---|---:|`,
          ...audit.supplierMatches.map((m) => `| ${m.raw} | ${m.matchedName} (\`${m.matchedId}\`) | ${m.count} |`),
        ]),
    ``,
    `### Unmatched Supplier Text Fallbacks (${audit.supplierUnmatched.length})`,
    ``,
    ...(audit.supplierUnmatched.length === 0
      ? [`_None_`]
      : [
          `| Surface Supplier (preserved in \`supplierName\`) | Records |`,
          `|---|---:|`,
          ...audit.supplierUnmatched.map((m) => `| ${m.raw} | ${m.count} |`),
        ]),
    ``,
    `## Contact Matching`,
    ``,
    ...(audit.contactMatches.length === 0 && audit.contactUnmatched.length === 0
      ? [`_No supplier contacts present._`]
      : [
          ...audit.contactMatches.map(
            (m) => `- **Matched:** ${m.raw} → ${m.matchedName} (\`${m.matchedId}\`, ${m.count} record${m.count === 1 ? '' : 's'})`,
          ),
          ...audit.contactUnmatched.map(
            (m) => `- **Text fallback (\`contactName\`):** ${m.raw} (${m.count} record${m.count === 1 ? '' : 's'})`,
          ),
        ]),
    ``,
    `## At-Risk Selections (${audit.atRiskItems.length})`,
    ``,
    ...(audit.atRiskItems.length === 0
      ? [`_None_`]
      : [
          `| Selection | Status | Needed | ETA | Reasons |`,
          `|---|---|---|---|---|`,
          ...audit.atRiskItems.map(
            (a) =>
              `| ${a.title} | ${a.status} | ${a.neededOnSite ?? '—'} | ${a.expectedDelivery ?? '—'} | ${a.reasons.join('; ')} |`,
          ),
        ]),
  ];

  if (audit.warnings.length > 0) {
    lines.push(``, `## Warnings (${audit.warnings.length})`, ``);
    for (const w of audit.warnings) lines.push(`- ${w}`);
  }

  return `${lines.join('\n')}\n`;
}
