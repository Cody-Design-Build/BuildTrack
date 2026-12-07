/**
 * Pure, framework-free per-user mail metadata sync engine.
 *
 * Shared by both the BuildTrack web app and Local Companion so multi-computer sync
 * for a single user's private mail metadata (`rule`, `thread_link`, `triage_watermark`)
 * uses identical canonical IDs, strict allowlist boundary sanitization, and
 * deterministic, idempotent conflict resolution.
 *
 * Boundary discipline: raw email content (`subject`, `body`, `bodyText`, `snippet`,
 * `fromAddr`, `toAddrs`, `ccAddrs`, `attachments`, etc.) is NEVER accepted or retained.
 */
import type {
  LocalMailRule,
  MailLinkCollection,
  MailRuleAction,
  MailRuleMatchType,
} from '../desktop';

export const USER_MAIL_STATE_KINDS = ['rule', 'thread_link', 'triage_watermark'] as const;
export type UserMailStateKind = (typeof USER_MAIL_STATE_KINDS)[number];

export const MAX_MAIL_STATE_ITEM_ID_LENGTH = 512;

export type TriageWatermarkStatus = 'new' | 'triaged' | 'ignored';

export type RuleSyncPayload = {
  id: string;
  matchType: MailRuleMatchType;
  matchValue: string;
  action: MailRuleAction;
  target: Record<string, unknown>;
  createdAt: string;
};

export type ThreadLinkSyncPayload = {
  threadId: string;
  collection: MailLinkCollection;
  recordId: string;
  createdAt: string;
};

export type TriageWatermarkSyncPayload = {
  threadId: string;
  ignored: boolean;
  triageStatus: TriageWatermarkStatus;
  lastTriagedDate: string | null;
};

export interface UserMailStateItem {
  kind: UserMailStateKind;
  itemId: string;
  payload: Record<string, unknown>;
  deleted: boolean;
  updatedAt: string;
}

export type MailStateMergePlan = {
  toPushToCloud: UserMailStateItem[];
  toApplyLocally: UserMailStateItem[];
};

export type ImportMailStateResult = {
  rulesAdded: number;
  rulesDeleted: number;
  linksAdded: number;
  linksRemoved: number;
  watermarksApplied: number;
  threadsIgnored: number;
  threadsUnignored: number;
  threadsLinked: number;
  proposalsDismissed: number;
};

