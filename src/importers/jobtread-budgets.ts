// Phase 2 extension for the generic JobTread → BuildTrack importer:
// Imports JobTread organization cost codes 1:1 and customer orders (approved Proposals,
// Change Orders, and Selections mapped as Change Orders) strictly onto BuildTrack's existing
// CostCode, Budget, and BudgetLine types (zero new fields).
// Pure TypeScript (no FS/network/React).

import type { Budget, BudgetKind, BudgetLine, BudgetStatus, CostCode, CostType } from '../core/money-in/types';
import { EXACT, NEW_BUDGET_RULE } from '../core/money-in/rules';
import type { Db } from '../data';
import { isJobActive } from '../jobs';
import type { AuditEntry, TextReplacementRule } from './jobtread';

export interface JobTreadCostCode {
  id: string;
  number: string;
  name: string;
  isActive?: boolean | null;
}

export interface JobTreadCostGroup {
  id: string;
  name: string;
  position?: string | null;
  quantity?: number | null;
  isSelected?: boolean | null;
  parentCostGroup?: { id: string; name?: string | null } | null;
}

export interface JobTreadCostItem {
  id: string;
  name: string;
  description?: string | null;
  quantity?: number | null;
  unitCost?: number | null;
  unitPrice?: number | null;
  cost?: number | null;
  price?: number | null;
  allowanceType?: string | null;
  isSelected?: boolean | null;
  isTaxable?: boolean | null;
  position?: string | null;
  costCode?: { id: string; name?: string | null; number?: string | null } | null;
  costType?: { id?: string; name?: string | null } | null;
  unit?: { id?: string; name?: string | null } | null;
  costGroup?: {
    id: string;
    name?: string | null;
    position?: string | null;
    parentCostGroup?: { id: string; name?: string | null } | null;
  } | null;
}

export interface JobTreadCustomerOrder {
  id: string;
  type?: string | null;
  number?: string | number | null;
  name?: string | null;
  fullName?: string | null;
  status?: string | null;
  createdAt?: string | null;
  issueDate?: string | null;
  signedAt?: string | null;
  closedAt?: string | null;
  includeInBudget?: boolean | null;
  price?: number | null;
  priceWithTax?: number | null;
  cost?: number | null;
  tax?: number | null;
  subject?: string | null;
  description?: string | null;
  footer?: string | null;
  showChildCosts?: boolean | null;
  showQuantity?: boolean | null;
  showLinesAtDepth?: number | null;
  job?: { id: string; number?: string | number | null; name?: string | null } | null;
  account?: { id: string; name?: string | null; type?: string | null } | null;
  costGroups?: JobTreadCostGroup[];
  costItems?: JobTreadCostItem[];
}

export type JobTreadBudgetStatusFilter = 'approved' | 'pending' | 'draft' | 'denied';

export interface JobTreadBudgetImportOptions {
  /** Import organization cost codes 1:1 when present in snapshot (default: true). */
  importCostCodes?: boolean;
  /** Import customerOrder documents when present in snapshot (default: true). */
  importBudgets?: boolean;
  /** Which JobTread customerOrder statuses to import (default: ['approved']). */
  budgetStatuses?: JobTreadBudgetStatusFilter[];
  /** Import JobTread Selections as Change Orders with "Selection" clearly noted in the title (default: true). */
  includeSelections?: boolean;
  /** Which imported jobs to bring budgets over for: 'all' (open + completed) or 'open' only (default: 'all'). */
  budgetsJobScope?: 'all' | 'open';
}

export interface JobTreadBudgetAudit {
  costCodesImported: number;
  proposalsImported: number;
  changeOrdersImported: number;
  selectionsAsChangeOrders: number;
  budgetLinesImported: number;
  allowanceLinesTagged: number;
  importedBudgets: AuditEntry[];
  skippedBudgets: AuditEntry[];
  budgetNotes: AuditEntry[];
}

export interface TransformBudgetsResult {
  costCodes: CostCode[];
  budgets: Budget[];
  budgetLines: BudgetLine[];
  audit: JobTreadBudgetAudit;
}

