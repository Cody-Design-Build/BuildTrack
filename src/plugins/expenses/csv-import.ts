// Pure CSV parser, column auto-mapper, matcher, and import planner for direct costs (expenses).
// Never imports React or the store; zero external dependencies.
import type { Db } from '../../data';
import type { CostCode } from '../../core/money-in/types';
import { normalizeCostCodeNumber } from '../../core/money-in/cost-codes';
import type { Expense } from '../../core/money-out/types';
import { isVendor, round2, uid } from '../../model';
import { billLabel } from '../../core/money-out/bills';
import { createExpense, isValidYmd } from './expenses';
import { suggestVendorCostCode } from './workbench';

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

export interface ExpenseCsvMapping {
  date: number | null;
  amount: number | null;
  description: number | null;
  costCode: number | null;
  vendor: number | null;
  job: number | null;
}

export type CostCodeMatchKind =
  | 'exact-id'
  | 'exact-number'
  | 'prefix-number'
  | 'normalized-number'
  | 'name'
  | 'vendor-suggest'
  | 'default'
  | 'override'
  | 'none';

export type PlannedExpenseStatus = 'ready' | 'duplicate' | 'bill_payment_match' | 'unmapped' | 'error';

export interface PlannedExpenseRow {
  /** 1-based data row index (first row after CSV header is 1). */
  rowIndex: number;
  status: PlannedExpenseStatus;
  error?: string;
  isDuplicate: boolean;
  isBillPaymentMatch: boolean;
  matchedBillId?: string;
  matchedBillLabel?: string;
  matchedPaymentDate?: string;
  unmappedCode: boolean;
  costCodeMatchedBy: CostCodeMatchKind;
  rawDate: string;
  rawAmount: string;
  rawDescription: string;
  rawCostCode: string;
  rawVendor: string;
  rawJob: string;
  jobId: string;
  costCodeId: string;
  date: string;
  amount: number | null;
  vendorId: string;
  description: string;
}

export interface ExpenseCsvImportOptions {
  /** Target or fallback job id when a row has no job column value (or when lockJob is true). */
  jobId?: string;
  /** Always force all rows onto `jobId`, ignoring any CSV Job column. */
  lockJob?: boolean;
  /** Fallback cost code id when a row's cost code is blank or unrecognized. */
  defaultCostCodeId?: string;
  /** Negate parsed amounts (for bank/card CSVs where expenses are negative). */
  flipSign?: boolean;
  /** Skip rows matching an existing expense or a vendor bill payment within ±5 days. Defaults to true. */
  skipDuplicates?: boolean;
  /** Allow rows missing Job or Cost code to import into Needs coding. Defaults to true on company-wide import (no jobId / lockJob). */
  allowUncoded?: boolean;
  /** Explicit column index overrides merged over auto-detected column mapping. */
  mapping?: Partial<ExpenseCsvMapping>;
  /** Per-row costCodeId overrides keyed by 1-based rowIndex. */
  rowCostCodeOverrides?: Record<number, string>;
  /** Per-row jobId overrides keyed by 1-based rowIndex. */
  rowJobOverrides?: Record<number, string>;
}

export interface ExpenseCsvImportPlan {
  headers: string[];
  mapping: ExpenseCsvMapping;
  rows: PlannedExpenseRow[];
  validCount: number;
  duplicateCount: number;
  billPaymentMatchCount: number;
  errorCount: number;
  unmappedCount: number;
  totalAmount: number;
  allowUncoded: boolean;
}

export interface StructuredExpenseImportItem {
  jobId?: string;
  job?: string;
  costCodeId?: string;
  costCode?: string;
  date: string;
  amount: number | string;
  description?: string;
  vendorId?: string;
  vendor?: string;
}

/**
 * RFC-4180 CSV parser supporting UTF-8 BOM, CRLF/LF line endings, quoted fields with embedded
 * commas or newlines, escaped `""` quotes, and blank-line skipping.
 */