const VALID_KINDS = new Set<string>(USER_MAIL_STATE_KINDS);
const VALID_RULE_MATCH_TYPES = new Set<string>([
  'sender_email',
  'sender_domain',
  'subject_contains',
  'list_unsubscribe',
]);
const VALID_RULE_ACTIONS = new Set<string>(['ignore', 'keep', 'auto_link']);
const VALID_LINK_COLLECTIONS = new Set<string>(['jobs', 'projects', 'tasks', 'people', 'accounts']);
const VALID_WATERMARK_STATUSES = new Set<string>(['new', 'triaged', 'ignored']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cleanNonEmptyString(value: unknown, maxLength = 2048): string | null {
  if (typeof value !== 'string' || value.includes('\0')) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/** Deterministic 64-bit hex fingerprint (dual 32-bit FNV-1a) for safely bounding long item IDs. */
function hash64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function boundItemId(raw: string): string {
  if (raw.length <= MAX_MAIL_STATE_ITEM_ID_LENGTH) return raw;
  const suffix = `~${hash64Hex(raw)}`;
  return raw.slice(0, MAX_MAIL_STATE_ITEM_ID_LENGTH - suffix.length) + suffix;
}

export function canonicalRuleItemId(
  rule: Pick<LocalMailRule, 'action' | 'matchType' | 'matchValue' | 'target'>,
): string {
  const rawVal = typeof rule.matchValue === 'string' ? rule.matchValue.trim().toLowerCase() : '';
  const normalizedValue = rule.matchType === 'list_unsubscribe' ? rawVal || '*' : rawVal;
  const target = isPlainObject(rule.target) ? rule.target : {};
  const col =
    rule.action === 'auto_link' && typeof target.collection === 'string'
      ? target.collection.trim()
      : '';
  const recId =
    rule.action === 'auto_link' && typeof target.recordId === 'string'
      ? target.recordId.trim()
      : '';
  return boundItemId(`rule:${rule.action}:${rule.matchType}:${normalizedValue}:${col}:${recId}`);
}

export function canonicalLinkItemId(
  threadId: string,
  collection: MailLinkCollection,
  recordId: string,
): string {
  return boundItemId(`link:${threadId.trim()}::${collection}::${recordId.trim()}`);
}

export function canonicalWatermarkItemId(threadId: string): string {
  return boundItemId(`wm:${threadId.trim()}`);
}

function sanitizeRulePayload(raw: Record<string, unknown>): RuleSyncPayload | null {
  const id = cleanNonEmptyString(raw.id, 256);
  if (!id) return null;

  if (typeof raw.matchType !== 'string' || !VALID_RULE_MATCH_TYPES.has(raw.matchType)) {
    return null;
  }
  const matchType = raw.matchType as MailRuleMatchType;

  let matchValue: string;
  if (matchType === 'list_unsubscribe') {
    if (raw.matchValue === undefined || raw.matchValue === '') {
      matchValue = '*';
    } else if (typeof raw.matchValue === 'string' && !raw.matchValue.includes('\0')) {
      matchValue = raw.matchValue.trim() || '*';
    } else {
      return null;
    }
  } else {
    const cleaned = cleanNonEmptyString(raw.matchValue, 1024);
    if (!cleaned) return null;
    matchValue = cleaned;
  }

  if (typeof raw.action !== 'string' || !VALID_RULE_ACTIONS.has(raw.action)) {
    return null;
  }
  const action = raw.action as MailRuleAction;

  let target: Record<string, unknown> = {};
  if (action === 'auto_link') {
    if (!isPlainObject(raw.target)) return null;
    const collection =
      typeof raw.target.collection === 'string' ? raw.target.collection.trim() : '';
    const recordId = cleanNonEmptyString(raw.target.recordId, 256);
    if (!VALID_LINK_COLLECTIONS.has(collection) || !recordId) return null;
    target = { collection: collection as MailLinkCollection, recordId };
  }

  const createdAt = normalizeIsoTimestamp(raw.createdAt);
  if (!createdAt) return null;

  return { id, matchType, matchValue, action, target, createdAt };
}

function sanitizeThreadLinkPayload(raw: Record<string, unknown>): ThreadLinkSyncPayload | null {
  const threadId = cleanNonEmptyString(raw.threadId, 512);
  if (!threadId) return null;

  if (typeof raw.collection !== 'string' || !VALID_LINK_COLLECTIONS.has(raw.collection)) {
    return null;
  }
  const collection = raw.collection as MailLinkCollection;

  const recordId = cleanNonEmptyString(raw.recordId, 256);
  if (!recordId) return null;

  const createdAt = normalizeIsoTimestamp(raw.createdAt);
  if (!createdAt) return null;

  return { threadId, collection, recordId, createdAt };
}

function sanitizeTriageWatermarkPayload(
  raw: Record<string, unknown>,
): TriageWatermarkSyncPayload | null {
  const threadId = cleanNonEmptyString(raw.threadId, 512);
  if (!threadId) return null;

  if (typeof raw.ignored !== 'boolean') return null;

  if (typeof raw.triageStatus !== 'string' || !VALID_WATERMARK_STATUSES.has(raw.triageStatus)) {
    return null;
  }
  const triageStatus = raw.triageStatus as TriageWatermarkStatus;

  let lastTriagedDate: string | null;
  if (raw.lastTriagedDate === null || raw.lastTriagedDate === undefined) {
    lastTriagedDate = null;
  } else {
    const normalized = normalizeIsoTimestamp(raw.lastTriagedDate);
    if (!normalized) return null;
    lastTriagedDate = normalized;
  }

  return { threadId, ignored: raw.ignored, triageStatus, lastTriagedDate };
}

/**
 * Sanitizes tombstone payloads (`deleted: true`): preserves a full allowlisted payload if valid,
 * or minimal safe identifier metadata, or `{}`. Never retains non-allowlisted fields.
 */
function sanitizeDeletedPayload(
  kind: UserMailStateKind,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === 'rule') {
    const full = sanitizeRulePayload(raw);
    if (full) return full;
    const id = cleanNonEmptyString(raw.id, 256);
    return id ? { id } : {};
  }
  if (kind === 'thread_link') {
    const full = sanitizeThreadLinkPayload(raw);
    if (full) return full;
    const threadId = cleanNonEmptyString(raw.threadId, 512);
    const collection =
      typeof raw.collection === 'string' && VALID_LINK_COLLECTIONS.has(raw.collection)
        ? (raw.collection as MailLinkCollection)
        : null;
    const recordId = cleanNonEmptyString(raw.recordId, 256);
    if (threadId && collection && recordId) {
      return { threadId, collection, recordId };
    }
    return {};
  }
  const full = sanitizeTriageWatermarkPayload(raw);
  if (full) return full;
  const threadId = cleanNonEmptyString(raw.threadId, 512);
  return threadId ? { threadId } : {};
}

/**
 * Strict boundary sanitizer for a single `user_mail_state` item.
 *
 * Returns a fresh allowlisted `UserMailStateItem` or `null` if invalid.
 * Any unexpected fields (such as raw email `subject`, `body`, `bodyText`, `snippet`,
 * `fromAddr`, etc.) are always stripped so raw email content can never cross into cloud sync.
 */
export function sanitizeMailStateItem(raw: unknown): UserMailStateItem | null {
  if (!isPlainObject(raw)) return null;

  if (typeof raw.kind !== 'string' || !VALID_KINDS.has(raw.kind)) return null;
  const kind = raw.kind as UserMailStateKind;

  const itemId = cleanNonEmptyString(raw.itemId, MAX_MAIL_STATE_ITEM_ID_LENGTH);
  if (!itemId) return null;

  if (typeof raw.deleted !== 'boolean') return null;
  const deleted = raw.deleted;

  const updatedAt = normalizeIsoTimestamp(raw.updatedAt);
  if (!updatedAt) return null;

  if (!isPlainObject(raw.payload)) return null;

  let payload: Record<string, unknown> | null;
  if (deleted) {
    payload = sanitizeDeletedPayload(kind, raw.payload);
  } else if (kind === 'rule') {
    payload = sanitizeRulePayload(raw.payload);
  } else if (kind === 'thread_link') {
    payload = sanitizeThreadLinkPayload(raw.payload);
  } else {
    payload = sanitizeTriageWatermarkPayload(raw.payload);
  }

  if (!payload) return null;

  return { kind, itemId, payload, deleted, updatedAt };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function compareTimestamps(a: string, b: string): number {
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (Number.isFinite(ma) && Number.isFinite(mb) && ma !== mb) {
    return ma < mb ? -1 : 1;
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareOptionalTimestamps(a: unknown, b: unknown): number {
  const sa = typeof a === 'string' && a.trim() ? a : null;
  const sb = typeof b === 'string' && b.trim() ? b : null;
  if (sa === sb) return 0;
  if (sa === null) return -1;
  if (sb === null) return 1;
  return compareTimestamps(sa, sb);
}

/**
 * Compares two sanitized items with the same `(kind, itemId)` key.
 * Returns:
 *   0  when items are identical (no-op)
 *   1  when `a` wins over `b`
 *  -1  when `b` wins over `a`
 *
 * Guaranteed antisymmetric and transitive so two machines converging from opposite sides
 * always pick the exact same winner and converge to no-op on repeat merge.
 */
function compareItems(a: UserMailStateItem, b: UserMailStateItem): -1 | 0 | 1 {
  const canonA = canonicalJson(a.payload);
  const canonB = canonicalJson(b.payload);

  if (a.deleted === b.deleted && a.updatedAt === b.updatedAt && canonA === canonB) {
    return 0;
  }

  const tsCmp = compareTimestamps(a.updatedAt, b.updatedAt);
  if (tsCmp !== 0) return tsCmp > 0 ? 1 : -1;

  // Exact timestamp tie: deleted: true wins so deletes never flap or resurrect.
  if (a.deleted !== b.deleted) {
    return a.deleted ? 1 : -1;
  }

  // Watermark safeguard: on exact timestamp tie between two live 'triaged' watermarks,
  // prefer the newer lastTriagedDate.
  if (
    a.kind === 'triage_watermark' &&
    !a.deleted &&
    !b.deleted &&
    a.payload.triageStatus === 'triaged' &&
    b.payload.triageStatus === 'triaged'
  ) {
    const wmCmp = compareOptionalTimestamps(a.payload.lastTriagedDate, b.payload.lastTriagedDate);
    if (wmCmp !== 0) return wmCmp > 0 ? 1 : -1;
  }

  // Final deterministic, symmetric tie-breaker on canonical payload.
  if (canonA !== canonB) {
    return canonA > canonB ? 1 : -1;
  }

  return 0;
}

function itemKey(item: Pick<UserMailStateItem, 'kind' | 'itemId'>): string {
  return `${item.kind}\0${item.itemId}`;
}

function indexSanitizedItems(items: readonly UserMailStateItem[]): Map<string, UserMailStateItem> {
  const map = new Map<string, UserMailStateItem>();
  for (const raw of items) {
    const item = sanitizeMailStateItem(raw);
    if (!item) continue;
    const key = itemKey(item);
    const existing = map.get(key);
    if (!existing || compareItems(item, existing) > 0) {
      map.set(key, item);
    }
  }
  return map;
}

function sortItems(items: UserMailStateItem[]): UserMailStateItem[] {
  return items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.itemId !== b.itemId) return a.itemId < b.itemId ? -1 : 1;
    return 0;
  });
}

/**
 * Deterministic, idempotent two-way merger for per-user mail metadata items.
 */
export function mergeMailStateItems(
  localItems: readonly UserMailStateItem[],
  remoteItems: readonly UserMailStateItem[],
): MailStateMergePlan {
  const localMap = indexSanitizedItems(localItems);
  const remoteMap = indexSanitizedItems(remoteItems);

  const toPushToCloud: UserMailStateItem[] = [];
  const toApplyLocally: UserMailStateItem[] = [];

  for (const [key, local] of localMap) {
    const remote = remoteMap.get(key);
    if (!remote) {
      toPushToCloud.push(local);
      continue;
    }
    const cmp = compareItems(local, remote);
    if (cmp > 0) {
      toPushToCloud.push(local);
    } else if (cmp < 0) {
      toApplyLocally.push(remote);
    }
  }

  for (const [key, remote] of remoteMap) {
    if (!localMap.has(key)) {
      toApplyLocally.push(remote);
    }
  }

  return {
    toPushToCloud: sortItems(toPushToCloud),
    toApplyLocally: sortItems(toApplyLocally),
  };
}

export const MAIL_STATE_SYNC_EVENT_SOURCE = 'mail-state-sync';
const TRIAGE_CHANGED_EVENT = 'buildtrack:triage-changed';
const CLOUD_UPSERT_BATCH_SIZE = 100;
const CLOUD_SELECT_PAGE_SIZE = 1000;

export interface MailStateSupabaseError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

export interface MailStateSyncBridge {
  exportMailSyncState(): Promise<UserMailStateItem[]>;
  importMailSyncState(items: UserMailStateItem[]): Promise<ImportMailStateResult>;
}

export interface MailStateSelectResult {
  data: unknown[] | null;
  error: MailStateSupabaseError | null;
}

export interface MailStateSelectBuilder extends PromiseLike<MailStateSelectResult> {
  order?(column: string, options?: { ascending?: boolean }): MailStateSelectBuilder;
  range?(from: number, to: number): PromiseLike<MailStateSelectResult>;
}

export interface MailStateCloudClient {
  from(table: 'user_mail_state'): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(column: string, value: string): MailStateSelectBuilder;
      };
    };
    upsert(
      rows: Array<Record<string, unknown>>,
      options?: { onConflict?: string },
    ): PromiseLike<{ error: MailStateSupabaseError | null }>;
  };
}