const UNIT_MAP: Record<string, string> = {
  'lump sum': 'lump',
  lump: 'lump',
  each: 'ea',
  ea: 'ea',
  days: 'day',
  day: 'day',
  hours: 'hr',
  hour: 'hr',
  hr: 'hr',
  'square feet': 'sqft',
  'sq ft': 'sqft',
  sqft: 'sqft',
  'linear feet': 'lf',
  'lin ft': 'lf',
  lf: 'lf',
  month: 'mo',
  months: 'mo',
};

function cleanText(raw: string | null | undefined, rules: readonly TextReplacementRule[]): string {
  let out = (raw ?? '').trim();
  if (!out) return '';
  for (const r of rules) {
    if (!r.from) continue;
    out = out.split(r.from).join(r.to);
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

function isoDatePrefix(raw: string | null | undefined): string {
  if (!raw) return '';
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function normalizeUnit(raw: string | null | undefined): string {
  const k = (raw ?? '').trim().toLowerCase();
  if (!k) return 'lump';
  return UNIT_MAP[k] ?? raw!.trim();
}

function mapCostType(raw: string | null | undefined): { costType: CostType; allowance: boolean } {
  const k = (raw ?? '').trim().toLowerCase();
  if (k === 'labor') return { costType: 'Labor', allowance: false };
  if (k === 'materials' || k === 'material') return { costType: 'Materials', allowance: false };
  if (k === 'subcontractor' || k === 'sub') return { costType: 'Subcontractor', allowance: false };
  if (k === 'allowance') return { costType: 'Other', allowance: true };
  return { costType: 'Other', allowance: false };
}

function classifyOrderKind(name: string | null | undefined): { kind: BudgetKind; isSelection: boolean } {
  const lower = (name ?? '').trim().toLowerCase();
  if (lower.startsWith('selection')) return { kind: 'Change Order', isSelection: true };
  if (lower.includes('change order')) return { kind: 'Change Order', isSelection: false };
  return { kind: 'Proposal', isSelection: false };
}

function mapOrderStatus(status: string | null | undefined): BudgetStatus | null {
  const k = (status ?? '').trim().toLowerCase();
  if (k === 'approved') return 'Approved';
  if (k === 'pending') return 'Sent';
  if (k === 'draft') return 'Draft';
  if (k === 'denied') return 'Declined';
  return null;
}

function buildBudgetTitle(doc: JobTreadCustomerOrder, isSelection: boolean, rules: readonly TextReplacementRule[]): string {
  const subject = cleanText(doc.subject, rules);
  const name = cleanText(doc.name, rules);
  if (isSelection) {
    if (!subject) return 'Selection';
    if (/^selections?\b/i.test(subject)) return subject;
    return `Selection — ${subject}`;
  }
  return subject || name || 'Proposal';
}

function buildGroupLabel(
  item: JobTreadCostItem,
  groupById: Map<string, JobTreadCostGroup>,
  rules: readonly TextReplacementRule[],
): string {
  const g = item.costGroup;
  if (!g) return 'Scope of Work';
  const full = groupById.get(g.id);
  const childName = cleanText(g.name ?? full?.name, rules);
  const parentName = cleanText(g.parentCostGroup?.name ?? full?.parentCostGroup?.name, rules);
  if (parentName && childName && parentName.toLowerCase() !== childName.toLowerCase()) {
    return `${parentName} — ${childName}`;
  }
  return childName || parentName || 'Scope of Work';
}

function solveExactMarkup(quantity: number, unitCost: number, targetPrice: number): number {
  const lineCost = quantity * unitCost;
  if (lineCost === 0) return 0;
  const raw = ((targetPrice - lineCost) / lineCost) * 100;
  const targetCents = Math.round(targetPrice * 100);
  // Prefer cleanest representation (0, 2, 4, or 6 decimal places) that lands on exact target cents
  for (const digits of [0, 2, 4, 6]) {
    const candidate = Number(raw.toFixed(digits));
    const gotCents = Math.round(EXACT.linePrice({ quantity, unitCost, markup: candidate }) * 100);
    if (gotCents === targetCents) return candidate;
  }
  return Number(raw.toFixed(6));
}

export function transformJobTreadBudgets(params: {
  db: Db;
  extractedAt: string;
  costCodes?: JobTreadCostCode[];
  customerOrders?: JobTreadCustomerOrder[];
  textRules: readonly TextReplacementRule[];
  options: JobTreadBudgetImportOptions;
  jobNumberByJtId: Map<string, string>;
}): TransformBudgetsResult {
  const { db, extractedAt, costCodes: rawCostCodes, customerOrders: rawOrders, textRules, options, jobNumberByJtId } = params;
  const importCostCodes = options.importCostCodes ?? true;
  const importBudgets = options.importBudgets ?? true;
  const allowedStatuses = new Set<string>((options.budgetStatuses ?? ['approved']).map((s) => s.toLowerCase()));
  const includeSelections = options.includeSelections ?? true;
  const scope = options.budgetsJobScope ?? 'all';

  const audit: JobTreadBudgetAudit = {
    costCodesImported: 0,
    proposalsImported: 0,
    changeOrdersImported: 0,
    selectionsAsChangeOrders: 0,
    budgetLinesImported: 0,
    allowanceLinesTagged: 0,
    importedBudgets: [],
    skippedBudgets: [],
    budgetNotes: [],
  };

  // ── 1. Cost Codes (1:1 from JobTread organization costCodes) ────────────────────────────
  const btCostCodes: CostCode[] = [];
  const costCodeIdByJtId = new Map<string, string>();

  if (importCostCodes && rawCostCodes && rawCostCodes.length > 0) {
    const active = rawCostCodes
      .filter((c) => c.isActive !== false)
      .sort((a, b) => String(a.number ?? '').localeCompare(String(b.number ?? ''), undefined, { numeric: true }));
    for (const c of active) {
      const id = `jt-cc-${c.id}`;
      btCostCodes.push({
        id,
        number: String(c.number ?? '').trim(),
        name: cleanText(c.name, textRules) || 'Uncategorized',
      });
      costCodeIdByJtId.set(c.id, id);
    }
    audit.costCodesImported = btCostCodes.length;
  } else {
    btCostCodes.push(...db.costCodes);
  }

  const ensureCostCodeId = (cc: JobTreadCostItem['costCode']): string => {
    if (cc?.id) {
      const existing = costCodeIdByJtId.get(cc.id);
      if (existing) return existing;
      const id = `jt-cc-${cc.id}`;
      btCostCodes.push({
        id,
        number: String(cc.number ?? '').trim(),
        name: cleanText(cc.name, textRules) || 'Uncategorized',
      });
      costCodeIdByJtId.set(cc.id, id);
      audit.costCodesImported = btCostCodes.length;
      return id;
    }
    const fallback = btCostCodes.find((c) => c.number === '000' || c.name.toLowerCase() === 'uncategorized') ?? btCostCodes[0];
    if (fallback) return fallback.id;
    const id = 'jt-cc-uncategorized';
    btCostCodes.push({ id, number: '000', name: 'Uncategorized' });
    return id;
  };

  // ── 2. Index imported jobs & primary customer party per job ────────────────────────────
  const btJobByJtId = new Map<string, Db['jobs'][number]>();
  for (const j of db.jobs) {
    if (j.id.startsWith('jt-job-')) btJobByJtId.set(j.id.slice('jt-job-'.length), j);
  }

  const partyNameById = new Map<string, string>();
  for (const a of db.accounts) partyNameById.set(a.id, a.name);
  for (const p of db.people) partyNameById.set(p.id, `${p.firstName} ${p.lastName}`.trim());

  const primaryCustomerPartyForJob = (btJobId: string): { id: string; name: string } => {
    const custLinks = db.jobLinks.filter((l) => l.jobId === btJobId && l.role === 'Customer');
    // Prefer Account link if present (households/companies), otherwise Person link (solo homeowners)
    const accLink = custLinks.find((l) => db.accounts.some((a) => a.id === l.partyId));
    const chosen = accLink ?? custLinks[0];
    if (!chosen) return { id: '', name: '' };
    return { id: chosen.partyId, name: partyNameById.get(chosen.partyId) ?? '' };
  };

  // ── 3. Transform Customer Orders → Budgets + BudgetLines ───────────────────────────────
  const budgets: Budget[] = [];
  const budgetLines: BudgetLine[] = [];

  if (!importBudgets || !rawOrders || rawOrders.length === 0) {
    return { costCodes: btCostCodes, budgets, budgetLines, audit };
  }

  const sortedOrders = [...rawOrders].sort((a, b) => {
    const ca = String(a.createdAt ?? '');
    const cb = String(b.createdAt ?? '');
    if (ca !== cb) return ca.localeCompare(cb);
    return a.id.localeCompare(b.id);
  });

  for (const doc of sortedOrders) {
    const jtJobId = doc.job?.id;
    const btJob = jtJobId ? btJobByJtId.get(jtJobId) : undefined;
    const label = `#${doc.number ?? '?'} ${doc.name ?? 'Document'}${doc.job?.name ? ` (${doc.job.name})` : ''}`;

    if (!btJob) {
      audit.skippedBudgets.push({ id: doc.id, name: label, detail: 'Job not in imported job set' });
      continue;
    }
    if (scope === 'open' && !isJobActive(btJob)) {
      audit.skippedBudgets.push({ id: doc.id, name: label, detail: 'Closed/completed job excluded by budgetsJobScope=open' });
      continue;
    }

    const rawStatus = (doc.status ?? '').trim().toLowerCase();
    if (!allowedStatuses.has(rawStatus)) {
      audit.skippedBudgets.push({ id: doc.id, name: label, detail: `Status "${doc.status ?? 'none'}" excluded` });
      continue;
    }

    const btStatus = mapOrderStatus(rawStatus);
    if (!btStatus) {
      audit.skippedBudgets.push({ id: doc.id, name: label, detail: `Unmapped status "${doc.status ?? 'none'}"` });
      continue;
    }

    const { kind, isSelection } = classifyOrderKind(doc.name);
    if (isSelection && !includeSelections) {
      audit.skippedBudgets.push({ id: doc.id, name: label, detail: 'Selection excluded (includeSelections=false)' });
      continue;
    }

    const budgetId = `jt-bud-${doc.id}`;
    const jtJobNum = (doc.job?.number != null ? String(doc.job.number) : jobNumberByJtId.get(jtJobId!)) ?? '';
    const docNum = doc.number != null ? String(doc.number) : doc.id.slice(-4);
    const number = jtJobNum ? `${jtJobNum}-${docNum}` : docNum;
    const title = buildBudgetTitle(doc, isSelection, textRules);
    const customer = primaryCustomerPartyForJob(btJob.id);

    const descPart = cleanText(doc.description, textRules);
    const footerPart = cleanText(doc.footer, textRules);
    const notes = [descPart, footerPart].filter(Boolean).join('\n\n');

    const created = doc.createdAt ?? extractedAt;
    const updated = doc.signedAt ?? doc.closedAt ?? doc.createdAt ?? extractedAt;
    const sentDate = isoDatePrefix(doc.issueDate) || isoDatePrefix(doc.createdAt);
    const approvedDate = isoDatePrefix(doc.signedAt) || isoDatePrefix(doc.closedAt) || isoDatePrefix(doc.createdAt);

    const statusDates: Partial<Record<BudgetStatus, string>> = {};
    if (sentDate && btStatus !== 'Draft') statusDates.Sent = sentDate;
    if (btStatus === 'Approved' && approvedDate) statusDates.Approved = approvedDate;
    if (btStatus === 'Declined' && approvedDate) statusDates.Declined = approvedDate;

    const btBudget: Budget = {
      id: budgetId,
      jobId: btJob.id,
      kind,
      number,
      title,
      status: btStatus,
      partyId: customer.id,
      notes,
      created,
      updated,
      display: {
        detail: doc.showChildCosts === false ? 'total' : 'lines',
        quantities: doc.showQuantity !== false,
      },
      ...(Object.keys(statusDates).length > 0 ? { statusDates } : {}),
      ...(btStatus === 'Approved' ? { approval: { signedBy: customer.name || 'Customer', date: approvedDate } } : {}),
      ...NEW_BUDGET_RULE,
    };

    // Choose selected items when they match doc.price (skips unselected option alternates on approved docs)
    const rawItems = doc.costItems ?? [];
    const selectedItems = rawItems.filter((it) => it.isSelected !== false);
    const sumSel = selectedItems.reduce((s, it) => s + Number(it.price ?? 0), 0);
    const sumAll = rawItems.reduce((s, it) => s + Number(it.price ?? 0), 0);
    const docPrice = Number(doc.price ?? 0);
    const chosenItems =
      Math.abs(sumSel - docPrice) <= Math.abs(sumAll - docPrice) ? selectedItems : rawItems;

    const groupById = new Map<string, JobTreadCostGroup>();
    for (const g of doc.costGroups ?? []) groupById.set(g.id, g);

    const sortedItems = [...chosenItems].sort((a, b) => {
      const ga = (a.costGroup?.id ? groupById.get(a.costGroup.id)?.position : a.costGroup?.position) ?? '';
      const gb = (b.costGroup?.id ? groupById.get(b.costGroup.id)?.position : b.costGroup?.position) ?? '';
      if (ga !== gb) return String(ga).localeCompare(String(gb));
      const pa = String(a.position ?? '');
      const pb = String(b.position ?? '');
      if (pa !== pb) return pa.localeCompare(pb);
      return a.id.localeCompare(b.id);
    });

    const docLines: BudgetLine[] = [];
    for (const it of sortedItems) {
      const { costType, allowance } = mapCostType(it.costType?.name);
      const isAllowance = allowance || Boolean(it.allowanceType);
      const rawQty = it.quantity == null ? 1 : Number(it.quantity);
      const rawUc = Number(it.unitCost ?? 0);
      const targetPrice = Number(it.price ?? rawQty * Number(it.unitPrice ?? 0));
      const rawLineCost = rawQty * rawUc;

      let quantity = rawQty;
      let unitCost = rawUc;
      let markup = 0;
      let description = cleanText(it.description, textRules);

      if (rawLineCost !== 0) {
        markup = solveExactMarkup(quantity, unitCost, targetPrice);
      } else if (targetPrice !== 0) {
        // Zero-cost / non-zero-price edge case: preserve exact contract price cleanly in BuildTrack
        quantity = 1;
        unitCost = Number(targetPrice.toFixed(2));
        markup = 0;
        const note = '[Imported from JobTread with $0 cost; unit cost set to contract price to preserve exact total.]';
        description = description ? `${description}\n\n${note}` : note;
        audit.budgetNotes.push({
          id: `jt-line-${it.id}`,
          name: `${btJob.name} · ${kind} ${number} · ${it.name}`,
          detail: `JobTread had $0 cost / $${targetPrice.toFixed(2)} price — stored as qty=1, unitCost=$${unitCost.toFixed(2)}, markup=0% to keep exact contract total`,
        });
      }

      const line: BudgetLine = {
        id: `jt-line-${it.id}`,
        budgetId,
        group: buildGroupLabel(it, groupById, textRules),
        costCodeId: ensureCostCodeId(it.costCode),
        name: cleanText(it.name, textRules) || 'Line Item',
        description,
        costType,
        quantity,
        unit: normalizeUnit(it.unit?.name),
        unitCost,
        markup,
        vendorId: '',
        ...(isAllowance ? { allowance: true } : {}),
      };
      docLines.push(line);
      if (isAllowance) audit.allowanceLinesTagged++;
    }

    budgets.push(btBudget);
    budgetLines.push(...docLines);

    const btTotals = EXACT.totals(docLines);
    const drift = Math.abs(Math.round(btTotals.price * 100) - Math.round(docPrice * 100)) / 100;
    if (drift > 0.02) {
      audit.budgetNotes.push({
        id: budgetId,
        name: `${btJob.name} · ${kind} ${number}`,
        detail: `Price drift $${drift.toFixed(2)} (JobTread $${docPrice.toFixed(2)} vs BuildTrack $${btTotals.price.toFixed(2)})`,
      });
    }

    if (kind === 'Proposal') audit.proposalsImported++;
    else {
      audit.changeOrdersImported++;
      if (isSelection) audit.selectionsAsChangeOrders++;
    }
    audit.budgetLinesImported += docLines.length;
    audit.importedBudgets.push({
      id: budgetId,
      name: `${btJob.name} · ${kind} ${number} (${title})`,
      detail: `${btStatus}${isSelection ? ' · Selection' : ''} · ${docLines.length} lines · cost $${btTotals.cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · price $${btTotals.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    });
  }

  return { costCodes: btCostCodes, budgets, budgetLines, audit };
}