export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const pushRow = () => {
    row.push(field);
    field = '';
    if (row.some((cell) => cell.trim() !== '')) {
      records.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    pushRow();
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const [rawHeaders, ...dataRows] = records;
  const headers = rawHeaders.map((h) => h.trim());
  return { headers, rows: dataRows };
}

const normalizeHeader = (header: string): string =>
  header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const HEADER_RULES: {
  field: keyof ExpenseCsvMapping;
  exact: readonly string[];
  contains: readonly string[];
  exclude?: readonly string[];
}[] = [
  {
    field: 'date',
    exact: ['date', 'txn date', 'transaction date', 'post date', 'posting date', 'posted date', 'purchase date', 'expense date', 'trans date'],
    contains: ['date'],
  },
  {
    field: 'costCode',
    exact: ['cost code', 'costcode', 'code', 'csi', 'csi code', 'category', 'trade', 'gl code', 'gl', 'budget code', 'phase'],
    contains: ['cost code', 'costcode', 'category', 'code', 'trade'],
    exclude: ['zip', 'postal'],
  },
  {
    field: 'amount',
    exact: ['amount', 'total', 'cost', 'debit', 'charge', 'price', 'net', 'usd', 'dollars', 'value', 'spent'],
    contains: ['amount', 'total', 'cost', 'debit', 'charge', 'price'],
    exclude: ['code', 'date'],
  },
  {
    field: 'vendor',
    exact: ['vendor', 'payee', 'merchant', 'supplier', 'subcontractor', 'contractor', 'company', 'store', 'paid to'],
    contains: ['vendor', 'payee', 'merchant', 'supplier', 'subcontractor'],
  },
  {
    field: 'job',
    exact: ['job', 'job name', 'job id', 'project', 'project name', 'project id', 'customer job', 'site'],
    contains: ['job', 'project'],
  },
  {
    field: 'description',
    exact: ['description', 'memo', 'desc', 'notes', 'note', 'details', 'detail', 'item', 'summary', 'narration', 'line item'],
    contains: ['desc', 'memo', 'note', 'detail', 'item'],
  },
];

/** Infers column indices for date, amount, description, costCode, vendor, and job from CSV headers. */
export function autoMapExpenseColumns(headers: readonly string[]): ExpenseCsvMapping {
  const normalized = headers.map(normalizeHeader);
  const claimed = new Set<number>();
  const mapping: ExpenseCsvMapping = {
    date: null,
    amount: null,
    description: null,
    costCode: null,
    vendor: null,
    job: null,
  };

  for (const rule of HEADER_RULES) {
    const idx = normalized.findIndex((h, i) => !claimed.has(i) && rule.exact.includes(h));
    if (idx !== -1) {
      mapping[rule.field] = idx;
      claimed.add(idx);
    }
  }

  for (const rule of HEADER_RULES) {
    if (mapping[rule.field] !== null) continue;
    const idx = normalized.findIndex(
      (h, i) =>
        !claimed.has(i) &&
        h !== '' &&
        !(rule.exclude?.some((ex) => h.includes(ex))) &&
        rule.contains.some((kw) => h.includes(kw)),
    );
    if (idx !== -1) {
      mapping[rule.field] = idx;
      claimed.add(idx);
    }
  }

  return mapping;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Parses common date formats (`YYYY-MM-DD`, `YYYY/MM/DD`, `MM/DD/YYYY`, `M/D/YYYY`, `M/D/YY`,
 * `MM-DD-YYYY`, or ISO timestamps) into canonical `yyyy-mm-dd`, or `null` if invalid.
 */
export function parseFlexibleDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD (optionally followed by T or space + time)
  const isoLike = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (isoLike) {
    const ymd = `${isoLike[1]}-${pad2(Number(isoLike[2]))}-${pad2(Number(isoLike[3]))}`;
    return isValidYmd(ymd) ? ymd : null;
  }

  // MM/DD/YYYY, M/D/YYYY, MM/DD/YY, M/D/YY, MM-DD-YYYY, M-D-YY
  const usLike = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(s);
  if (usLike) {
    const month = Number(usLike[1]);
    const day = Number(usLike[2]);
    let year = Number(usLike[3]);
    if (usLike[3].length === 2) {
      year = year <= 69 ? 2000 + year : 1900 + year;
    }
    const ymd = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
    return isValidYmd(ymd) ? ymd : null;
  }

  return null;
}

/**
 * Parses currency values (`$1,234.50`, `(250.00)`, `($1,234.50)`, `-250.00`, `250.00-`)
 * into cent-rounded numbers, optionally flipping the sign (`flipSign`). Returns `null` if invalid.
 */
export function parseFlexibleCurrency(raw: string | number, flipSign = false): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    const val = round2(flipSign ? -raw : raw);
    return Object.is(val, -0) ? 0 : val;
  }

  let s = raw.trim();
  if (!s) return null;
  s = s.replace(/\u2212/g, '-');

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
    if (s.includes('-') || s.includes('+')) return null;
  } else {
    // Strip currency symbols and spaces around leading/trailing signs cleanly
    let hadSign = false;
    if (s.startsWith('-')) {
      negative = true;
      hadSign = true;
      s = s.slice(1).trim();
    } else if (s.startsWith('+')) {
      hadSign = true;
      s = s.slice(1).trim();
    }
    if (s.startsWith('$')) {
      s = s.slice(1).trim();
      if (!hadSign && s.startsWith('-')) {
        negative = true;
        hadSign = true;
        s = s.slice(1).trim();
      } else if (!hadSign && s.startsWith('+')) {
        hadSign = true;
        s = s.slice(1).trim();
      }
    }
    if (!hadSign && s.endsWith('-')) {
      negative = true;
      s = s.slice(0, -1).trim();
    }
  }

  const cleaned = s.replace(/[$,\s]/g, '');
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) return null;

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;

  let val = negative ? -parsed : parsed;
  if (flipSign) val = -val;
  val = round2(val);
  return Object.is(val, -0) ? 0 : val;
}

