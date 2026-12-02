// Point-in-time workspace backups and named checkpoints.
// Reconstructs exact BuildTrack backup snapshots for any hourly or daily restore point from
// record_history (cloud) or browser history (local) with zero extra database tables or cron jobs.
// Pure TypeScript (no React or browser APIs) so unit tests and tools can use it directly.

import type { BackupCheckpoint, Db } from '../../data';
import { META, SCHEMA } from '../../records';
import { ALL_LISTS, readyDb, RETIRED_LISTS } from '../../seed';
import type { HistorySource, ResolvedEntry } from './source';
export { backupsArea } from './area';

export interface DbCounts {
  jobs: number;
  accounts: number;
  people: number;
  documents: number;
  total: number;
}

export interface RestorePoint {
  id: string;
  granularity: 'hourly' | 'daily';
  /** Timestamp (ISO) of the final recorded change in this bucket. */
  at: string;
  /** Highest history seq in this bucket — exact cutoff for reconstruction. */
  seq: number;
  /** Distinct logical saves (changeIds) in this bucket. */
  changeCount: number;
  /** Total row-level edits in this bucket. */
  recordEdits: number;
  /** Distinct people/actors who made edits in this bucket. */
  actors: string[];
  /** First readable change description in this bucket, if any. */
  summary: string;
}

export interface BackupDiffSummary {
  before: DbCounts;
  after: DbCounts;
  lines: string[];
}

const IGNORED_COLLECTIONS = new Set<string>([SCHEMA, 'backupCheckpoints', ...RETIRED_LISTS]);
const HOURLY_WINDOW_MS = 48 * 60 * 60 * 1000;
const PAGE_SIZE = 1000;