export type SyncUserMailStateOnceResult =
  | {
      status: 'synced';
      pushed: number;
      applied: number;
      importResult: ImportMailStateResult;
      syncedAt: string;
    }
  | {
      status: 'migration-pending';
      error: string;
    }
  | {
      status: 'companion-outdated';
      error: string;
    };

export const EMPTY_IMPORT_MAIL_STATE_RESULT: ImportMailStateResult = {
  rulesAdded: 0,
  rulesDeleted: 0,
  linksAdded: 0,
  linksRemoved: 0,
  watermarksApplied: 0,
  threadsIgnored: 0,
  threadsUnignored: 0,
  threadsLinked: 0,
  proposalsDismissed: 0,
};

export function isMissingMailStateTableError(err: MailStateSupabaseError | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === 'PGRST205') return true;
  const msg = typeof err.message === 'string' ? err.message : '';
  return (
    /user_mail_state/i.test(msg) &&
    /(does not exist|could not find the table|schema cache|not found)/i.test(msg)
  );
}

function isUnknownCompanionMethodError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /unknown companion method/i.test(msg);
}

/**
 * Runs one full two-way per-user mail metadata sync pass between Local Companion (`local.db`)
 * and Supabase (`public.user_mail_state`).
 *
 * Every item entering or leaving the cloud passes through `sanitizeMailStateItem` so raw email
 * bodies, subjects, snippets, or attachments can never cross the boundary.
 */