const stripZerosAndSpaces = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^0+(?=\d)/, '');

const exactNumberKey = (value: string): string => normalizeCostCodeNumber(value).toLowerCase();

/**
 * Matches a raw cost code string against `db.costCodes` in priority order:
 * 1. exact `id`
 * 2. exact normalized `number`
 * 3. leading-number prefix (e.g. `"09 - Plumbing"` or `"09 Plumbing"`)
 * 4. normalized number stripping leading zeros and spaces (e.g. `"9"` -> `"09"`)
 * 5. exact case-insensitive `name`
 * 6. `defaultCostCodeId` fallback (when valid in `db.costCodes`)
 */
export function matchCostCode(
  costCodes: readonly CostCode[],
  raw: string,
  defaultCostCodeId?: string,
): { costCodeId: string; matchedBy: CostCodeMatchKind } {
  const trimmed = raw.trim();

  if (trimmed) {
    const byId = costCodes.find((c) => c.id === trimmed);
    if (byId) return { costCodeId: byId.id, matchedBy: 'exact-id' };

    const rawExactNum = exactNumberKey(trimmed);
    const byExactNum = costCodes.find((c) => exactNumberKey(c.number) === rawExactNum);
    if (byExactNum) return { costCodeId: byExactNum.id, matchedBy: 'exact-number' };

    // Leading-number prefix: check longer code numbers first (e.g. "09 100" before "09").
    const byLongestNum = [...costCodes].sort(
      (a, b) => normalizeCostCodeNumber(b.number).length - normalizeCostCodeNumber(a.number).length,
    );
    const normalizedTrimmed = normalizeCostCodeNumber(trimmed).toLowerCase();
    for (const c of byLongestNum) {
      const num = exactNumberKey(c.number);
      if (!num || !normalizedTrimmed.startsWith(num)) continue;
      const rest = normalizedTrimmed.slice(num.length);
      if (/^(?:\s*[-–—:|/]\s*|\s+).+/.test(rest)) {
        return { costCodeId: c.id, matchedBy: 'prefix-number' };
      }
    }

    // Leading-number prefix with stripped leading zeros (e.g. "9 - Plumbing" -> "09").
    const prefixMatch =
      /^(\d+(?:[.\s-]\d+)*)(?:\s*[-–—:|/]\s*|\s+)(?=[A-Za-z]).+$/.exec(trimmed) ??
      /^(\d+(?:[.\s]\d+)*)\s*[-–—:|/]\s*.+$/.exec(trimmed);
    if (prefixMatch) {
      const strippedPrefix = stripZerosAndSpaces(prefixMatch[1]);
      const byStrippedPrefix = costCodes.find((c) => stripZerosAndSpaces(c.number) === strippedPrefix);
      if (byStrippedPrefix) return { costCodeId: byStrippedPrefix.id, matchedBy: 'prefix-number' };
    }

    // Normalized whole-value number match (stripping leading zeros/spaces).
    if (/\d/.test(trimmed)) {
      const stripped = stripZerosAndSpaces(trimmed);
      const byNormalizedNum = costCodes.find((c) => stripZerosAndSpaces(c.number) === stripped);
      if (byNormalizedNum) return { costCodeId: byNormalizedNum.id, matchedBy: 'normalized-number' };
    }

    // Exact case-insensitive name match.
    const lower = trimmed.toLowerCase();
    const byName = costCodes.find((c) => c.name.trim().toLowerCase() === lower);
    if (byName) return { costCodeId: byName.id, matchedBy: 'name' };
  }

  if (defaultCostCodeId && costCodes.some((c) => c.id === defaultCostCodeId)) {
    return { costCodeId: defaultCostCodeId, matchedBy: 'default' };
  }

  return { costCodeId: '', matchedBy: 'none' };
}