function cloneValue<T>(v: T): T {
  if (v === null || v === undefined || typeof v !== 'object') return v;
  return JSON.parse(JSON.stringify(v)) as T;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localHourKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}`;
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Human-friendly workspace record summary (excludes backupCheckpoints metadata). */
export function summarizeDbCounts(db: Db): DbCounts {
  const raw = db as unknown as Record<string, unknown>;
  let total = 0;
  for (const key of ALL_LISTS) {
    if (key === 'backupCheckpoints') continue;
    const list = raw[key];
    if (Array.isArray(list)) total += list.length;
  }
  const jobs = db.jobs?.length ?? 0;
  const accounts = db.accounts?.length ?? 0;
  const people = db.people?.length ?? 0;
  const documents = (db.budgets?.length ?? 0) + (db.invoices?.length ?? 0) + (db.bills?.length ?? 0);
  return { jobs, accounts, people, documents, total };
}

/**
 * Groups history entries into Automatic Restore Points:
 * - Hourly buckets for the last 48 hours (only hours with changes)
 * - Daily buckets for older history (only days with changes)
 * Returned newest-first.
 */
export function buildRestorePoints(entries: readonly ResolvedEntry[], now: Date = new Date()): RestorePoint[] {
  const nowMs = now.getTime();
  const cutoffHourlyMs = nowMs - HOURLY_WINDOW_MS;

  type Bucket = {
    id: string;
    granularity: 'hourly' | 'daily';
    at: string;
    atMs: number;
    seq: number;
    changeIds: Set<string>;
    recordEdits: number;
    actors: Set<string>;
    summary: string;
  };

  const buckets = new Map<string, Bucket>();

  for (const e of entries) {
    if (IGNORED_COLLECTIONS.has(e.collection)) continue;
    const ms = Date.parse(e.at);
    if (Number.isNaN(ms)) continue;
    const d = new Date(ms);
    const granularity: 'hourly' | 'daily' = ms >= cutoffHourlyMs ? 'hourly' : 'daily';
    const id = granularity === 'hourly' ? `hour:${localHourKey(d)}` : `day:${localDayKey(d)}`;

    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = {
        id,
        granularity,
        at: e.at,
        atMs: ms,
        seq: e.seq,
        changeIds: new Set<string>(),
        recordEdits: 0,
        actors: new Set<string>(),
        summary: '',
      };
      buckets.set(id, bucket);
    }

    if (e.seq > bucket.seq) {
      bucket.seq = e.seq;
      bucket.at = e.at;
      bucket.atMs = ms;
    }
    bucket.changeIds.add(e.changeId);
    bucket.recordEdits += 1;
    if (e.who?.name) bucket.actors.add(e.who.name);
    if (!bucket.summary && e.description) bucket.summary = e.description;
  }

  return [...buckets.values()]
    .sort((a, b) => b.seq - a.seq)
    .map((b) => ({
      id: b.id,
      granularity: b.granularity,
      at: b.at,
      seq: b.seq,
      changeCount: b.changeIds.size,
      recordEdits: b.recordEdits,
      actors: [...b.actors],
      summary: b.summary,
    }));
}

/**
 * Reconstructs the exact Db state right after `targetSeq` by walking all history entries
 * strictly newer than `targetSeq` in reverse (`seq` descending) and undoing each row's change.
 * Named checkpoints (`backupCheckpoints`) are preserved from `currentDb`.
 */
export function reconstructDbAtSeq(currentDb: Db, entries: readonly ResolvedEntry[], targetSeq: number): Db {
  const next: Record<string, unknown> = cloneValue(currentDb as unknown as Record<string, unknown>);
  const toReverse = entries
    .filter((e) => e.seq > targetSeq && !IGNORED_COLLECTIONS.has(e.collection))
    .sort((a, b) => b.seq - a.seq);

  for (const e of toReverse) {
    if (e.collection === META) {
      if (e.before === null || e.before === undefined) {
        delete next[e.recordId];
      } else {
        next[e.recordId] = cloneValue(e.before);
      }
      continue;
    }

    const list = Array.isArray(next[e.collection]) ? ([...(next[e.collection] as { id: string }[])]) : [];
    const idx = list.findIndex((item) => item && item.id === e.recordId);

    if (e.before === null || e.before === undefined) {
      // Original op was an insert: reverse by removing the record
      if (idx >= 0) list.splice(idx, 1);
    } else {
      // Original op was an update or delete: reverse by restoring `before`
      const restored = cloneValue(e.before) as { id: string };
      if (idx >= 0) list[idx] = restored;
      else list.push(restored);
    }
    next[e.collection] = list;
  }

  // Always preserve existing named checkpoints so historical restores don't erase checkpoints
  next.backupCheckpoints = cloneValue(currentDb.backupCheckpoints ?? []);
  return readyDb(next);
}

/** Preserves existing checkpoints when restoring an older backup file or checkpoint. */
export function mergeCheckpointsOnRestore(currentDb: Db, restoredDb: Db): Db {
  const byId = new Map<string, BackupCheckpoint>();
  for (const c of restoredDb.backupCheckpoints ?? []) byId.set(c.id, c);
  for (const c of currentDb.backupCheckpoints ?? []) byId.set(c.id, c);
  const merged = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { ...restoredDb, backupCheckpoints: merged };
}

/** Human-readable preview of what restoring `targetDb` will change vs `currentDb`. */
export function diffBackupSummary(currentDb: Db, targetDb: Db): BackupDiffSummary {
  const before = summarizeDbCounts(currentDb);
  const after = summarizeDbCounts(targetDb);
  const lines: string[] = [];
  const push = (label: string, a: number, b: number) => {
    if (a !== b) lines.push(`${label}: ${a} → ${b}`);
  };
  push('Jobs', before.jobs, after.jobs);
  push('Companies', before.accounts, after.accounts);
  push('People', before.people, after.people);
  push('Documents', before.documents, after.documents);
  push('Total records', before.total, after.total);
  return { before, after, lines };
}

/** Clean timestamped backup filename (e.g. `buildtrack-backup-2026-12-02-1300.json`). */
export function backupFilename(at: Date | string = new Date(), label?: string): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  const stamp = Number.isNaN(d.getTime())
    ? new Date().toISOString().slice(0, 10)
    : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  const slug = label
    ? label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
    : '';
  return slug ? `buildtrack-checkpoint-${slug}-${stamp}.json` : `buildtrack-backup-${stamp}.json`;
}

/** Reads recent history pages (newest first) for building automatic hourly/daily restore points. */
export async function readHistoryForBackups(
  source: HistorySource,
  maxEntries = 3000,
): Promise<{ entries: ResolvedEntry[]; truncated: boolean }> {
  const entries: ResolvedEntry[] = [];
  let before: number | undefined;
  let truncated = false;

  while (entries.length < maxEntries) {
    const remaining = maxEntries - entries.length;
    const pageLimit = Math.min(PAGE_SIZE, remaining);
    const rows = await source.list({ before, limit: pageLimit });
    if (!rows.length) break;
    entries.push(...rows);
    if (rows.length < pageLimit) break;
    before = rows[rows.length - 1].seq;
    if (entries.length >= maxEntries) {
      truncated = true;
      break;
    }
  }

  return { entries, truncated };
}
