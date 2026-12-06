// Generic, deterministic JobTread → BuildTrack Phase 1 importer (pure TypeScript: no FS/network/React).
// Transforms a read-only JobTread snapshot into a validated BuildTrack Db backup plus a Markdown audit report.
// Phase 1 imports Jobs (open + optional completed history), Accounts, People, Memberships, and JobLinks —
// with zero budgets, budget lines, invoices, bills, expenses, or payments.
// Company-specific cleanup/override rules come from an external config object (never hardcoded here).

import type { Account, Db, Job, JobLink, JobStatus, Membership, PaymentMethod, Person, TaxIdType } from '../data';
import { ACCOUNT_COLORS, splitName } from '../contacts';
import { colorFor } from '../model';
import { ALL_LISTS, readyDb } from '../seed';
import { EXACT } from '../core/money-in/rules';
import {
  transformJobTreadBudgets,
  type JobTreadBudgetAudit,
  type JobTreadBudgetImportOptions,
  type JobTreadCostCode,
  type JobTreadCustomerOrder,
} from './jobtread-budgets';

export type {
  JobTreadBudgetAudit,
  JobTreadBudgetImportOptions,
  JobTreadBudgetStatusFilter,
  JobTreadCostCode,
  JobTreadCostGroup,
  JobTreadCostItem,
  JobTreadCustomerOrder,
} from './jobtread-budgets';

export interface JobTreadCustomFieldValue {
  value?: unknown;
  booleanValue?: boolean | null;
  dateValue?: string | null;
  numberValue?: number | null;
  customField?: { id?: string; name?: string; type?: string } | null;
}

export interface JobTreadLocation {
  id: string;
  name?: string | null;
  address?: string | null;
  formattedAddress?: string | null;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  account?: { id: string; name?: string | null; type?: string | null } | null;
}

export interface JobTreadJob {
  id: string;
  number?: string | null;
  name: string;
  description?: string | null;
  closedOn?: string | null;
  createdAt?: string | null;
  projectedCost?: number | null;
  projectedPrice?: number | null;
  projectedPriceWithTax?: number | null;
  actualCost?: number | null;
  location?: JobTreadLocation | null;
  customFieldValues?: JobTreadCustomFieldValue[];
}

export interface JobTreadAccount {
  id: string;
  name: string;
  type: string; // e.g. 'customer' | 'vendor'
  archivedAt?: string | null;
  createdAt?: string | null;
  primaryContact?: { id: string; name?: string | null } | null;
  primaryLocation?: JobTreadLocation | null;
  customFieldValues?: JobTreadCustomFieldValue[];
}

export interface JobTreadContact {
  id: string;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  title?: string | null;
  createdAt?: string | null;
  account?: { id: string; name?: string | null; type?: string | null } | null;
  customFieldValues?: JobTreadCustomFieldValue[];
}

export interface JobTreadDocument {
  id: string;
  type?: string | null;
  status?: string | null;
  createdAt?: string | null;
  issueDate?: string | null;
  price?: number | null;
  cost?: number | null;
  account?: { id: string; name?: string | null; type?: string | null } | null;
  job?: { id: string; name?: string | null } | null;
}

export interface JobTreadSnapshot {
  extractedAt: string;
  organization: { id: string; name: string };
  jobs: JobTreadJob[];
  accounts: JobTreadAccount[];
  contacts: JobTreadContact[];
  documents: JobTreadDocument[];
  /** Optional Phase 2: organization cost codes for 1:1 CostCode import. */
  costCodes?: JobTreadCostCode[];
  /** Optional Phase 2: detailed customerOrder docs (Proposals, Change Orders, Selections). */
  customerOrders?: JobTreadCustomerOrder[];
}

export interface TextReplacementRule {
  from: string;
  to: string;
}

export interface MergeAccountRule {
  /** Canonical target account name (case-insensitive match against renamed JT account names). */
  into: string;
  /** Source account names to merge into `into` (case-insensitive). */
  from: string[];
  /** Extra BuildTrack account types to ensure on the merged account (e.g. ['Vendor', 'Subcontractor', 'Customer']). */
  addTypes?: string[];
}

export interface SeparateContactRule {
  email: string;
  accountName: string;
  accountTypes: string[];
  jobRole: string;
  title?: string;
}

export interface DropContactRule {
  email?: string;
  name?: string;
  jobNumber?: string;
  reason?: string;
}

export interface CustomFieldMappingConfig {
  jobStatus?: string[];
  licenseNumber?: string[];
  preferredPaymentMethod?: string[];
  taxIdType?: string[];
  taxId?: string[];
  bankRoutingNumber?: string[];
  bankAccountNumber?: string[];
  w9OnFile?: string[];
  insuranceExpiry?: string[];
  trade?: string[];
  accountTypes?: string[];
  email?: string[];
  phone?: string[];
}

export interface JobTreadImportConfig extends JobTreadBudgetImportOptions {
  /** Include closed won/completed jobs as lightweight `Completed` history records (default: true). */
  includeCompletedJobs?: boolean;
  /** Vendor inclusion ring: 3 includes Ring 2 + vendors with saved contacts; 2 omits contact-only vendors (default: 3). */
  vendorRing?: 2 | 3;
  /** Earliest year of document activity considered "recent" for vendor Ring 2/3 (default: 2025). */
  vendorActiveSinceYear?: number;
  /** Custom field name lookups (case-insensitive). */
  customFields?: CustomFieldMappingConfig;
  /** Map JobTread job status strings (case-insensitive) to BuildTrack JobStatus or 'EXCLUDE'. */
  statusMap?: Record<string, JobStatus | 'EXCLUDE'>;
  /** Map JobTread payment method strings (case-insensitive) to BuildTrack PaymentMethod. */
  paymentMethodMap?: Record<string, PaymentMethod>;
  /** Generic string replacements applied to names and addresses (typos, extra spaces). */
  textReplacements?: TextReplacementRule[];
  /** Case-insensitive account name renames applied before grouping/merging. */
  accountRenames?: Record<string, string>;
  /** Customer account names that represent solo homeowners (imported as standalone Person linked directly to Job). */
  soloHomeownerAccounts?: string[];
  /** Merge rules for dual-role or duplicate accounts (e.g. an account appearing as both Vendor and Customer). */
  mergeAccounts?: MergeAccountRule[];
  /** Detach misplaced pro contacts (e.g. Designer/Architect) from a customer account into their own Account + JobLink. */
  separateAccountForContacts?: SeparateContactRule[];
  /** Contacts to omit completely (e.g. test records). */
  dropContacts?: DropContactRule[];
  /** Strip sample records (e.g. Acme Design Build Co.) when merging onto a base BuildTrack backup (default: true). */
  stripSampleData?: boolean;
  /** Optional explicit companyName / companyLicense overrides when base backup is empty or sample. */
  companyName?: string;
  companyLicense?: string;
}