/** Matches a raw vendor string against existing `db.accounts` (exact id or case-insensitive name). Never creates accounts. */
export function matchVendor(db: Pick<Db, 'accounts'>, raw: string): { vendorId: string; vendorName: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { vendorId: '', vendorName: '' };

  const byId = db.accounts.find((a) => a.id === trimmed);
  if (byId) return { vendorId: byId.id, vendorName: byId.name };

  const lower = trimmed.toLowerCase();
  const matches = db.accounts.filter((a) => a.name.trim().toLowerCase() === lower);
  const found = matches.find(isVendor) ?? matches[0];
  return found ? { vendorId: found.id, vendorName: found.name } : { vendorId: '', vendorName: '' };
}

const normalizeJobName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[\u2013\u2014-]+/g, '-')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ');

/** Matches a raw job string against `db.jobs` by exact id, case-insensitive name, or dash-normalized name. */
export function matchJob(db: Pick<Db, 'jobs'>, raw: string): { jobId: string; jobName: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { jobId: '', jobName: '' };

  const byId = db.jobs.find((j) => j.id === trimmed);
  if (byId) return { jobId: byId.id, jobName: byId.name };

  const lower = trimmed.toLowerCase();
  const byExactName = db.jobs.find((j) => j.name.trim().toLowerCase() === lower);
  if (byExactName) return { jobId: byExactName.id, jobName: byExactName.name };

  const norm = normalizeJobName(trimmed);
  const byNormName = db.jobs.find((j) => normalizeJobName(j.name) === norm);
  return byNormName ? { jobId: byNormName.id, jobName: byNormName.name } : { jobId: '', jobName: '' };
}

/** Canonical duplicate key: `(jobId, date, normalizedAmount, normalizedDescription)`. */
export function expenseDuplicateKey(jobId: string, date: string, amount: number, description: string): string {
  const normDesc = description.trim().replace(/\s+/g, ' ').toLowerCase();
  return `${jobId}|${date.trim()}|${round2(amount).toFixed(2)}|${normDesc}`;
}

interface RawRowInput {
  rowIndex: number;
  rawDate: string;
  rawAmount: string | number;
  rawDescription: string;
  rawCostCode: string;
  rawVendor: string;
  rawJob: string;
  explicitJobId?: string;
  explicitCostCodeId?: string;
  explicitVendorId?: string;
}