export async function syncUserMailStateOnce(params: {
  cloud: MailStateCloudClient;
  companyId: string;
  userId: string;
  bridge: MailStateSyncBridge;
  dispatchEvent?: boolean;
}): Promise<SyncUserMailStateOnceResult> {
  const { cloud, companyId, userId, bridge, dispatchEvent = true } = params;

  // 1. Fetch remote rows (paginated in 1000-row pages when .range is supported)
  const rawRemoteRows: unknown[] = [];
  const baseQuery = cloud
    .from('user_mail_state')
    .select('kind, item_id, payload, deleted, updated_at')
    .eq('company_id', companyId)
    .eq('user_id', userId);

  if (typeof baseQuery.range === 'function') {
    for (let from = 0; ; from += CLOUD_SELECT_PAGE_SIZE) {
      let pageQuery = cloud
        .from('user_mail_state')
        .select('kind, item_id, payload, deleted, updated_at')
        .eq('company_id', companyId)
        .eq('user_id', userId);
      if (typeof pageQuery.order === 'function') {
        pageQuery = pageQuery.order('kind', { ascending: true });
        if (typeof pageQuery.order === 'function') {
          pageQuery = pageQuery.order('item_id', { ascending: true });
        }
      }
      const { data, error } = await pageQuery.range!(from, from + CLOUD_SELECT_PAGE_SIZE - 1);
      if (error) {
        if (isMissingMailStateTableError(error)) {
          return {
            status: 'migration-pending',
            error: error.message || 'Database migration for user_mail_state has not been applied yet.',
          };
        }
        throw new Error(error.message || 'Failed to fetch synced mail state.');
      }
      const rows = Array.isArray(data) ? data : [];
      rawRemoteRows.push(...rows);
      if (rows.length < CLOUD_SELECT_PAGE_SIZE) break;
    }
  } else {
    const { data, error } = await baseQuery;
    if (error) {
      if (isMissingMailStateTableError(error)) {
        return {
          status: 'migration-pending',
          error: error.message || 'Database migration for user_mail_state has not been applied yet.',
        };
      }
      throw new Error(error.message || 'Failed to fetch synced mail state.');
    }
    if (Array.isArray(data)) rawRemoteRows.push(...data);
  }

  const remoteItems: UserMailStateItem[] = [];
  for (const raw of rawRemoteRows) {
    if (!isPlainObject(raw)) continue;
    const clean = sanitizeMailStateItem({
      kind: raw.kind,
      itemId: raw.item_id,
      payload: raw.payload,
      deleted: raw.deleted,
      updatedAt: raw.updated_at,
    });
    if (clean) remoteItems.push(clean);
  }

  // 2. Export local state from Local Companion
  let rawLocalItems: UserMailStateItem[];
  try {
    rawLocalItems = await bridge.exportMailSyncState();
  } catch (err) {
    if (isUnknownCompanionMethodError(err)) {
      return {
        status: 'companion-outdated',
        error: 'Update Local Companion to enable cross-computer rule sync.',
      };
    }
    throw err;
  }

  const localItems: UserMailStateItem[] = [];
  for (const raw of rawLocalItems) {
    const clean = sanitizeMailStateItem(raw);
    if (clean) localItems.push(clean);
  }

  // 3. Compute deterministic merge plan
  const plan = mergeMailStateItems(localItems, remoteItems);

  // 4. Push local winners to Supabase in batches of 100
  let pushed = 0;
  for (let i = 0; i < plan.toPushToCloud.length; i += CLOUD_UPSERT_BATCH_SIZE) {
    const slice = plan.toPushToCloud.slice(i, i + CLOUD_UPSERT_BATCH_SIZE);
    const rows: Array<Record<string, unknown>> = [];
    for (const raw of slice) {
      const clean = sanitizeMailStateItem(raw);
      if (!clean) continue;
      rows.push({
        company_id: companyId,
        user_id: userId,
        kind: clean.kind,
        item_id: clean.itemId,
        payload: clean.payload,
        deleted: clean.deleted,
        updated_at: clean.updatedAt,
      });
    }
    if (rows.length === 0) continue;
    const { error } = await cloud
      .from('user_mail_state')
      .upsert(rows, { onConflict: 'company_id,user_id,kind,item_id' });
    if (error) {
      if (isMissingMailStateTableError(error)) {
        return {
          status: 'migration-pending',
          error: error.message || 'Database migration for user_mail_state has not been applied yet.',
        };
      }
      throw new Error(error.message || 'Failed to push synced mail state.');
    }
    pushed += rows.length;
  }

  // 5. Apply remote winners locally
  let importResult: ImportMailStateResult = { ...EMPTY_IMPORT_MAIL_STATE_RESULT };
  if (plan.toApplyLocally.length > 0) {
    importResult = await bridge.importMailSyncState(plan.toApplyLocally);
    const localChanges =
      importResult.rulesAdded +
      importResult.rulesDeleted +
      importResult.linksAdded +
      importResult.linksRemoved +
      importResult.watermarksApplied;
    if (
      dispatchEvent &&
      localChanges > 0 &&
      typeof globalThis !== 'undefined' &&
      'window' in globalThis &&
      typeof (globalThis as { window?: { dispatchEvent?: unknown } }).window?.dispatchEvent === 'function'
    ) {
      const win = (globalThis as unknown as { window: Window }).window;
      win.dispatchEvent(
        new CustomEvent(TRIAGE_CHANGED_EVENT, {
          detail: { source: MAIL_STATE_SYNC_EVENT_SOURCE },
        }),
      );
    }
  }

  return {
    status: 'synced',
    pushed,
    applied: plan.toApplyLocally.length,
    importResult,
    syncedAt: new Date().toISOString(),
  };
}