export const DEFAULT_CUSTOM_FIELDS: Required<CustomFieldMappingConfig> = {
  jobStatus: ['Status'],
  licenseNumber: ['CSLB Lic. #', 'License #', 'License Number'],
  preferredPaymentMethod: ['Preferred Payment Type', 'Preferred Payment Method', 'Payment Method'],
  taxIdType: ['SSN/EIN Type', 'Tax ID Type'],
  taxId: ['SSN/EIN', 'Tax ID', 'EIN', 'SSN'],
  bankRoutingNumber: ['Direct Deposit Routing #', 'Routing #', 'Bank Routing Number'],
  bankAccountNumber: ['Direct Deposit Account #', 'Account #', 'Bank Account Number'],
  w9OnFile: ['W-9', 'W9', 'W-9 On File'],
  insuranceExpiry: ['COI Expires', 'Insurance Expiry', 'COI Expiration'],
  trade: ['Specialities', 'Specialties', 'Trade'],
  accountTypes: ['Type', 'Vendor Type'],
  email: ['Email', 'Email Address'],
  phone: ['Phone', 'Phone Number'],
};

export const DEFAULT_STATUS_MAP: Record<string, JobStatus | 'EXCLUDE'> = {
  lead: 'Lead',
  estimating: 'Estimating',
  negotiating: 'Negotiating',
  'pre-construction': 'Pre-Construction',
  preconstruction: 'Pre-Construction',
  'in progress': 'In Progress',
  'punch list': 'Punch List',
  completed: 'Completed',
  'closed - won/completed': 'Completed',
  'closed - won': 'Completed',
  won: 'Completed',
  'closed - lost': 'EXCLUDE',
  lost: 'EXCLUDE',
  templating: 'EXCLUDE',
  template: 'EXCLUDE',
  archived: 'EXCLUDE',
};

export const DEFAULT_PAYMENT_METHOD_MAP: Record<string, PaymentMethod> = {
  'direct deposit': 'ACH',
  ach: 'ACH',
  check: 'Check',
  chack: 'Check', // common typo
  cheque: 'Check',
  wire: 'Wire',
  'credit card': 'Credit card',
  card: 'Credit card',
  cash: 'Cash',
  other: 'Other',
};

export const DEFAULT_JOBTREAD_CONFIG: Required<
  Pick<JobTreadImportConfig, 'includeCompletedJobs' | 'vendorRing' | 'vendorActiveSinceYear' | 'stripSampleData'>
> = {
  includeCompletedJobs: true,
  vendorRing: 3,
  vendorActiveSinceYear: 2025,
  stripSampleData: true,
};

export interface AuditEntry {
  id: string;
  name: string;
  detail: string;
}

export interface JobTreadImportAudit {
  organization: { id: string; name: string };
  extractedAt: string;
  configSummary: {
    includeCompletedJobs: boolean;
    vendorRing: 2 | 3;
    vendorActiveSinceYear: number;
  };
  importedJobs: { open: AuditEntry[]; completed: AuditEntry[] };
  excludedJobs: AuditEntry[];
  customerAccounts: AuditEntry[];
  soloHomeowners: AuditEntry[];
  mergedAccounts: AuditEntry[];
  separatedPros: AuditEntry[];
  importedVendors: AuditEntry[];
  excludedVendors: AuditEntry[];
  deduplicatedPeople: AuditEntry[];
  droppedContacts: AuditEntry[];
  openJobVendorLinks: number;
  vendorComplianceSummary: {
    withLicense: number;
    withPaymentMethod: number;
    withTaxId: number;
    withBankDetails: number;
    withW9True: number;
    withInsuranceExpiry: number;
  };
  budgets?: JobTreadBudgetAudit;
}

export interface JobTreadImportResult {
  db: Db;
  audit: JobTreadImportAudit;
}

const SAMPLE_COMPANY_NAME = 'Acme Design Build Co.';