function daysBetween(ymdA: string, ymdB: string): number {
  const a = Date.parse(`${ymdA.slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${ymdB.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return Math.round((a - b) / 86_400_000);
}

function planExpenseRows(
  db: Db,
  rawRows: readonly RawRowInput[],
  headers: string[],
  mapping: ExpenseCsvMapping,
  opts: ExpenseCsvImportOptions = {},
): ExpenseCsvImportPlan {
  const skipDuplicates = opts.skipDuplicates ?? true;
  const flipSign = opts.flipSign ?? false;
  const fallbackJobId = opts.jobId && db.jobs.some((j) => j.id === opts.jobId) ? opts.jobId : '';
  const allowUncoded = opts.allowUncoded ?? (!opts.lockJob && !fallbackJobId);
  const defaultCostCodeId =
    opts.defaultCostCodeId && db.costCodes.some((c) => c.id === opts.defaultCostCodeId) ? opts.defaultCostCodeId : '';

  const existingKeys = new Set(
    db.expenses.map((e) => expenseDuplicateKey(e.jobId, e.date, e.amount, e.description)),
  );

  const billById = new Map(db.bills.map((b) => [b.id, b] as const));
  const billPayments = db.payments
    .filter((p) => Boolean(p.billId))
    .map((p) => {
      const bill = billById.get(p.billId!);
      return {
        billId: p.billId!,
        label: bill ? billLabel(bill) : p.billId!,
        vendorId: bill?.vendorId ?? '',
        date: p.date,
        amount: round2(p.amount),
      };
    });

  const rows: PlannedExpenseRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let billPaymentMatchCount = 0;
  let errorCount = 0;
  let unmappedCount = 0;
  let totalAmount = 0;

  for (const r of rawRows) {
    const rawDate = r.rawDate.trim();
    const rawAmountStr = typeof r.rawAmount === 'number' ? String(r.rawAmount) : r.rawAmount.trim();
    const rawDescription = r.rawDescription.trim();
    const rawCostCode = r.rawCostCode.trim();
    const rawVendor = r.rawVendor.trim();
    const rawJob = r.rawJob.trim();

    // Resolve job
    let jobId = '';
    let jobError = '';
    const overrideJob = opts.rowJobOverrides?.[r.rowIndex];
    if (opts.lockJob) {
      jobId = fallbackJobId;
      if (!jobId) jobError = 'Choose a job.';
    } else if (overrideJob !== undefined) {
      if (overrideJob && db.jobs.some((j) => j.id === overrideJob)) {
        jobId = overrideJob;
      } else if (!overrideJob && allowUncoded) {
        jobId = '';
      } else {
        jobError = overrideJob ? `Unknown job "${overrideJob}".` : 'Choose a job.';
      }
    } else if (r.explicitJobId) {
      if (db.jobs.some((j) => j.id === r.explicitJobId)) {
        jobId = r.explicitJobId;
      } else {
        jobError = `No job with id "${r.explicitJobId}".`;
      }
    } else if (rawJob) {
      const matched = matchJob(db, rawJob);
      if (matched.jobId) {
        jobId = matched.jobId;
      } else {
        jobError = `Unknown job "${rawJob}".`;
      }
    } else if (fallbackJobId) {
      jobId = fallbackJobId;
    } else if (!allowUncoded) {
      jobError = 'Choose a job.';
    }

    // Resolve date
    const date = parseFlexibleDate(rawDate) ?? '';
    const dateError = date ? '' : rawDate ? `Invalid date "${rawDate}".` : 'Missing date.';

    // Resolve amount
    const amount = parseFlexibleCurrency(r.rawAmount, flipSign);
    let amountError = '';
    if (amount === null) {
      amountError = rawAmountStr ? `Invalid amount "${rawAmountStr}".` : 'Missing amount.';
    } else if (amount <= 0) {
      amountError =
        amount < 0 && !flipSign
          ? 'Amount is negative (enable "Flip signs" if charges are negative).'
          : 'Amount must be greater than $0.';
    }

    // Resolve vendor (optional; never creates accounts)
    let vendorId = '';
    let vendorError = '';
    if (r.explicitVendorId !== undefined && r.explicitVendorId.trim() !== '') {
      const vid = r.explicitVendorId.trim();
      if (db.accounts.some((a) => a.id === vid) || db.people.some((p) => p.id === vid)) {
        vendorId = vid;
      } else {
        vendorError = `No vendor with id "${vid}".`;
      }
    } else if (rawVendor) {
      vendorId = matchVendor(db, rawVendor).vendorId;
    }

    // Resolve cost code
    let costCodeId = '';
    let costCodeMatchedBy: CostCodeMatchKind = 'none';
    let costCodeError = '';
    const overrideCode = opts.rowCostCodeOverrides?.[r.rowIndex];
    if (overrideCode !== undefined) {
      if (overrideCode && db.costCodes.some((c) => c.id === overrideCode)) {
        costCodeId = overrideCode;
        costCodeMatchedBy = 'override';
      } else {
        costCodeId = '';
        costCodeMatchedBy = 'none';
      }
    } else if (r.explicitCostCodeId !== undefined && r.explicitCostCodeId.trim() !== '') {
      const cid = r.explicitCostCodeId.trim();
      if (db.costCodes.some((c) => c.id === cid)) {
        costCodeId = cid;
        costCodeMatchedBy = 'exact-id';
      } else {
        costCodeError = `No cost code with id "${cid}".`;
      }
    } else {
      const matched = matchCostCode(db.costCodes, rawCostCode);
      if (matched.costCodeId) {
        costCodeId = matched.costCodeId;
        costCodeMatchedBy = matched.matchedBy;
      } else if (vendorId) {
        const suggested = suggestVendorCostCode(db, vendorId);
        if (suggested) {
          costCodeId = suggested;
          costCodeMatchedBy = 'vendor-suggest';
        }
      }
      if (!costCodeId && defaultCostCodeId) {
        costCodeId = defaultCostCodeId;
        costCodeMatchedBy = 'default';
      }
    }

    const description = rawDescription;
    const hardError = jobError || dateError || amountError || vendorError || costCodeError;
    const isDuplicate =
      !hardError && amount !== null && existingKeys.has(expenseDuplicateKey(jobId, date, amount, description));

    const billMatch =
      !hardError && amount !== null && date
        ? billPayments.find(
            (bp) =>
              bp.amount === round2(amount) &&
              Math.abs(daysBetween(bp.date, date)) <= 5 &&
              (!vendorId || !bp.vendorId || vendorId === bp.vendorId),
          )
        : undefined;
    const isBillPaymentMatch = Boolean(billMatch);
    const unmappedCode = !costCodeId;

    let status: PlannedExpenseStatus;
    let error: string | undefined;
    if (hardError) {
      status = 'error';
      error = hardError;
      errorCount++;
    } else if (isDuplicate && skipDuplicates) {
      status = 'duplicate';
      duplicateCount++;
    } else if (isBillPaymentMatch && skipDuplicates && billMatch) {
      status = 'bill_payment_match';
      error = `Matches ${billMatch.label} payment on ${billMatch.date} — skip to avoid double-counting`;
      billPaymentMatchCount++;
    } else if (unmappedCode && !allowUncoded) {
      status = 'unmapped';
      error = rawCostCode ? `Unmatched cost code "${rawCostCode}".` : 'Choose a cost code.';
      unmappedCount++;
    } else {
      status = 'ready';
      validCount++;
      totalAmount = round2(totalAmount + (amount ?? 0));
    }

    rows.push({
      rowIndex: r.rowIndex,
      status,
      ...(error ? { error } : {}),
      isDuplicate,
      isBillPaymentMatch,
      ...(billMatch
        ? {
            matchedBillId: billMatch.billId,
            matchedBillLabel: billMatch.label,
            matchedPaymentDate: billMatch.date,
          }
        : {}),
      unmappedCode,
      costCodeMatchedBy,
      rawDate,
      rawAmount: rawAmountStr,
      rawDescription,
      rawCostCode,
      rawVendor,
      rawJob,
      jobId,
      costCodeId,
      date,
      amount,
      vendorId,
      description,
    });
  }

  return {
    headers,
    mapping,
    rows,
    validCount,
    duplicateCount,
    billPaymentMatchCount,
    errorCount,
    unmappedCount,
    totalAmount,
    allowUncoded,
  };
}

/**
 * Parses CSV text, auto-maps columns (with optional mapping overrides), matches cost codes,
 * vendors, and jobs, flags duplicates/unmapped codes/errors, and returns a structured preview plan.
 */
export function planExpenseCsvImport(
  db: Db,
  csvText: string,
  opts: ExpenseCsvImportOptions = {},
): ExpenseCsvImportPlan {
  const { headers, rows } = parseCsv(csvText);
  const auto = autoMapExpenseColumns(headers);
  const mapping: ExpenseCsvMapping = {
    date: opts.mapping?.date !== undefined ? opts.mapping.date : auto.date,
    amount: opts.mapping?.amount !== undefined ? opts.mapping.amount : auto.amount,
    description: opts.mapping?.description !== undefined ? opts.mapping.description : auto.description,
    costCode: opts.mapping?.costCode !== undefined ? opts.mapping.costCode : auto.costCode,
    vendor: opts.mapping?.vendor !== undefined ? opts.mapping.vendor : auto.vendor,
    job: opts.lockJob ? null : opts.mapping?.job !== undefined ? opts.mapping.job : auto.job,
  };

  const cell = (row: readonly string[], idx: number | null): string =>
    idx !== null && idx >= 0 && idx < row.length ? row[idx] : '';

  const rawRows: RawRowInput[] = rows.map((row, idx) => ({
    rowIndex: idx + 1,
    rawDate: cell(row, mapping.date),
    rawAmount: cell(row, mapping.amount),
    rawDescription: cell(row, mapping.description),
    rawCostCode: cell(row, mapping.costCode),
    rawVendor: cell(row, mapping.vendor),
    rawJob: opts.lockJob ? '' : cell(row, mapping.job),
  }));

  return planExpenseRows(db, rawRows, headers, mapping, opts);
}

/** Plans an import from structured expense items (used by the `import_expenses` MCP tool). */
export function planStructuredExpensesImport(
  db: Db,
  items: readonly StructuredExpenseImportItem[],
  opts: Omit<ExpenseCsvImportOptions, 'mapping'> = {},
): ExpenseCsvImportPlan {
  const emptyMapping: ExpenseCsvMapping = {
    date: null,
    amount: null,
    description: null,
    costCode: null,
    vendor: null,
    job: null,
  };

  const rawRows: RawRowInput[] = items.map((item, idx) => ({
    rowIndex: idx + 1,
    rawDate: item.date ?? '',
    rawAmount: item.amount,
    rawDescription: item.description ?? '',
    rawCostCode: item.costCode ?? '',
    rawVendor: item.vendor ?? '',
    rawJob: item.job ?? '',
    explicitJobId: item.jobId,
    explicitCostCodeId: item.costCodeId,
    explicitVendorId: item.vendorId,
  }));

  return planExpenseRows(db, rawRows, [], emptyMapping, opts);
}

/**
 * Produces validated `Expense` records for all `'ready'` rows in `plan` via `createExpense`,
 * returning both the updated immutable `Db` and the newly created `Expense[]`.
 */
export function buildImportedExpenses(
  db: Db,
  plan: ExpenseCsvImportPlan,
  idPrefix = 'exp',
): { db: Db; expenses: Expense[] } {
  let nextDb = db;
  const expenses: Expense[] = [];
  const usedIds = new Set(db.expenses.map((e) => e.id));

  for (const row of plan.rows) {
    if (row.status !== 'ready' || row.amount === null) continue;
    let id = uid(idPrefix);
    while (usedIds.has(id)) {
      id = uid(idPrefix);
    }
    usedIds.add(id);

    const created = createExpense(
      nextDb,
      {
        jobId: row.jobId,
        costCodeId: row.costCodeId,
        date: row.date,
        amount: row.amount,
        vendorId: row.vendorId,
        description: row.description,
      },
      id,
      { allowUncoded: plan.allowUncoded },
    );
    nextDb = created.db;
    expenses.push(created.expense);
  }

  return { db: nextDb, expenses };
}
