// Cost codes: normalization, sorting, usage counts across core & plugin records, and safe sync.
// Plain TypeScript (no React or store), shared by Settings → Cost codes and the sync_cost_codes agent tool.
import type { Db } from '../../data';
import type { CostCode } from './types';

export interface CostCodeUsage {
  budgetLines: number;
  billLines: number;
  expenses: number;
  bidPackages: number;
  total: number;
}

export interface CostCodeSyncInput {
  id?: string;
  number: string;
  name: string;
}

export interface CostCodeSyncPlan {
  next: Db;
  added: CostCode[];
  updated: { before: CostCode; after: CostCode }[];
  unchanged: CostCode[];
  removed: CostCode[];
  changed: boolean;
}

/** Trim and collapse internal whitespace on a cost code number. */
export const normalizeCostCodeNumber = (value: string): string => value.trim().replace(/\s+/g, ' ');

const numberKey = (value: string): string => normalizeCostCodeNumber(value).toLowerCase();

/** Natural numeric-aware sort by cost code number, then name. */
export function sortCostCodes(codes: readonly CostCode[]): CostCode[] {
  return [...codes].sort(
    (a, b) =>
      a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' }) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
}

/** Counts how many budget lines, bill lines, expenses, and bid packages reference each costCodeId. */
export function costCodeUsage(db: Db): Map<string, CostCodeUsage> {
  const map = new Map<string, CostCodeUsage>();
  const bump = (id: string | undefined, field: keyof Omit<CostCodeUsage, 'total'>) => {
    if (!id) return;
    let entry = map.get(id);
    if (!entry) {
      entry = { budgetLines: 0, billLines: 0, expenses: 0, bidPackages: 0, total: 0 };
      map.set(id, entry);
    }
    entry[field] += 1;
    entry.total += 1;
  };

  for (const line of db.budgetLines) bump(line.costCodeId, 'budgetLines');
  for (const bill of db.bills) {
    for (const line of bill.lines) bump(line.costCodeId, 'billLines');
  }
  for (const exp of db.expenses) bump(exp.costCodeId, 'expenses');

  // Read bidPackages dynamically so kernel code never imports the Bids plugin.
  const rawPackages = (db as unknown as Record<string, unknown>).bidPackages;
  if (Array.isArray(rawPackages)) {
    for (const pkg of rawPackages) {
      if (!pkg || typeof pkg !== 'object') continue;
      const p = pkg as { costCodeId?: unknown; items?: unknown };
      if (typeof p.costCodeId === 'string' && p.costCodeId) bump(p.costCodeId, 'bidPackages');
      if (Array.isArray(p.items)) {
        for (const item of p.items) {
          if (item && typeof item === 'object') {
            const codeId = (item as { costCodeId?: unknown }).costCodeId;
            if (typeof codeId === 'string' && codeId) bump(codeId, 'bidPackages');
          }
        }
      }
    }
  }

  return map;
}

function usageSummary(u: CostCodeUsage): string {
  const parts: string[] = [];
  if (u.budgetLines) parts.push(`${u.budgetLines} budget ${u.budgetLines === 1 ? 'line' : 'lines'}`);
  if (u.billLines) parts.push(`${u.billLines} bill ${u.billLines === 1 ? 'line' : 'lines'}`);
  if (u.bidPackages) parts.push(`${u.bidPackages} bid ${u.bidPackages === 1 ? 'package' : 'packages'}`);
  if (u.expenses) parts.push(`${u.expenses} direct ${u.expenses === 1 ? 'cost' : 'costs'}`);
  return parts.join(', ');
}

function makeCostCodeId(number: string, name: string, taken: Set<string>): string {
  const slug = `${number}-${name}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'code';
  let candidate = `cc-${slug}`;
  let i = 2;
  while (taken.has(candidate)) {
    candidate = `cc-${slug}-${i++}`;
  }
  taken.add(candidate);
  return candidate;
}

/**
 * Computes an idempotent sync of `db.costCodes` from `incoming`.
 * - Upserts by `id` first (when matching an existing code), else by normalized `number`.
 * - Default (`replace: false`) merges/upserts and keeps any existing codes not in `incoming`.
 * - With `replace: true`, omits unmatched existing codes — and refuses with an Error if any
 *   omitted code is still referenced by budgetLines, bill lines, bidPackages, or expenses.
 */
export function planCostCodeSync(
  db: Db,
  incoming: readonly CostCodeSyncInput[],
  opts: { replace?: boolean } = {},
): CostCodeSyncPlan {
  if (!incoming.length) throw new Error('Provide at least one cost code to sync.');

  const replace = opts.replace === true;
  const seenIds = new Set<string>();
  const seenNumbers = new Set<string>();
  const normalized = incoming.map((raw, idx) => {
    const id = raw.id?.trim() || undefined;
    const number = normalizeCostCodeNumber(raw.number ?? '');
    const name = (raw.name ?? '').trim();
    if (!number) throw new Error(`Cost code at index ${idx} is missing a number.`);
    if (!name) throw new Error(`Cost code "${number}" is missing a name.`);
    const key = numberKey(number);
    if (seenNumbers.has(key)) throw new Error(`Duplicate cost code number "${number}" in sync input.`);
    seenNumbers.add(key);
    if (id) {
      if (seenIds.has(id)) throw new Error(`Duplicate cost code id "${id}" in sync input.`);
      seenIds.add(id);
    }
    return { id, number, name, key };
  });

  const byId = new Map(db.costCodes.map((c) => [c.id, c] as const));
  const byNumber = new Map(db.costCodes.map((c) => [numberKey(c.number), c] as const));
  const takenIds = new Set(db.costCodes.map((c) => c.id));
  const matchedExistingIds = new Set<string>();

  const added: CostCode[] = [];
  const updated: { before: CostCode; after: CostCode }[] = [];
  const unchanged: CostCode[] = [];
  const nextById = new Map<string, CostCode>();

  for (const item of normalized) {
    const existing = (item.id ? byId.get(item.id) : undefined) ?? byNumber.get(item.key);
    if (existing) {
      if (matchedExistingIds.has(existing.id)) {
        throw new Error(`Multiple incoming cost codes matched existing code "${existing.number} ${existing.name}".`);
      }
      matchedExistingIds.add(existing.id);
      const after: CostCode = { id: existing.id, number: item.number, name: item.name };
      if (existing.number === after.number && existing.name === after.name) {
        unchanged.push(existing);
      } else {
        updated.push({ before: existing, after });
      }
      nextById.set(existing.id, after);
    } else {
      const id = item.id ?? makeCostCodeId(item.number, item.name, takenIds);
      takenIds.add(id);
      const created: CostCode = { id, number: item.number, name: item.name };
      added.push(created);
      nextById.set(id, created);
    }
  }

  const removed: CostCode[] = [];
  if (replace) {
    const usage = costCodeUsage(db);
    const blocked: string[] = [];
    for (const existing of db.costCodes) {
      if (matchedExistingIds.has(existing.id)) continue;
      const u = usage.get(existing.id);
      if (u && u.total > 0) {
        blocked.push(`${existing.number} ${existing.name} (${usageSummary(u)})`);
      } else {
        removed.push(existing);
      }
    }
    if (blocked.length) {
      throw new Error(
        `Cannot delete cost ${blocked.length === 1 ? 'code' : 'codes'} still in use: ${blocked.join('; ')}. Keep ${blocked.length === 1 ? 'it' : 'them'} in the sync list or reassign those records first.`,
      );
    }
  } else {
    for (const existing of db.costCodes) {
      if (!matchedExistingIds.has(existing.id)) {
        unchanged.push(existing);
        nextById.set(existing.id, existing);
      }
    }
  }

  // Ensure no two surviving cost codes end up with the same normalized number.
  const finalNumbers = new Map<string, CostCode>();
  for (const code of nextById.values()) {
    const k = numberKey(code.number);
    const clash = finalNumbers.get(k);
    if (clash) {
      throw new Error(`Cost code number "${code.number}" conflicts with existing code "${clash.number} ${clash.name}" (${clash.id}).`);
    }
    finalNumbers.set(k, code);
  }

  const nextCostCodes = sortCostCodes([...nextById.values()]);
  const changed = added.length > 0 || updated.length > 0 || removed.length > 0;
  return {
    next: changed ? { ...db, costCodes: nextCostCodes } : db,
    added,
    updated,
    unchanged,
    removed,
    changed,
  };
}