function normKey(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function applyTextCleanup(raw: string | null | undefined, rules: readonly TextReplacementRule[]): string {
  let out = (raw ?? '').trim();
  if (!out) return '';
  for (const r of rules) {
    if (!r.from) continue;
    out = out.split(r.from).join(r.to);
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

function getCustomField(
  values: readonly JobTreadCustomFieldValue[] | undefined,
  candidateNames: readonly string[],
): JobTreadCustomFieldValue | undefined {
  if (!values?.length) return undefined;
  const targets = new Set(candidateNames.map((n) => normKey(n)));
  return values.find((v) => v.customField?.name && targets.has(normKey(v.customField.name)));
}

function readCustomText(
  values: readonly JobTreadCustomFieldValue[] | undefined,
  candidateNames: readonly string[],
): string {
  const cf = getCustomField(values, candidateNames);
  if (!cf) return '';
  if (typeof cf.value === 'string') return cf.value.trim();
  if (typeof cf.numberValue === 'number' && Number.isFinite(cf.numberValue)) return String(cf.numberValue);
  if (typeof cf.dateValue === 'string') return cf.dateValue.trim();
  if (typeof cf.value === 'number' && Number.isFinite(cf.value)) return String(cf.value);
  return '';
}

function readCustomBool(
  values: readonly JobTreadCustomFieldValue[] | undefined,
  candidateNames: readonly string[],
): boolean | undefined {
  const cf = getCustomField(values, candidateNames);
  if (!cf) return undefined;
  if (typeof cf.booleanValue === 'boolean') return cf.booleanValue;
  if (typeof cf.value === 'boolean') return cf.value;
  if (typeof cf.value === 'string') {
    const lower = cf.value.trim().toLowerCase();
    if (['true', 'yes', '1', 'on file'].includes(lower)) return true;
    if (['false', 'no', '0'].includes(lower)) return false;
  }
  return undefined;
}

function readCustomDate(
  values: readonly JobTreadCustomFieldValue[] | undefined,
  candidateNames: readonly string[],
): string | undefined {
  const cf = getCustomField(values, candidateNames);
  if (!cf) return undefined;
  const raw = typeof cf.dateValue === 'string' ? cf.dateValue : typeof cf.value === 'string' ? cf.value : '';
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : undefined;
}

function parseIsoDatePrefix(raw: string | null | undefined): string {
  if (!raw) return '';
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function parseYear(raw: string | null | undefined): number | null {
  const m = (raw ?? '').trim().match(/^(\d{4})/);
  return m ? Number(m[1]) : null;
}

function formatLocationAddress(loc: JobTreadLocation | null | undefined, rules: readonly TextReplacementRule[]): string {
  if (!loc) return '';
  const candidate =
    loc.formattedAddress ||
    loc.address ||
    [loc.street, loc.city, loc.state, loc.postalCode].filter(Boolean).join(', ');
  return applyTextCleanup(candidate, rules);
}

function normalizeVendorSubTypes(rawType: string): string[] {
  const types = ['Vendor'];
  const parts = rawType
    .split(/[,/;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const p of parts) {
    const lower = p.toLowerCase();
    if (lower === 'subcontractor' || lower === 'sub') {
      if (!types.includes('Subcontractor')) types.push('Subcontractor');
    } else if (lower === 'supplier' || lower === 'supply') {
      if (!types.includes('Supplier')) types.push('Supplier');
    } else if (lower === 'architect') {
      if (!types.includes('Architect')) types.push('Architect');
    } else if (lower === 'designer' || lower === 'design') {
      if (!types.includes('Designer')) types.push('Designer');
    } else if (lower === 'engineer' || lower === 'engineering') {
      if (!types.includes('Engineer')) types.push('Engineer');
    } else if (lower !== 'vendor' && lower !== 'other') {
      if (!types.includes(p)) types.push(p);
    }
  }
  return types;
}

function normalizeTaxIdType(raw: string): TaxIdType | undefined {
  const upper = raw.trim().toUpperCase();
  if (upper === 'EIN') return 'EIN';
  if (upper === 'SSN') return 'SSN';
  return undefined;
}

function sanitizeSlug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'item';
}

function parseOrgCompanyNameAndLicense(orgName: string): { companyName: string; companyLicense?: string } {
  const trimmed = orgName.trim();
  const licMatch = trimmed.match(/\s*[-–—]\s*Lic(?:ense|\.?)\s*#?\s*([A-Za-z0-9-]+)\s*$/i);
  if (licMatch) {
    return {
      companyName: trimmed.slice(0, licMatch.index).trim(),
      companyLicense: licMatch[1].trim(),
    };
  }
  return { companyName: trimmed };
}

/** Builds a clean base Db preserving workspace settings/team/skills/plugins while optionally stripping sample records. */
function prepareBaseDb(
  baseDb: Partial<Db> | undefined,
  snapshot: JobTreadSnapshot,
  cfg: JobTreadImportConfig,
): Db {
  const stripSample = cfg.stripSampleData ?? DEFAULT_JOBTREAD_CONFIG.stripSampleData;
  const parsedOrg = parseOrgCompanyNameAndLicense(snapshot.organization.name || 'My Company');
  const isBaseSample = !baseDb || baseDb.companyName === SAMPLE_COMPANY_NAME;

  const baseRaw: Record<string, unknown> = {};
  for (const list of ALL_LISTS) {
    baseRaw[list] = [];
  }

  // Always preserve workspace/company config & team from a non-sample base backup (or even sample's preferences/plugins if desired)
  if (baseDb) {
    if (!isBaseSample || !stripSample) {
      baseRaw.team = Array.isArray(baseDb.team) ? baseDb.team : [];
    }
    baseRaw.skills = Array.isArray(baseDb.skills) ? baseDb.skills : [];
    baseRaw.skillProposals = Array.isArray(baseDb.skillProposals) ? baseDb.skillProposals : [];
    baseRaw.preferences = Array.isArray(baseDb.preferences) ? baseDb.preferences : [];
    baseRaw.installedPlugins = Array.isArray(baseDb.installedPlugins) ? baseDb.installedPlugins : [];
    baseRaw.pluginProposals = Array.isArray(baseDb.pluginProposals) ? baseDb.pluginProposals : [];
    baseRaw.documentBundles = Array.isArray(baseDb.documentBundles) ? baseDb.documentBundles : [];
    baseRaw.bundleFiles = Array.isArray(baseDb.bundleFiles) ? baseDb.bundleFiles : [];
    if (baseDb.plugins) baseRaw.plugins = baseDb.plugins;
    if (baseDb.companyLook) baseRaw.companyLook = baseDb.companyLook;
    if (baseDb.documentBundle) baseRaw.documentBundle = baseDb.documentBundle;
  }

  baseRaw.companyName =
    cfg.companyName ?? (!isBaseSample && baseDb?.companyName ? baseDb.companyName : parsedOrg.companyName);
  const lic =
    cfg.companyLicense ?? (!isBaseSample && baseDb?.companyLicense ? baseDb.companyLicense : parsedOrg.companyLicense);
  if (lic) baseRaw.companyLicense = lic;

  // Phase 1 explicitly produces empty budgets, budgetLines, invoices, bills, expenses, payments, activity, notes, abouts, etc.
  return readyDb(baseRaw);
}

export function transformJobTreadSnapshot(
  snapshot: JobTreadSnapshot,
  config: JobTreadImportConfig = {},
  baseDb?: Partial<Db>,
): JobTreadImportResult {
  const includeCompletedJobs = config.includeCompletedJobs ?? DEFAULT_JOBTREAD_CONFIG.includeCompletedJobs;
  const vendorRing: 2 | 3 = config.vendorRing ?? DEFAULT_JOBTREAD_CONFIG.vendorRing;
  const vendorActiveSinceYear = config.vendorActiveSinceYear ?? DEFAULT_JOBTREAD_CONFIG.vendorActiveSinceYear;
  const textRules = config.textReplacements ?? [];

  const cfMap: Required<CustomFieldMappingConfig> = {
    ...DEFAULT_CUSTOM_FIELDS,
    ...(config.customFields ?? {}),
  };

  const statusMap = new Map<string, JobStatus | 'EXCLUDE'>();
  for (const [k, v] of Object.entries(DEFAULT_STATUS_MAP)) statusMap.set(normKey(k), v);
  for (const [k, v] of Object.entries(config.statusMap ?? {})) statusMap.set(normKey(k), v);

  const paymentMap = new Map<string, PaymentMethod>();
  for (const [k, v] of Object.entries(DEFAULT_PAYMENT_METHOD_MAP)) paymentMap.set(normKey(k), v);
  for (const [k, v] of Object.entries(config.paymentMethodMap ?? {})) paymentMap.set(normKey(k), v);

  const renameMap = new Map<string, string>();
  for (const [k, v] of Object.entries(config.accountRenames ?? {})) renameMap.set(normKey(k), v.trim());

  const soloSet = new Set((config.soloHomeownerAccounts ?? []).map((n) => normKey(n)));
  const mergeRules = config.mergeAccounts ?? [];
  const separateRules = new Map<string, SeparateContactRule>();
  for (const r of config.separateAccountForContacts ?? []) {
    separateRules.set(normKey(r.email), r);
  }
  const dropRules = config.dropContacts ?? [];

  const cleanAccountName = (raw: string): string => {
    const cleaned = applyTextCleanup(raw, textRules);
    return renameMap.get(normKey(cleaned)) ?? cleaned;
  };

  const audit: JobTreadImportAudit = {
    organization: snapshot.organization,
    extractedAt: snapshot.extractedAt,
    configSummary: { includeCompletedJobs, vendorRing, vendorActiveSinceYear },
    importedJobs: { open: [], completed: [] },
    excludedJobs: [],
    customerAccounts: [],
    soloHomeowners: [],
    mergedAccounts: [],
    separatedPros: [],
    importedVendors: [],
    excludedVendors: [],
    deduplicatedPeople: [],
    droppedContacts: [],
    openJobVendorLinks: 0,
    vendorComplianceSummary: {
      withLicense: 0,
      withPaymentMethod: 0,
      withTaxId: 0,
      withBankDetails: 0,
      withW9True: 0,
      withInsuranceExpiry: 0,
    },
  };

  // Index accounts and contacts from snapshot
  const jtAccountById = new Map<string, JobTreadAccount>();
  for (const a of snapshot.accounts) jtAccountById.set(a.id, a);

  const jtContactsByAccountId = new Map<string, JobTreadContact[]>();
  for (const c of snapshot.contacts) {
    const aid = c.account?.id;
    if (!aid) continue;
    const list = jtContactsByAccountId.get(aid) ?? [];
    list.push(c);
    jtContactsByAccountId.set(aid, list);
  }

  // ── 1. Classify & import Jobs ───────────────────────────────────────────────────────────
  const importedJobs: Job[] = [];
  const openJobIds = new Set<string>(); // JT job IDs
  const includedJobByJtId = new Map<string, { btJob: Job; jtJob: JobTreadJob; isOpen: boolean }>();
  const includedCustomerAccountIds = new Set<string>(); // JT account IDs referenced by included jobs

  for (const j of snapshot.jobs) {
    const rawStatus = readCustomText(j.customFieldValues, cfMap.jobStatus);
    const mapped = rawStatus ? statusMap.get(normKey(rawStatus)) : undefined;
    const jobName = applyTextCleanup(j.name, textRules);
    const label = j.number ? `#${j.number} ${jobName}` : jobName;

    let resolvedStatus: JobStatus | null = null;
    if (mapped === 'EXCLUDE') {
      audit.excludedJobs.push({ id: j.id, name: label, detail: `Status "${rawStatus}" excluded` });
      continue;
    }
    if (j.closedOn && mapped !== 'Completed') {
      audit.excludedJobs.push({
        id: j.id,
        name: label,
        detail: `Closed job (${parseIsoDatePrefix(j.closedOn)}) with non-won status "${rawStatus || 'none'}"`,
      });
      continue;
    }
    if (mapped) {
      resolvedStatus = mapped;
    } else {
      audit.excludedJobs.push({
        id: j.id,
        name: label,
        detail: rawStatus ? `Unmapped status "${rawStatus}"` : 'No Status field set',
      });
      continue;
    }

    const isCompleted = resolvedStatus === 'Completed';
    if (isCompleted && !includeCompletedJobs) {
      audit.excludedJobs.push({ id: j.id, name: label, detail: 'Completed history excluded (--no-include-completed-jobs)' });
      continue;
    }

    const total = Math.round(((j.projectedPrice ?? j.projectedPriceWithTax ?? 0) || 0) * 100) / 100;
    const projectedCost = isCompleted
      ? 0
      : Math.round(((j.projectedCost ?? j.actualCost ?? 0) || 0) * 100) / 100;

    const btJob: Job = {
      id: `jt-job-${j.id}`,
      name: jobName,
      address: formatLocationAddress(j.location, textRules),
      status: resolvedStatus,
      total,
      projectedCost,
      start: parseIsoDatePrefix(j.createdAt),
      end: isCompleted ? parseIsoDatePrefix(j.closedOn) : '',
      progress: isCompleted ? 100 : 0,
    };

    importedJobs.push(btJob);
    includedJobByJtId.set(j.id, { btJob, jtJob: j, isOpen: !isCompleted });
    if (!isCompleted) openJobIds.add(j.id);

    const custAccId = j.location?.account?.id;
    if (custAccId) includedCustomerAccountIds.add(custAccId);

    const bucket = isCompleted ? audit.importedJobs.completed : audit.importedJobs.open;
    bucket.push({
      id: btJob.id,
      name: label,
      detail: `${resolvedStatus} · total $${total.toLocaleString('en-US')}${!isCompleted && projectedCost ? ` · projected cost $${projectedCost.toLocaleString('en-US')}` : ''}`,
    });
  }

  // ── 2. Index document activity for vendor rings and open-job vendor links ──────────────
  const vendorOpenJobs = new Map<string, Set<string>>(); // jtAccountId -> Set<jtJobId>
  const vendorRecentDocYears = new Map<string, number>(); // jtAccountId -> latest year

  for (const doc of snapshot.documents) {
    const aid = doc.account?.id;
    if (!aid) continue;
    const acc = jtAccountById.get(aid);
    const accType = normKey(doc.account?.type ?? acc?.type);
    if (accType !== 'vendor') continue;

    const y = parseYear(doc.issueDate) ?? parseYear(doc.createdAt);
    if (y !== null) {
      const prev = vendorRecentDocYears.get(aid) ?? 0;
      if (y > prev) vendorRecentDocYears.set(aid, y);
    }

    const jid = doc.job?.id;
    if (jid && openJobIds.has(jid)) {
      const set = vendorOpenJobs.get(aid) ?? new Set<string>();
      set.add(jid);
      vendorOpenJobs.set(aid, set);
    }
  }

  // ── 3. Filter Vendor Accounts by Ring ───────────────────────────────────────────────────
  const includedVendorAccountIds = new Set<string>();
  const vendorReasonByJtId = new Map<string, string>();

  for (const a of snapshot.accounts) {
    if (normKey(a.type) !== 'vendor') continue;
    const cleanedName = cleanAccountName(a.name);

    if (a.archivedAt) {
      audit.excludedVendors.push({ id: a.id, name: cleanedName, detail: `Archived (${parseIsoDatePrefix(a.archivedAt)})` });
      continue;
    }

    const onOpenJob = (vendorOpenJobs.get(a.id)?.size ?? 0) > 0;
    const latestYear = vendorRecentDocYears.get(a.id) ?? null;
    const recentActive = latestYear !== null && latestYear >= vendorActiveSinceYear;
    const rawSubType = readCustomText(a.customFieldValues, cfMap.accountTypes);
    const subTypes = normalizeVendorSubTypes(rawSubType);
    const taggedSubOrSupplier = subTypes.includes('Subcontractor') || subTypes.includes('Supplier');
    const savedContacts = jtContactsByAccountId.get(a.id)?.length ?? 0;

    const reasons: string[] = [];
    if (onOpenJob) reasons.push(`open-job (${vendorOpenJobs.get(a.id)!.size})`);
    if (recentActive) reasons.push(`active ${latestYear}`);
    if (taggedSubOrSupplier) reasons.push(subTypes.filter((t) => t !== 'Vendor').join('/'));

    const qualifiesRing2 = onOpenJob || recentActive || taggedSubOrSupplier;
    const qualifiesRing3 = qualifiesRing2 || savedContacts > 0;

    if (qualifiesRing2 || (vendorRing === 3 && qualifiesRing3)) {
      if (!qualifiesRing2 && savedContacts > 0) reasons.push(`${savedContacts} saved contact${savedContacts === 1 ? '' : 's'}`);
      includedVendorAccountIds.add(a.id);
      vendorReasonByJtId.set(a.id, reasons.join(', '));
    } else {
      audit.excludedVendors.push({
        id: a.id,
        name: cleanedName,
        detail:
          vendorRing === 2 && savedContacts > 0
            ? `Ring 3 contact-only vendor (${savedContacts} contacts) excluded under Ring 2`
            : 'Bare retail/inactive stub (no open job, no recent docs, not Subcontractor/Supplier, no contacts)',
      });
    }
  }

  // ── 4. Resolve Account Merges (dual-role accounts like Vendor + Customer) ──────────────
  // Map any JT account ID that is merged into another JT account ID -> canonical JT account ID
  const mergeTargetBySourceJtId = new Map<string, string>();
  const extraTypesByCanonicalJtId = new Map<string, string[]>();

  const includedAllJtAccountIds = new Set<string>([...includedCustomerAccountIds, ...includedVendorAccountIds]);

  for (const rule of mergeRules) {
    const intoKey = normKey(cleanAccountName(rule.into));
    const fromKeys = new Set(rule.from.map((n) => normKey(cleanAccountName(n))));
    fromKeys.add(intoKey);

    const matchingAccounts = [...includedAllJtAccountIds]
      .map((id) => jtAccountById.get(id))
      .filter((a): a is JobTreadAccount => Boolean(a))
      .filter((a) => fromKeys.has(normKey(cleanAccountName(a.name))));

    if (matchingAccounts.length < 2) continue;

    // Prefer vendor account or the exact `into` name as canonical ID
    matchingAccounts.sort((a, b) => {
      const aExact = normKey(cleanAccountName(a.name)) === intoKey ? 0 : 1;
      const bExact = normKey(cleanAccountName(b.name)) === intoKey ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aVend = normKey(a.type) === 'vendor' ? 0 : 1;
      const bVend = normKey(b.type) === 'vendor' ? 0 : 1;
      if (aVend !== bVend) return aVend - bVend;
      return a.id.localeCompare(b.id);
    });

    const canonical = matchingAccounts[0];
    const sources = matchingAccounts.slice(1);
    for (const src of sources) {
      mergeTargetBySourceJtId.set(src.id, canonical.id);
    }
    if (rule.addTypes?.length) {
      extraTypesByCanonicalJtId.set(canonical.id, rule.addTypes);
    }
    audit.mergedAccounts.push({
      id: `jt-acc-${canonical.id}`,
      name: cleanAccountName(rule.into),
      detail: `Merged ${matchingAccounts.map((m) => `${m.name} [${m.type}:${m.id}]`).join(' + ')}`,
    });
  }

  const resolveCanonicalJtAccountId = (jtId: string): string => mergeTargetBySourceJtId.get(jtId) ?? jtId;

  // Group JT accounts by canonical ID
  const jtAccountsByCanonicalId = new Map<string, JobTreadAccount[]>();
  for (const jtId of includedAllJtAccountIds) {
    const acc = jtAccountById.get(jtId);
    if (!acc) continue;
    const canonId = resolveCanonicalJtAccountId(jtId);
    const list = jtAccountsByCanonicalId.get(canonId) ?? [];
    list.push(acc);
    jtAccountsByCanonicalId.set(canonId, list);
  }

  // ── 5. Build Accounts (skipping solo-homeowner wrapper accounts) ────────────────────────
  const btAccounts: Account[] = [];
  const btAccountById = new Map<string, Account>();
  const soloJtAccountIds = new Set<string>(); // JT canonical account IDs omitted as standalone Person

  const sortedCanonicalIds = [...jtAccountsByCanonicalId.keys()].sort((a, b) => {
    const na = cleanAccountName(jtAccountById.get(a)?.name ?? a);
    const nb = cleanAccountName(jtAccountById.get(b)?.name ?? b);
    return na.localeCompare(nb);
  });

  const usedAccountNames = new Set<string>();

  for (const canonId of sortedCanonicalIds) {
    const group = jtAccountsByCanonicalId.get(canonId)!;
    const primaryJt = jtAccountById.get(canonId) ?? group[0];
    const displayName = cleanAccountName(primaryJt.name);
    const isMerged = group.length > 1;
    const isCustomer = group.some((g) => includedCustomerAccountIds.has(g.id));
    const isVendor = group.some((g) => includedVendorAccountIds.has(g.id));

    // Solo homeowner check: only when pure Customer (not Vendor/merged) and listed in soloHomeownerAccounts
    if (isCustomer && !isVendor && !isMerged && soloSet.has(normKey(displayName))) {
      soloJtAccountIds.add(canonId);
      continue;
    }

    // Merge types across all accounts in group
    const types: string[] = [];
    const addType = (t: string) => {
      if (t && !types.includes(t)) types.push(t);
    };
    for (const g of group) {
      if (includedVendorAccountIds.has(g.id)) {
        const rawSub = readCustomText(g.customFieldValues, cfMap.accountTypes);
        for (const t of normalizeVendorSubTypes(rawSub)) addType(t);
      }
      if (includedCustomerAccountIds.has(g.id)) {
        addType('Customer');
      }
    }
    for (const extra of extraTypesByCanonicalJtId.get(canonId) ?? []) addType(extra);

    // Collect contact & compliance fields across group (prefer vendor record first for compliance fields)
    const orderedGroup = [...group].sort((a, b) => (normKey(a.type) === 'vendor' ? 0 : 1) - (normKey(b.type) === 'vendor' ? 0 : 1));
    const firstText = (fields: readonly string[]) => {
      for (const g of orderedGroup) {
        const val = readCustomText(g.customFieldValues, fields);
        if (val) return val;
      }
      return '';
    };
    const firstBool = (fields: readonly string[]) => {
      for (const g of orderedGroup) {
        const val = readCustomBool(g.customFieldValues, fields);
        if (val !== undefined) return val;
      }
      return undefined;
    };
    const firstDate = (fields: readonly string[]) => {
      for (const g of orderedGroup) {
        const val = readCustomDate(g.customFieldValues, fields);
        if (val) return val;
      }
      return undefined;
    };

    const email = firstText(cfMap.email);
    const phone = firstText(cfMap.phone);
    const address = orderedGroup.map((g) => formatLocationAddress(g.primaryLocation, textRules)).find(Boolean) ?? '';
    const trade = firstText(cfMap.trade) || undefined;
    const licenseNumber = firstText(cfMap.licenseNumber) || undefined;
    const rawPay = firstText(cfMap.preferredPaymentMethod);
    const preferredPaymentMethod = rawPay ? paymentMap.get(normKey(rawPay)) : undefined;
    const taxIdType = normalizeTaxIdType(firstText(cfMap.taxIdType));
    const taxId = firstText(cfMap.taxId) || undefined;
    const bankRoutingNumber = firstText(cfMap.bankRoutingNumber) || undefined;
    const bankAccountNumber = firstText(cfMap.bankAccountNumber) || undefined;
    const w9OnFile = firstBool(cfMap.w9OnFile);
    const insuranceExpiry = firstDate(cfMap.insuranceExpiry);

    // Guarantee unique account name inside BuildTrack
    let finalName = displayName;
    if (usedAccountNames.has(normKey(finalName))) {
      finalName = `${displayName} (${isVendor ? 'Vendor' : 'Customer'})`;
    }
    usedAccountNames.add(normKey(finalName));

    const btAcc: Account = {
      id: `jt-acc-${canonId}`,
      name: finalName,
      types,
      phone,
      email,
      address,
      notes: '',
      color: ACCOUNT_COLORS[btAccounts.length % ACCOUNT_COLORS.length],
      ...(trade ? { trade } : {}),
      ...(licenseNumber ? { licenseNumber } : {}),
      ...(preferredPaymentMethod ? { preferredPaymentMethod } : {}),
      ...(taxIdType ? { taxIdType } : {}),
      ...(taxId ? { taxId } : {}),
      ...(bankRoutingNumber ? { bankRoutingNumber } : {}),
      ...(bankAccountNumber ? { bankAccountNumber } : {}),
      ...(w9OnFile !== undefined ? { w9OnFile } : {}),
      ...(insuranceExpiry ? { insuranceExpiry } : {}),
    };

    btAccounts.push(btAcc);
    btAccountById.set(btAcc.id, btAcc);

    if (isVendor) {
      if (licenseNumber) audit.vendorComplianceSummary.withLicense++;
      if (preferredPaymentMethod) audit.vendorComplianceSummary.withPaymentMethod++;
      if (taxId) audit.vendorComplianceSummary.withTaxId++;
      if (bankRoutingNumber || bankAccountNumber) audit.vendorComplianceSummary.withBankDetails++;
      if (w9OnFile === true) audit.vendorComplianceSummary.withW9True++;
      if (insuranceExpiry) audit.vendorComplianceSummary.withInsuranceExpiry++;
      audit.importedVendors.push({
        id: btAcc.id,
        name: btAcc.name,
        detail: `${types.join(', ')}${trade ? ` · ${trade}` : ''} · via ${vendorReasonByJtId.get(canonId) ?? 'merged'}`,
      });
    }
    if (isCustomer) {
      audit.customerAccounts.push({
        id: btAcc.id,
        name: btAcc.name,
        detail: types.join(', '),
      });
    }
  }

  // ── 6. Build People, Memberships, Separated Pros & Deduplicated Emails ─────────────────
  const btPeople: Person[] = [];
  const btPersonById = new Map<string, Person>();
  const personIdByEmail = new Map<string, string>(); // normalized email -> btPerson.id
  const btMemberships: Membership[] = [];
  const membershipKeys = new Set<string>();
  const soloPersonIdByJtAccountId = new Map<string, string>(); // canonical JT account ID -> btPerson.id
  const separatedProsBySourceJtAccountId = new Map<string, Array<{ accountId: string; personId: string; role: string }>>();

  const addMembership = (personId: string, accountId: string, title: string, primary: boolean) => {
    const key = `${personId}::${accountId}`;
    if (membershipKeys.has(key)) return;
    membershipKeys.add(key);
    const hasExistingPrimary = btMemberships.some((m) => m.accountId === accountId && m.primary);
    btMemberships.push({
      id: `jt-mem-${personId}-${accountId}`,
      personId,
      accountId,
      title: title.trim(),
      primary: primary && !hasExistingPrimary,
    });
  };

  const ensureSeparatedAccount = (rule: SeparateContactRule): Account => {
    const id = `jt-acc-sep-${sanitizeSlug(rule.accountName)}`;
    const existing = btAccountById.get(id);
    if (existing) return existing;
    const acc: Account = {
      id,
      name: applyTextCleanup(rule.accountName, textRules),
      types: [...rule.accountTypes],
      phone: '',
      email: rule.email.trim(),
      address: '',
      notes: '',
      color: ACCOUNT_COLORS[btAccounts.length % ACCOUNT_COLORS.length],
    };
    btAccounts.push(acc);
    btAccountById.set(acc.id, acc);
    return acc;
  };

  // Determine jobs associated with each JT account (for jobNumber drop checks)
  const jobNumbersByJtAccountId = new Map<string, Set<string>>();
  for (const { jtJob } of includedJobByJtId.values()) {
    const aid = jtJob.location?.account?.id;
    if (aid && jtJob.number) {
      const set = jobNumbersByJtAccountId.get(aid) ?? new Set<string>();
      set.add(String(jtJob.number));
      jobNumbersByJtAccountId.set(aid, set);
    }
  }

  const shouldDropContact = (c: JobTreadContact, cleanedName: string, email: string): DropContactRule | undefined => {
    const acctJobNums = c.account?.id ? jobNumbersByJtAccountId.get(c.account.id) : undefined;
    return dropRules.find((r) => {
      if (r.email && normKey(r.email) !== normKey(email)) return false;
      if (r.name && normKey(r.name) !== normKey(cleanedName)) return false;
      if (r.jobNumber && (!acctJobNums || !acctJobNums.has(String(r.jobNumber)))) return false;
      return Boolean(r.email || r.name);
    });
  };

  // Process contacts belonging to any included JT account
  const relevantContacts = snapshot.contacts
    .filter((c) => c.account?.id && includedAllJtAccountIds.has(c.account.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const c of relevantContacts) {
    const srcJtAccId = c.account!.id;
    const canonJtAccId = resolveCanonicalJtAccountId(srcJtAccId);
    const email = readCustomText(c.customFieldValues, cfMap.email);
    const phone = readCustomText(c.customFieldValues, cfMap.phone);
    const rawFullName = [c.firstName, c.lastName].filter(Boolean).join(' ') || c.name || '';
    const cleanedFull = applyTextCleanup(rawFullName, textRules);

    const dropHit = shouldDropContact(c, cleanedFull, email);
    if (dropHit) {
      audit.droppedContacts.push({
        id: c.id,
        name: cleanedFull || email || c.id,
        detail: dropHit.reason ?? `Matched drop rule (${[dropHit.name, dropHit.email, dropHit.jobNumber ? `#${dropHit.jobNumber}` : ''].filter(Boolean).join(', ')})`,
      });
      continue;
    }

    const { firstName, lastName } =
      c.firstName && !textRules.some((r) => c.firstName!.includes(r.from) || (c.lastName ?? '').includes(r.from))
        ? { firstName: applyTextCleanup(c.firstName, textRules), lastName: applyTextCleanup(c.lastName, textRules) }
        : splitName(cleanedFull);

    if (!firstName && !email) continue;

    // Deduplicate by email when present
    const normEmail = normKey(email);
    let personId: string;
    if (normEmail && personIdByEmail.has(normEmail)) {
      personId = personIdByEmail.get(normEmail)!;
      const existingPerson = btPersonById.get(personId)!;
      if (!existingPerson.phone && phone) existingPerson.phone = phone;
      audit.deduplicatedPeople.push({
        id: personId,
        name: `${existingPerson.firstName} ${existingPerson.lastName}`.trim(),
        detail: `Deduped contact ${c.id} (${email}) under ${c.account?.name ?? srcJtAccId}`,
      });
    } else {
      personId = `jt-per-${c.id}`;
      const p: Person = {
        id: personId,
        firstName: firstName || email.split('@')[0],
        lastName,
        email,
        phone,
        address: '',
        notes: '',
        color: colorFor(`${firstName} ${lastName}`.trim() || email),
      };
      btPeople.push(p);
      btPersonById.set(p.id, p);
      if (normEmail) personIdByEmail.set(normEmail, p.id);
    }

    // Check if this contact should be separated into their own pro Account (e.g. Designer)
    const sepRule = normEmail ? separateRules.get(normEmail) : undefined;
    if (sepRule) {
      const sepAcc = ensureSeparatedAccount(sepRule);
      addMembership(personId, sepAcc.id, sepRule.title ?? c.title ?? sepRule.jobRole, true);
      const list = separatedProsBySourceJtAccountId.get(canonJtAccId) ?? [];
      list.push({ accountId: sepAcc.id, personId, role: sepRule.jobRole });
      separatedProsBySourceJtAccountId.set(canonJtAccId, list);
      audit.separatedPros.push({
        id: sepAcc.id,
        name: `${cleanedFull} → ${sepAcc.name}`,
        detail: `Detached from ${c.account?.name ?? srcJtAccId} as ${sepRule.jobRole}`,
      });
      continue;
    }

    // Solo homeowner account: attach person directly (no wrapper Account)
    if (soloJtAccountIds.has(canonJtAccId)) {
      const jtAcc = jtAccountById.get(canonJtAccId);
      const p = btPersonById.get(personId)!;
      if (!p.address && jtAcc?.primaryLocation) {
        p.address = formatLocationAddress(jtAcc.primaryLocation, textRules);
      }
      if (!soloPersonIdByJtAccountId.has(canonJtAccId)) {
        soloPersonIdByJtAccountId.set(canonJtAccId, personId);
        audit.soloHomeowners.push({
          id: personId,
          name: `${p.firstName} ${p.lastName}`.trim(),
          detail: `Standalone Person (omitted redundant wrapper Account "${jtAcc?.name ?? canonJtAccId}")`,
        });
      }
      continue;
    }

    const btAccId = `jt-acc-${canonJtAccId}`;
    if (btAccountById.has(btAccId)) {
      const jtAcc = jtAccountById.get(srcJtAccId);
      const isPrimary = jtAcc?.primaryContact?.id === c.id;
      addMembership(personId, btAccId, applyTextCleanup(c.title, textRules), isPrimary);
    }
  }

  // Fallback for any solo homeowner account that had zero contacts in JobTread: synthesize Person from account name
  for (const canonJtAccId of soloJtAccountIds) {
    if (soloPersonIdByJtAccountId.has(canonJtAccId)) continue;
    const jtAcc = jtAccountById.get(canonJtAccId);
    if (!jtAcc) continue;
    const cleaned = cleanAccountName(jtAcc.name);
    const { firstName, lastName } = splitName(cleaned);
    const personId = `jt-per-solo-${canonJtAccId}`;
    const p: Person = {
      id: personId,
      firstName,
      lastName,
      email: readCustomText(jtAcc.customFieldValues, cfMap.email),
      phone: readCustomText(jtAcc.customFieldValues, cfMap.phone),
      address: formatLocationAddress(jtAcc.primaryLocation, textRules),
      notes: '',
      color: colorFor(cleaned),
    };
    btPeople.push(p);
    btPersonById.set(p.id, p);
    soloPersonIdByJtAccountId.set(canonJtAccId, personId);
    audit.soloHomeowners.push({
      id: personId,
      name: cleaned,
      detail: 'Standalone Person synthesized from solo homeowner account (no contact row)',
    });
  }

  // Ensure every account with members has a primary contact marked
  for (const acc of btAccounts) {
    const members = btMemberships.filter((m) => m.accountId === acc.id);
    if (members.length > 0 && !members.some((m) => m.primary)) {
      members[0].primary = true;
    }
  }

  // ── 7. Build JobLinks (Customers, Separated Pros, and Open-Job Vendors) ────────────────
  const btJobLinks: JobLink[] = [];
  const jobLinkKeys = new Set<string>();

  const addJobLink = (jobId: string, partyId: string, role: string): boolean => {
    const key = `${jobId}::${partyId}::${normKey(role)}`;
    if (jobLinkKeys.has(key)) return false;
    jobLinkKeys.add(key);
    btJobLinks.push({
      id: `jt-link-${jobId}-${partyId}-${sanitizeSlug(role)}`,
      jobId,
      partyId,
      role,
    });
    return true;
  };

  for (const { btJob, jtJob } of includedJobByJtId.values()) {
    const rawCustId = jtJob.location?.account?.id;
    if (!rawCustId) continue;
    const canonId = resolveCanonicalJtAccountId(rawCustId);

    if (soloJtAccountIds.has(canonId)) {
      const pid = soloPersonIdByJtAccountId.get(canonId);
      if (pid) addJobLink(btJob.id, pid, 'Customer');
    } else {
      const accId = `jt-acc-${canonId}`;
      if (btAccountById.has(accId)) {
        addJobLink(btJob.id, accId, 'Customer');
        // Also link primary/household members on the job, matching BuildTrack sample conventions
        for (const m of btMemberships.filter((x) => x.accountId === accId)) {
          addJobLink(btJob.id, m.personId, 'Customer');
        }
      }
    }

    // Link any separated pros (e.g. Designer) back to this job with their pro role
    for (const sep of separatedProsBySourceJtAccountId.get(canonId) ?? []) {
      addJobLink(btJob.id, sep.accountId, sep.role);
      addJobLink(btJob.id, sep.personId, sep.role);
    }
  }

  // Link open-job vendors to their respective open Jobs
  for (const [jtVendorId, jtJobSet] of vendorOpenJobs.entries()) {
    if (!includedVendorAccountIds.has(jtVendorId)) continue;
    const canonVendorId = resolveCanonicalJtAccountId(jtVendorId);
    const accId = `jt-acc-${canonVendorId}`;
    const acc = btAccountById.get(accId);
    if (!acc) continue;
    const role = acc.types.includes('Subcontractor')
      ? 'Subcontractor'
      : acc.types.includes('Supplier')
        ? 'Supplier'
        : acc.types.includes('Designer')
          ? 'Designer'
          : acc.types.includes('Architect')
            ? 'Architect'
            : acc.types.includes('Engineer')
              ? 'Engineer'
              : 'Subcontractor';
    for (const jtJobId of jtJobSet) {
      const entry = includedJobByJtId.get(jtJobId);
      if (!entry || !entry.isOpen) continue;
      if (addJobLink(entry.btJob.id, accId, role)) {
        audit.openJobVendorLinks++;
      }
    }
  }

  // ── 8. Assemble final BuildTrack Db (+ optional Phase 2 cost codes & budgets) ──────────
  const base = prepareBaseDb(baseDb, snapshot, config);
  let db: Db = {
    ...base,
    jobs: importedJobs,
    accounts: btAccounts,
    people: btPeople,
    memberships: btMemberships,
    jobLinks: btJobLinks,
  };

  if (snapshot.costCodes?.length || snapshot.customerOrders?.length) {
    const jobNumberByJtId = new Map<string, string>();
    for (const j of snapshot.jobs) {
      if (j.number != null) jobNumberByJtId.set(j.id, String(j.number));
    }
    const phase2 = transformJobTreadBudgets({
      db,
      extractedAt: snapshot.extractedAt,
      costCodes: snapshot.costCodes,
      customerOrders: snapshot.customerOrders,
      textRules,
      options: config,
      jobNumberByJtId,
    });
    audit.budgets = phase2.audit;

    // Keep each job's headline contract total in sync with its imported approved budgets
    const linesByBud = new Map<string, typeof phase2.budgetLines>();
    for (const l of phase2.budgetLines) {
      const arr = linesByBud.get(l.budgetId) ?? [];
      arr.push(l);
      linesByBud.set(l.budgetId, arr);
    }
    const updatedJobs = db.jobs.map((job) => {
      const approved = phase2.budgets.filter((b) => b.jobId === job.id && b.status === 'Approved');
      if (!approved.length) return job;
      const totalCents = approved.reduce((s, b) => s + Math.round(EXACT.totals(linesByBud.get(b.id) ?? []).price * 100), 0);
      const costCents = approved.reduce((s, b) => s + Math.round(EXACT.totals(linesByBud.get(b.id) ?? []).cost * 100), 0);
      return {
        ...job,
        total: totalCents / 100,
        projectedCost: job.status === 'Completed' ? job.projectedCost : costCents / 100,
      };
    });

    db = {
      ...db,
      jobs: updatedJobs,
      costCodes: phase2.costCodes,
      budgets: phase2.budgets,
      budgetLines: phase2.budgetLines,
    };
  }

  return { db, audit };
}

export function renderJobTreadAuditMarkdown(result: JobTreadImportResult): string {
  const { db, audit } = result;
  const lines: string[] = [];

  const phaseLabel = audit.budgets && db.budgets.length > 0 ? 'Phase 1 + 2 (Proposals & Change Orders)' : 'Phase 1';
  lines.push(`# JobTread → BuildTrack ${phaseLabel} Migration Audit`);
  lines.push('');
  lines.push(`- **Organization:** ${audit.organization.name} (\`${audit.organization.id}\`)`);
  lines.push(`- **Snapshot extracted:** ${audit.extractedAt}`);
  lines.push(`- **Company in backup:** ${db.companyName}${db.companyLicense ? ` (Lic. ${db.companyLicense})` : ''}`);
  lines.push(`- **Options:** \`includeCompletedJobs=${audit.configSummary.includeCompletedJobs}\`, \`vendorRing=${audit.configSummary.vendorRing}\`, \`vendorActiveSinceYear=${audit.configSummary.vendorActiveSinceYear}\``);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push('| Collection | Count |');
  lines.push('| --- | ---: |');
  lines.push(`| Jobs (open) | ${audit.importedJobs.open.length} |`);
  lines.push(`| Jobs (completed history) | ${audit.importedJobs.completed.length} |`);
  lines.push(`| Accounts (total) | ${db.accounts.length} |`);
  lines.push(`| Customer Accounts | ${audit.customerAccounts.length} |`);
  lines.push(`| Solo Homeowner People (no wrapper Account) | ${audit.soloHomeowners.length} |`);
  lines.push(`| Vendor Accounts | ${audit.importedVendors.length} |`);
  lines.push(`| People (total) | ${db.people.length} |`);
  lines.push(`| Memberships | ${db.memberships.length} |`);
  lines.push(`| JobLinks (total / open-job vendors) | ${db.jobLinks.length} / ${audit.openJobVendorLinks} |`);
  lines.push(`| Cost Codes | ${db.costCodes.length} |`);
  lines.push(`| Budgets (Proposals / Change Orders / Selections-as-CO) | ${db.budgets.length} (${audit.budgets ? `${audit.budgets.proposalsImported} / ${audit.budgets.changeOrdersImported - audit.budgets.selectionsAsChangeOrders} / ${audit.budgets.selectionsAsChangeOrders}` : '0 / 0 / 0'}) |`);
  lines.push(`| Budget Lines (Allowance lines) | ${db.budgetLines.length} (${audit.budgets?.allowanceLinesTagged ?? 0}) |`);
  lines.push(`| Invoices / Bills / Expenses | ${db.invoices.length} / ${db.bills.length} / ${db.expenses.length} |`);
  lines.push('');

  const vcs = audit.vendorComplianceSummary;
  lines.push('### Vendor Payment & Compliance Coverage');
  lines.push('');
  lines.push(`- License #: **${vcs.withLicense}**`);
  lines.push(`- Preferred Payment Method: **${vcs.withPaymentMethod}**`);
  lines.push(`- Tax ID (EIN/SSN): **${vcs.withTaxId}**`);
  lines.push(`- Bank Routing/Account Details: **${vcs.withBankDetails}**`);
  lines.push(`- W-9 on file: **${vcs.withW9True}**`);
  lines.push(`- COI / Insurance Expiry: **${vcs.withInsuranceExpiry}**`);
  lines.push('');

  const writeList = (heading: string, items: AuditEntry[]) => {
    lines.push(`## ${heading} (${items.length})`);
    lines.push('');
    if (!items.length) {
      lines.push('_None._');
      lines.push('');
      return;
    }
    for (const item of items) {
      lines.push(`- **${item.name}** (\`${item.id}\`) — ${item.detail}`);
    }
    lines.push('');
  };

  writeList('Imported Open Jobs', audit.importedJobs.open);
  writeList('Imported Completed History Jobs', audit.importedJobs.completed);
  if (audit.budgets) {
    writeList('Imported Proposals, Change Orders & Selections', audit.budgets.importedBudgets);
    writeList('Budget Notes & Edge Cases', audit.budgets.budgetNotes);
    writeList('Skipped Customer Orders', audit.budgets.skippedBudgets);
  }
  writeList('Merged Dual-Role Accounts', audit.mergedAccounts);
  writeList('Solo Homeowners (Standalone People)', audit.soloHomeowners);
  writeList('Separated Pro Contacts', audit.separatedPros);
  writeList('Deduplicated Contacts (Shared Email → 1 Person)', audit.deduplicatedPeople);
  writeList('Dropped Contacts', audit.droppedContacts);
  writeList('Imported Customer Accounts', audit.customerAccounts);
  writeList('Imported Vendor Accounts', audit.importedVendors);
  writeList('Excluded Jobs', audit.excludedJobs);
  writeList('Excluded Vendors', audit.excludedVendors);

  return lines.join('\n');
}
