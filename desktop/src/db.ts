import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import type {
  LinkThreadInput,
  ListThreadsOptions,
  ListTriageOptions,
  LocalMailAccount,
  LocalMailAttachment,
  LocalMailMessage,
  LocalMailRule,
  LocalMailThread,
  LocalThreadLink,
  LocalTriageItem,
  MailDirection,
  MailLinkCollection,
  MailRuleAction,
  MailRuleMatchType,
  ThreadTriageStatus,
  TriageActionKind,
  TriageBucket,
  TriageResolution,
  TriageStatus,
} from '../../src/desktop';

import {
  canonicalLinkItemId,
  canonicalRuleItemId,
  canonicalWatermarkItemId,
  sanitizeMailStateItem,
  type ImportMailStateResult,
  type RuleSyncPayload,
  type ThreadLinkSyncPayload,
  type TriageWatermarkSyncPayload,
  type UserMailStateItem,
  type UserMailStateKind,
} from '../../src/core/mail-state-sync';
import { applyRuleRetroactively } from './mail/rules';
import { capStoredBodyHtml } from './mail/provider';

export const SCHEMA_VERSION = 5;

export interface PendingSyncedThreadState {
  links: ThreadLinkSyncPayload[];
  watermark: TriageWatermarkSyncPayload | null;
}

export type LocalDbErrorCode = 'FOREIGN_KEY_VIOLATION' | 'NOT_FOUND' | 'CORRUPT_ROW';

export class LocalDbError extends Error {
  readonly code: LocalDbErrorCode;

  constructor(code: LocalDbErrorCode, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'LocalDbError';
    this.code = code;
  }
}

export type UpsertThreadInput = Omit<LocalMailThread, 'triageStatus' | 'lastTriagedDate'> & {
  triageStatus?: ThreadTriageStatus;
  lastTriagedDate?: string | null;
};

export interface NewMailRule {
  id?: string;
  matchType: MailRuleMatchType;
  matchValue: string;
  action: MailRuleAction;
  target?: Record<string, unknown>;
  createdAt?: string;
}

export interface NewTriageItem {
  id: string;
  status?: TriageStatus;
  proposedBy: string;
  messageId: string;
  sourceRef: string;
  kind: TriageActionKind;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  rationale: string;
  bucket?: TriageBucket;
  summary?: string;
  createdAt?: string;
  resolvedAt?: string | null;
}

export interface LocalDb {
  readonly path: string;
  getSetting(key: string): string | null;
  setSetting(key: string, value: string | null): void;
  upsertAccount(account: LocalMailAccount): void;
  deleteAccount(id: string): void;
  listAccounts(): LocalMailAccount[];
  upsertThread(thread: UpsertThreadInput): void;
  getThread(threadId: string): LocalMailThread | null;
  linkThread(threadId: string, link: LinkThreadInput): LocalMailThread;
  linkThreadRecord(threadId: string, collection: MailLinkCollection, recordId: string): LocalThreadLink;
  unlinkThreadRecord(threadId: string, collection: MailLinkCollection, recordId: string): void;
  isLinkTombstoned(threadId: string, collection: MailLinkCollection, recordId: string): boolean;
  listThreadLinks(threadId: string): LocalThreadLink[];
  listLinkedThreadsForRecord(
    collection: MailLinkCollection,
    recordId: string,
    limit?: number,
  ): LocalMailThread[];
  markThreadTriaged(threadId: string, lastTriagedDate?: string): LocalMailThread;
  listThreads(options?: ListThreadsOptions): LocalMailThread[];
  listMailRules(): LocalMailRule[];
  addMailRule(rule: NewMailRule): LocalMailRule;
  deleteMailRule(id: string): void;
  exportMailSyncState(): UserMailStateItem[];
  importMailSyncState(items: readonly UserMailStateItem[]): ImportMailStateResult;
  getPendingSyncedThreadState(threadId: string): PendingSyncedThreadState;
  upsertMessage(message: LocalMailMessage): void;
  getMessage(messageId: string): LocalMailMessage | null;
  listThreadMessages(threadId: string): LocalMailMessage[];
  insertTriageItem(item: NewTriageItem): LocalTriageItem;
  listTriageItems(options?: ListTriageOptions): LocalTriageItem[];
  resolveTriageItem(id: string, resolution: TriageResolution, resolvedAt?: string): LocalTriageItem;
  pendingTriageCount(): number;
  close(): void;
}

interface Migration {
  version: number;
  name: string;
  sql?: string;
  run?: (sqlite: DatabaseSync) => void;
}

const VALID_THREAD_TRIAGE_STATUSES = new Set<string>(['new', 'queued', 'triaged', 'ignored']);
const VALID_TRIAGE_BUCKETS = new Set<string>(['decision', 'action', 'fyi', 'unmatched']);
const VALID_MAIL_LINK_COLLECTIONS = new Set<string>(['jobs', 'projects', 'tasks', 'people', 'accounts']);
const VALID_MAIL_RULE_MATCH_TYPES = new Set<string>([
  'sender_email',
  'sender_domain',
  'subject_contains',
  'list_unsubscribe',
]);
const VALID_MAIL_RULE_ACTIONS = new Set<string>(['ignore', 'keep', 'auto_link']);

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS mail_accounts (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        email TEXT NOT NULL,
        sync_cursor TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mail_threads (
        thread_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        last_date TEXT NOT NULL,
        linked_project_id TEXT,
        linked_job_id TEXT,
        ignored INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_mail_threads_last_date
        ON mail_threads (last_date DESC);

      CREATE TABLE IF NOT EXISTS mail_messages (
        message_id TEXT PRIMARY KEY,
        source_ref TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        from_addr TEXT NOT NULL,
        to_addrs_json TEXT NOT NULL,
        cc_addrs_json TEXT NOT NULL,
        date TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
        snippet TEXT NOT NULL,
        body_text TEXT NOT NULL,
        attachments_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mail_messages_thread_date
        ON mail_messages (thread_id, date);
      CREATE INDEX IF NOT EXISTS idx_mail_messages_source_ref
        ON mail_messages (source_ref);

      CREATE TABLE IF NOT EXISTS triage_items (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'dismissed')),
        proposed_by TEXT NOT NULL,
        message_id TEXT NOT NULL REFERENCES mail_messages(message_id) ON DELETE CASCADE,
        source_ref TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_json TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        rationale TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_triage_items_status_created
        ON triage_items (status, created_at);

      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'triage_v2_rules_links_watermarks',
    sql: `
      CREATE TABLE IF NOT EXISTS mail_rules (
        id TEXT PRIMARY KEY,
        match_type TEXT NOT NULL CHECK (match_type IN ('sender_email', 'sender_domain', 'subject_contains', 'list_unsubscribe')),
        match_value TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('ignore', 'auto_link')),
        target_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      ALTER TABLE mail_threads ADD COLUMN triage_status TEXT NOT NULL DEFAULT 'new'
        CHECK (triage_status IN ('new', 'queued', 'triaged', 'ignored'));
      ALTER TABLE mail_threads ADD COLUMN last_triaged_date TEXT;

      CREATE TABLE IF NOT EXISTS mail_thread_links (
        thread_id TEXT NOT NULL REFERENCES mail_threads(thread_id) ON DELETE CASCADE,
        collection TEXT NOT NULL CHECK (collection IN ('jobs', 'projects', 'tasks', 'people', 'accounts')),
        record_id TEXT NOT NULL,
        linked_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, collection, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_mail_thread_links_record
        ON mail_thread_links (collection, record_id);

      ALTER TABLE mail_messages ADD COLUMN rfc_message_id TEXT;
      ALTER TABLE mail_messages ADD COLUMN list_unsubscribe TEXT;

      ALTER TABLE triage_items ADD COLUMN bucket TEXT NOT NULL DEFAULT 'action'
        CHECK (bucket IN ('decision', 'action', 'fyi', 'unmatched'));
      ALTER TABLE triage_items ADD COLUMN summary TEXT NOT NULL DEFAULT '';

      UPDATE mail_threads SET triage_status = 'ignored' WHERE ignored = 1;
      UPDATE mail_threads
        SET triage_status = 'queued'
        WHERE triage_status = 'new'
          AND EXISTS (
            SELECT 1
            FROM triage_items ti
            JOIN mail_messages mm ON mm.message_id = ti.message_id
            WHERE mm.thread_id = mail_threads.thread_id
              AND ti.status = 'pending'
          );

      INSERT OR IGNORE INTO mail_thread_links (thread_id, collection, record_id, linked_at)
        SELECT thread_id, 'projects', linked_project_id, last_date
        FROM mail_threads
        WHERE linked_project_id IS NOT NULL AND linked_project_id != '';

      INSERT OR IGNORE INTO mail_thread_links (thread_id, collection, record_id, linked_at)
        SELECT thread_id, 'jobs', linked_job_id, last_date
        FROM mail_threads
        WHERE linked_job_id IS NOT NULL AND linked_job_id != '';
    `,
  },
  {
    version: 3,
    name: 'mail_rules_keep_action',
    sql: `
      CREATE TABLE mail_rules_new (
        id TEXT PRIMARY KEY,
        match_type TEXT NOT NULL CHECK (match_type IN ('sender_email', 'sender_domain', 'subject_contains', 'list_unsubscribe')),
        match_value TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('ignore', 'keep', 'auto_link')),
        target_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      INSERT INTO mail_rules_new (id, match_type, match_value, action, target_json, created_at)
        SELECT id, match_type, match_value, action, target_json, created_at
        FROM mail_rules;

      DROP TABLE mail_rules;
      ALTER TABLE mail_rules_new RENAME TO mail_rules;
    `,
  },
  {
    version: 4,
    name: 'mail_state_sync_journal',
    sql: `
      CREATE TABLE IF NOT EXISTS mail_state_sync (
        kind         TEXT NOT NULL,
        item_id      TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        deleted      INTEGER NOT NULL DEFAULT 0,
        updated_at   TEXT NOT NULL,
        PRIMARY KEY (kind, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_mail_state_sync_updated
        ON mail_state_sync (updated_at DESC);
    `,
  },
  {
    version: 5,
    name: 'mail_messages_body_html',
    run: (sqlite) => {
      const cols = sqlite.prepare('PRAGMA table_info(mail_messages)').all() as SqlRow[];
      const hasBodyHtml = cols.some((col) => col.name === 'body_html');
      if (!hasBodyHtml) {
        sqlite.exec('ALTER TABLE mail_messages ADD COLUMN body_html TEXT');
      }
    },
  },
];

type SqlRow = Record<string, SQLOutputValue>;

function asString(value: SQLOutputValue, field: string): string {
  if (typeof value !== 'string') {
    throw new LocalDbError('CORRUPT_ROW', `Expected string for ${field}`);
  }
  return value;
}

function asNullableString(value: SQLOutputValue, field: string): string | null {
  if (value === null || value === undefined) return null;
  return asString(value, field);
}

function asJson<T>(value: SQLOutputValue, field: string): T {
  const raw = asString(value, field);
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid JSON in ${field}`, err);
  }
}

function parseAccountRow(row: SqlRow): LocalMailAccount {
  return {
    id: asString(row.id, 'mail_accounts.id'),
    provider: asString(row.provider, 'mail_accounts.provider'),
    email: asString(row.email, 'mail_accounts.email'),
    syncCursor: asNullableString(row.sync_cursor, 'mail_accounts.sync_cursor'),
    updatedAt: asString(row.updated_at, 'mail_accounts.updated_at'),
  };
}

function parseThreadRow(row: SqlRow): LocalMailThread {
  const triageStatus = asString(row.triage_status, 'mail_threads.triage_status');
  if (!VALID_THREAD_TRIAGE_STATUSES.has(triageStatus)) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid thread triage_status: ${triageStatus}`);
  }
  return {
    threadId: asString(row.thread_id, 'mail_threads.thread_id'),
    accountId: asString(row.account_id, 'mail_threads.account_id'),
    subject: asString(row.subject, 'mail_threads.subject'),
    lastDate: asString(row.last_date, 'mail_threads.last_date'),
    linkedProjectId: asNullableString(row.linked_project_id, 'mail_threads.linked_project_id'),
    linkedJobId: asNullableString(row.linked_job_id, 'mail_threads.linked_job_id'),
    ignored: Number(row.ignored) !== 0,
    triageStatus: triageStatus as ThreadTriageStatus,
    lastTriagedDate: asNullableString(row.last_triaged_date, 'mail_threads.last_triaged_date'),
  };
}

function parseMessageRow(row: SqlRow): LocalMailMessage {
  const direction = asString(row.direction, 'mail_messages.direction');
  if (direction !== 'inbound' && direction !== 'outbound') {
    throw new LocalDbError('CORRUPT_ROW', `Invalid mail direction: ${direction}`);
  }
  return {
    messageId: asString(row.message_id, 'mail_messages.message_id'),
    sourceRef: asString(row.source_ref, 'mail_messages.source_ref'),
    threadId: asString(row.thread_id, 'mail_messages.thread_id'),
    accountId: asString(row.account_id, 'mail_messages.account_id'),
    fromAddr: asString(row.from_addr, 'mail_messages.from_addr'),
    toAddrs: asJson<string[]>(row.to_addrs_json, 'mail_messages.to_addrs_json'),
    ccAddrs: asJson<string[]>(row.cc_addrs_json, 'mail_messages.cc_addrs_json'),
    date: asString(row.date, 'mail_messages.date'),
    direction: direction as MailDirection,
    snippet: asString(row.snippet, 'mail_messages.snippet'),
    bodyText: asString(row.body_text, 'mail_messages.body_text'),
    bodyHtml: asNullableString(row.body_html, 'mail_messages.body_html'),
    attachments: asJson<LocalMailAttachment[]>(row.attachments_json, 'mail_messages.attachments_json'),
    rfcMessageId: asNullableString(row.rfc_message_id, 'mail_messages.rfc_message_id'),
    listUnsubscribe: asNullableString(row.list_unsubscribe, 'mail_messages.list_unsubscribe'),
  };
}

function parseTriageRow(row: SqlRow): LocalTriageItem {
  const status = asString(row.status, 'triage_items.status');
  if (status !== 'pending' && status !== 'approved' && status !== 'dismissed') {
    throw new LocalDbError('CORRUPT_ROW', `Invalid triage status: ${status}`);
  }
  const bucket = asString(row.bucket, 'triage_items.bucket');
  if (!VALID_TRIAGE_BUCKETS.has(bucket)) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid triage bucket: ${bucket}`);
  }
  return {
    id: asString(row.id, 'triage_items.id'),
    status: status as TriageStatus,
    proposedBy: asString(row.proposed_by, 'triage_items.proposed_by'),
    messageId: asString(row.message_id, 'triage_items.message_id'),
    sourceRef: asString(row.source_ref, 'triage_items.source_ref'),
    kind: asString(row.kind, 'triage_items.kind') as TriageActionKind,
    target: asJson<Record<string, unknown>>(row.target_json, 'triage_items.target_json'),
    payload: asJson<Record<string, unknown>>(row.payload_json, 'triage_items.payload_json'),
    rationale: asString(row.rationale, 'triage_items.rationale'),
    bucket: bucket as TriageBucket,
    summary: asString(row.summary, 'triage_items.summary'),
    createdAt: asString(row.created_at, 'triage_items.created_at'),
    resolvedAt: asNullableString(row.resolved_at, 'triage_items.resolved_at'),
  };
}

function parseMailRuleRow(row: SqlRow): LocalMailRule {
  const matchType = asString(row.match_type, 'mail_rules.match_type');
  if (!VALID_MAIL_RULE_MATCH_TYPES.has(matchType)) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid mail rule match_type: ${matchType}`);
  }
  const action = asString(row.action, 'mail_rules.action');
  if (!VALID_MAIL_RULE_ACTIONS.has(action)) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid mail rule action: ${action}`);
  }
  return {
    id: asString(row.id, 'mail_rules.id'),
    matchType: matchType as MailRuleMatchType,
    matchValue: asString(row.match_value, 'mail_rules.match_value'),
    action: action as MailRuleAction,
    target: asJson<Record<string, unknown>>(row.target_json, 'mail_rules.target_json'),
    createdAt: asString(row.created_at, 'mail_rules.created_at'),
  };
}

function parseThreadLinkRow(row: SqlRow): LocalThreadLink {
  const collection = asString(row.collection, 'mail_thread_links.collection');
  if (!VALID_MAIL_LINK_COLLECTIONS.has(collection)) {
    throw new LocalDbError('CORRUPT_ROW', `Invalid mail_thread_links.collection: ${collection}`);
  }
  return {
    threadId: asString(row.thread_id, 'mail_thread_links.thread_id'),
    collection: collection as MailLinkCollection,
    recordId: asString(row.record_id, 'mail_thread_links.record_id'),
    linkedAt: asString(row.linked_at, 'mail_thread_links.linked_at'),
  };
}

function tightenFilePermissions(dbPath: string): void {
  if (process.platform === 'win32' || dbPath === ':memory:') return;
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (existsSync(file)) chmodSync(file, 0o600);
  }
}

function isForeignKeyError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { errstr?: string; message: string }).errstr ?? err.message;
  return /FOREIGN KEY constraint failed/i.test(code) || /FOREIGN KEY constraint failed/i.test(err.message);
}

function runMigrations(sqlite: DatabaseSync): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (sqlite.prepare('SELECT version FROM schema_migrations').all() as SqlRow[]).map((r) => Number(r.version)),
  );
  const recordMigration = sqlite.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (migration.sql) sqlite.exec(migration.sql);
      if (migration.run) migration.run(sqlite);
      recordMigration.run(migration.version, migration.name, new Date().toISOString());
      sqlite.exec('COMMIT');
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  }
}

export function openLocalDb(dbPath: string): LocalDb {
  const resolvedPath = dbPath === ':memory:' ? ':memory:' : resolve(dbPath);
  if (resolvedPath !== ':memory:') {
    const parentDir = dirname(resolvedPath);
    mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32' && parentDir !== resolve(tmpdir()) && parentDir !== '/') {
      chmodSync(parentDir, 0o700);
    }
  }

  const sqlite = new DatabaseSync(resolvedPath);
  let closed = false;

  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    tightenFilePermissions(resolvedPath);
    runMigrations(sqlite);
    tightenFilePermissions(resolvedPath);
  } catch (err) {
    sqlite.close();
    throw err;
  }

  const THREAD_COLS = `thread_id, account_id, subject, last_date, linked_project_id, linked_job_id, ignored, triage_status, last_triaged_date`;
  const MESSAGE_COLS = `message_id, source_ref, thread_id, account_id, from_addr, to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, body_html, attachments_json, rfc_message_id, list_unsubscribe`;
  const TRIAGE_COLS = `id, status, proposed_by, message_id, source_ref, kind, target_json, payload_json, rationale, bucket, summary, created_at, resolved_at`;

  const stmts = {
    getSetting: sqlite.prepare('SELECT value FROM kv WHERE key = ?'),
    setSetting: sqlite.prepare(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ),
    deleteSetting: sqlite.prepare('DELETE FROM kv WHERE key = ?'),

    upsertAccount: sqlite.prepare(`
      INSERT INTO mail_accounts (id, provider, email, sync_cursor, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        provider = excluded.provider,
        email = excluded.email,
        sync_cursor = excluded.sync_cursor,
        updated_at = excluded.updated_at
    `),
    listAccounts: sqlite.prepare(
      'SELECT id, provider, email, sync_cursor, updated_at FROM mail_accounts ORDER BY email ASC, id ASC',
    ),
    deleteAccount: sqlite.prepare('DELETE FROM mail_accounts WHERE id = ?'),

    upsertThread: sqlite.prepare(`
      INSERT INTO mail_threads (
        thread_id, account_id, subject, last_date, linked_project_id, linked_job_id, ignored,
        triage_status, last_triaged_date
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        account_id = excluded.account_id,
        subject = excluded.subject,
        last_date = excluded.last_date,
        linked_project_id = excluded.linked_project_id,
        linked_job_id = excluded.linked_job_id,
        ignored = excluded.ignored,
        triage_status = excluded.triage_status,
        last_triaged_date = excluded.last_triaged_date
    `),
    getThread: sqlite.prepare(`
      SELECT ${THREAD_COLS}
      FROM mail_threads
      WHERE thread_id = ?
    `),
    setThreadLinkedProject: sqlite.prepare(
      'UPDATE mail_threads SET linked_project_id = ? WHERE thread_id = ?',
    ),
    setThreadLinkedJob: sqlite.prepare(
      'UPDATE mail_threads SET linked_job_id = ? WHERE thread_id = ?',
    ),
    markThreadTriaged: sqlite.prepare(
      "UPDATE mail_threads SET triage_status = 'triaged', last_triaged_date = ?, ignored = 0 WHERE thread_id = ?",
    ),
    markThreadQueued: sqlite.prepare(
      "UPDATE mail_threads SET triage_status = 'queued' WHERE thread_id = ? AND triage_status != 'ignored'",
    ),
    markQueuedThreadTriaged: sqlite.prepare(
      "UPDATE mail_threads SET triage_status = 'triaged', last_triaged_date = last_date WHERE thread_id = ? AND triage_status = 'queued'",
    ),
    updateThreadWatermark: sqlite.prepare(
      'UPDATE mail_threads SET ignored = ?, triage_status = ?, last_triaged_date = ? WHERE thread_id = ?',
    ),
    listAllThreadWatermarks: sqlite.prepare(`
      SELECT thread_id, last_date, ignored, triage_status, last_triaged_date
      FROM mail_threads
      WHERE ignored = 1 OR triage_status = 'triaged'
    `),

    insertThreadLink: sqlite.prepare(`
      INSERT INTO mail_thread_links (thread_id, collection, record_id, linked_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(thread_id, collection, record_id) DO NOTHING
    `),
    getThreadLink: sqlite.prepare(`
      SELECT thread_id, collection, record_id, linked_at
      FROM mail_thread_links
      WHERE thread_id = ? AND collection = ? AND record_id = ?
    `),
    listAllThreadLinks: sqlite.prepare(`
      SELECT thread_id, collection, record_id, linked_at
      FROM mail_thread_links
    `),
    listThreadLinksByCollection: sqlite.prepare(`
      SELECT thread_id, collection, record_id, linked_at
      FROM mail_thread_links
      WHERE thread_id = ? AND collection = ?
    `),
    deleteThreadLink: sqlite.prepare(
      'DELETE FROM mail_thread_links WHERE thread_id = ? AND collection = ? AND record_id = ?',
    ),
    deleteThreadLinksByCollection: sqlite.prepare(
      'DELETE FROM mail_thread_links WHERE thread_id = ? AND collection = ?',
    ),
    firstThreadLinkByCollection: sqlite.prepare(`
      SELECT record_id
      FROM mail_thread_links
      WHERE thread_id = ? AND collection = ?
      ORDER BY linked_at ASC, record_id ASC
      LIMIT 1
    `),
    listThreadLinks: sqlite.prepare(`
      SELECT thread_id, collection, record_id, linked_at
      FROM mail_thread_links
      WHERE thread_id = ?
      ORDER BY linked_at ASC, collection ASC, record_id ASC
    `),
    listLinkedThreadsForRecord: sqlite.prepare(`
      SELECT t.thread_id, t.account_id, t.subject, t.last_date,
             t.linked_project_id, t.linked_job_id, t.ignored,
             t.triage_status, t.last_triaged_date
      FROM mail_threads t
      JOIN mail_thread_links l ON l.thread_id = t.thread_id
      WHERE l.collection = ? AND l.record_id = ? AND t.ignored = 0
      ORDER BY t.last_date DESC, t.thread_id ASC
      LIMIT ?
    `),

    listMailRules: sqlite.prepare(`
      SELECT id, match_type, match_value, action, target_json, created_at
      FROM mail_rules
      ORDER BY created_at DESC, id ASC
    `),
    getMailRule: sqlite.prepare(`
      SELECT id, match_type, match_value, action, target_json, created_at
      FROM mail_rules
      WHERE id = ?
    `),
    insertMailRule: sqlite.prepare(`
      INSERT INTO mail_rules (id, match_type, match_value, action, target_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    deleteMailRule: sqlite.prepare('DELETE FROM mail_rules WHERE id = ?'),

    upsertMailStateSync: sqlite.prepare(`
      INSERT INTO mail_state_sync (kind, item_id, payload_json, deleted, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(kind, item_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        deleted = excluded.deleted,
        updated_at = excluded.updated_at
    `),
    getMailStateSync: sqlite.prepare(`
      SELECT kind, item_id, payload_json, deleted, updated_at
      FROM mail_state_sync
      WHERE kind = ? AND item_id = ?
    `),
    listMailStateSync: sqlite.prepare(`
      SELECT kind, item_id, payload_json, deleted, updated_at
      FROM mail_state_sync
      ORDER BY kind ASC, item_id ASC
    `),
    listLiveSyncedThreadLinks: sqlite.prepare(`
      SELECT kind, item_id, payload_json, deleted, updated_at
      FROM mail_state_sync
      WHERE kind = 'thread_link' AND deleted = 0 AND json_extract(payload_json, '$.threadId') = ?
    `),

    upsertMessage: sqlite.prepare(`
      INSERT INTO mail_messages (
        message_id, source_ref, thread_id, account_id, from_addr,
        to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, body_html, attachments_json,
        rfc_message_id, list_unsubscribe
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET
        source_ref = excluded.source_ref,
        thread_id = excluded.thread_id,
        account_id = excluded.account_id,
        from_addr = excluded.from_addr,
        to_addrs_json = excluded.to_addrs_json,
        cc_addrs_json = excluded.cc_addrs_json,
        date = excluded.date,
        direction = excluded.direction,
        snippet = excluded.snippet,
        body_text = excluded.body_text,
        body_html = COALESCE(excluded.body_html, mail_messages.body_html),
        attachments_json = excluded.attachments_json,
        rfc_message_id = excluded.rfc_message_id,
        list_unsubscribe = excluded.list_unsubscribe
    `),
    getMessage: sqlite.prepare(`
      SELECT ${MESSAGE_COLS}
      FROM mail_messages
      WHERE message_id = ?
    `),
    getMessageThreadId: sqlite.prepare('SELECT thread_id FROM mail_messages WHERE message_id = ?'),
    listThreadMessages: sqlite.prepare(`
      SELECT ${MESSAGE_COLS}
      FROM mail_messages
      WHERE thread_id = ?
      ORDER BY date ASC, message_id ASC
    `),

    insertTriageItem: sqlite.prepare(`
      INSERT INTO triage_items (
        id, status, proposed_by, message_id, source_ref, kind,
        target_json, payload_json, rationale, bucket, summary, created_at, resolved_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getTriageItem: sqlite.prepare(`
      SELECT ${TRIAGE_COLS}
      FROM triage_items
      WHERE id = ?
    `),
    resolveTriageItem: sqlite.prepare(
      'UPDATE triage_items SET status = ?, resolved_at = ? WHERE id = ?',
    ),
    pendingTriageCount: sqlite.prepare(
      "SELECT COUNT(*) AS count FROM triage_items WHERE status = 'pending'",
    ),
    pendingThreadTriageCount: sqlite.prepare(`
      SELECT COUNT(*) AS count
      FROM triage_items ti
      JOIN mail_messages mm ON mm.message_id = ti.message_id
      WHERE mm.thread_id = ? AND ti.status = 'pending'
    `),
  };

  let activeImportIncomingKeys: Set<string> | null = null;

  function safeIsoFallback(raw: string | null | undefined): string {
    if (typeof raw === 'string' && raw.trim()) {
      const ms = Date.parse(raw.trim());
      if (Number.isFinite(ms)) return new Date(ms).toISOString();
    }
    return '1970-01-01T00:00:00.000Z';
  }

  function maxIso(a: string | null, b: string | null): string | null {
    if (!a) return b;
    if (!b) return a;
    const ma = Date.parse(a);
    const mb = Date.parse(b);
    if (Number.isFinite(ma) && Number.isFinite(mb) && ma !== mb) {
      return ma > mb ? a : b;
    }
    return a >= b ? a : b;
  }

  function syncKey(kind: UserMailStateKind, itemId: string): string {
    return `${kind}\0${itemId}`;
  }

  function recordSyncState(rawItem: UserMailStateItem, forceOverwrite = false): void {
    const clean = sanitizeMailStateItem(rawItem);
    if (!clean) return;
    if (!forceOverwrite && activeImportIncomingKeys?.has(syncKey(clean.kind, clean.itemId))) {
      return;
    }
    stmts.upsertMailStateSync.run(
      clean.kind,
      clean.itemId,
      JSON.stringify(clean.payload),
      clean.deleted ? 1 : 0,
      clean.updatedAt,
    );
  }

  function hasLiveSyncRow(kind: UserMailStateKind, itemId: string): boolean {
    const row = stmts.getMailStateSync.get(kind, itemId) as SqlRow | undefined;
    return row !== undefined && Number(row.deleted) === 0;
  }

  function parseMailStateSyncRow(row: SqlRow): UserMailStateItem | null {
    let payload: unknown;
    try {
      payload = JSON.parse(asString(row.payload_json, 'mail_state_sync.payload_json'));
    } catch {
      return null;
    }
    return sanitizeMailStateItem({
      kind: row.kind,
      itemId: row.item_id,
      payload,
      deleted: Number(row.deleted) !== 0,
      updatedAt: row.updated_at,
    });
  }

  function parseLinkCoords(
    item: UserMailStateItem,
  ): { threadId: string; collection: MailLinkCollection; recordId: string } | null {
    const p = item.payload;
    if (
      typeof p.threadId === 'string' &&
      p.threadId.trim() &&
      typeof p.collection === 'string' &&
      VALID_MAIL_LINK_COLLECTIONS.has(p.collection) &&
      typeof p.recordId === 'string' &&
      p.recordId.trim()
    ) {
      return {
        threadId: p.threadId.trim(),
        collection: p.collection as MailLinkCollection,
        recordId: p.recordId.trim(),
      };
    }
    if (item.itemId.startsWith('link:') && !item.itemId.includes('~')) {
      const parts = item.itemId.slice(5).split('::');
      if (
        parts.length === 3 &&
        parts[0].trim() &&
        VALID_MAIL_LINK_COLLECTIONS.has(parts[1]) &&
        parts[2].trim()
      ) {
        return {
          threadId: parts[0].trim(),
          collection: parts[1] as MailLinkCollection,
          recordId: parts[2].trim(),
        };
      }
    }
    return null;
  }

  function syncLegacyThreadLinkMirror(threadId: string, collection: MailLinkCollection): void {
    if (collection === 'projects') {
      const remaining = stmts.firstThreadLinkByCollection.get(threadId, 'projects') as SqlRow | undefined;
      const nextProjectId = remaining ? asString(remaining.record_id, 'mail_thread_links.record_id') : null;
      stmts.setThreadLinkedProject.run(nextProjectId, threadId);
    } else if (collection === 'jobs') {
      const remaining = stmts.firstThreadLinkByCollection.get(threadId, 'jobs') as SqlRow | undefined;
      const nextJobId = remaining ? asString(remaining.record_id, 'mail_thread_links.record_id') : null;
      stmts.setThreadLinkedJob.run(nextJobId, threadId);
    }
  }

  const api: LocalDb = {
    path: resolvedPath,

    getSetting(key: string): string | null {
      const row = stmts.getSetting.get(key) as SqlRow | undefined;
      return row ? asString(row.value, 'kv.value') : null;
    },

    setSetting(key: string, value: string | null): void {
      if (value === null) {
        stmts.deleteSetting.run(key);
      } else {
        stmts.setSetting.run(key, value);
      }
    },

    upsertAccount(account: LocalMailAccount): void {
      stmts.upsertAccount.run(
        account.id,
        account.provider,
        account.email,
        account.syncCursor,
        account.updatedAt,
      );
    },

    deleteAccount(id: string): void {
      stmts.deleteAccount.run(id);
    },

    listAccounts(): LocalMailAccount[] {
      return (stmts.listAccounts.all() as SqlRow[]).map(parseAccountRow);
    },

    upsertThread(thread: UpsertThreadInput): void {
      const existingRow = stmts.getThread.get(thread.threadId) as SqlRow | undefined;
      const prev = existingRow ? parseThreadRow(existingRow) : null;

      let ignored = thread.ignored;
      let triageStatus: ThreadTriageStatus =
        thread.triageStatus ?? (ignored ? 'ignored' : 'new');

      if (prev && prev.ignored && !ignored && thread.triageStatus === 'ignored') {
        triageStatus = 'new';
      } else if (ignored) {
        triageStatus = 'ignored';
      } else if (triageStatus === 'ignored') {
        ignored = true;
      }

      const lastTriagedDate =
        thread.lastTriagedDate !== undefined ? thread.lastTriagedDate : null;

      stmts.upsertThread.run(
        thread.threadId,
        thread.accountId,
        thread.subject,
        thread.lastDate,
        thread.linkedProjectId,
        thread.linkedJobId,
        ignored ? 1 : 0,
        triageStatus,
        lastTriagedDate,
      );

      if (thread.linkedProjectId) {
        stmts.insertThreadLink.run(thread.threadId, 'projects', thread.linkedProjectId, thread.lastDate);
      }
      if (thread.linkedJobId) {
        stmts.insertThreadLink.run(thread.threadId, 'jobs', thread.linkedJobId, thread.lastDate);
      }
    },

    getThread(threadId: string): LocalMailThread | null {
      const row = stmts.getThread.get(threadId) as SqlRow | undefined;
      return row ? parseThreadRow(row) : null;
    },

    linkThread(threadId: string, link: LinkThreadInput): LocalMailThread {
      const existing = stmts.getThread.get(threadId) as SqlRow | undefined;
      if (!existing) {
        throw new LocalDbError('NOT_FOUND', `Mail thread "${threadId}" does not exist`);
      }
      const prev = parseThreadRow(existing);
      const nextIgnored = link.ignored !== undefined ? link.ignored : prev.ignored;
      let nextTriageStatus = prev.triageStatus;
      if (link.ignored === true) {
        nextTriageStatus = 'ignored';
      } else if (link.ignored === false && prev.triageStatus === 'ignored') {
        nextTriageStatus = 'new';
      }

      const next: LocalMailThread = {
        ...prev,
        linkedProjectId: link.projectId !== undefined ? link.projectId : prev.linkedProjectId,
        linkedJobId: link.jobId !== undefined ? link.jobId : prev.linkedJobId,
        ignored: nextIgnored,
        triageStatus: nextTriageStatus,
      };
      stmts.upsertThread.run(
        next.threadId,
        next.accountId,
        next.subject,
        next.lastDate,
        next.linkedProjectId,
        next.linkedJobId,
        next.ignored ? 1 : 0,
        next.triageStatus,
        next.lastTriagedDate,
      );

      const now = new Date().toISOString();
      if (link.projectId !== undefined) {
        if (link.projectId === null) {
          const existingLinks = (stmts.listThreadLinksByCollection.all(threadId, 'projects') as SqlRow[]).map(
            parseThreadLinkRow,
          );
          stmts.deleteThreadLinksByCollection.run(threadId, 'projects');
          for (const removed of existingLinks) {
            recordSyncState({
              kind: 'thread_link',
              itemId: canonicalLinkItemId(threadId, 'projects', removed.recordId),
              payload: { threadId, collection: 'projects', recordId: removed.recordId, createdAt: removed.linkedAt },
              deleted: true,
              updatedAt: now,
            });
          }
        } else {
          if (prev.linkedProjectId && prev.linkedProjectId !== link.projectId) {
            stmts.deleteThreadLink.run(threadId, 'projects', prev.linkedProjectId);
            recordSyncState({
              kind: 'thread_link',
              itemId: canonicalLinkItemId(threadId, 'projects', prev.linkedProjectId),
              payload: { threadId, collection: 'projects', recordId: prev.linkedProjectId },
              deleted: true,
              updatedAt: now,
            });
          }
          stmts.insertThreadLink.run(threadId, 'projects', link.projectId, now);
          const inserted = stmts.getThreadLink.get(threadId, 'projects', link.projectId) as SqlRow | undefined;
          const linkedAt = inserted ? parseThreadLinkRow(inserted).linkedAt : now;
          const linkItemId = canonicalLinkItemId(threadId, 'projects', link.projectId);
          if (!hasLiveSyncRow('thread_link', linkItemId)) {
            recordSyncState({
              kind: 'thread_link',
              itemId: linkItemId,
              payload: { threadId, collection: 'projects', recordId: link.projectId, createdAt: linkedAt },
              deleted: false,
              updatedAt: now,
            });
          }
        }
      }
      if (link.jobId !== undefined) {
        if (link.jobId === null) {
          const existingLinks = (stmts.listThreadLinksByCollection.all(threadId, 'jobs') as SqlRow[]).map(
            parseThreadLinkRow,
          );
          stmts.deleteThreadLinksByCollection.run(threadId, 'jobs');
          for (const removed of existingLinks) {
            recordSyncState({
              kind: 'thread_link',
              itemId: canonicalLinkItemId(threadId, 'jobs', removed.recordId),
              payload: { threadId, collection: 'jobs', recordId: removed.recordId, createdAt: removed.linkedAt },
              deleted: true,
              updatedAt: now,
            });
          }
        } else {
          if (prev.linkedJobId && prev.linkedJobId !== link.jobId) {
            stmts.deleteThreadLink.run(threadId, 'jobs', prev.linkedJobId);
            recordSyncState({
              kind: 'thread_link',
              itemId: canonicalLinkItemId(threadId, 'jobs', prev.linkedJobId),
              payload: { threadId, collection: 'jobs', recordId: prev.linkedJobId },
              deleted: true,
              updatedAt: now,
            });
          }
          stmts.insertThreadLink.run(threadId, 'jobs', link.jobId, now);
          const inserted = stmts.getThreadLink.get(threadId, 'jobs', link.jobId) as SqlRow | undefined;
          const linkedAt = inserted ? parseThreadLinkRow(inserted).linkedAt : now;
          const linkItemId = canonicalLinkItemId(threadId, 'jobs', link.jobId);
          if (!hasLiveSyncRow('thread_link', linkItemId)) {
            recordSyncState({
              kind: 'thread_link',
              itemId: linkItemId,
              payload: { threadId, collection: 'jobs', recordId: link.jobId, createdAt: linkedAt },
              deleted: false,
              updatedAt: now,
            });
          }
        }
      }

      if (link.ignored !== undefined) {
        const wmItemId = canonicalWatermarkItemId(threadId);
        const wmStatus = next.triageStatus === 'queued' ? 'new' : next.triageStatus;
        if (
          next.ignored !== prev.ignored ||
          next.triageStatus !== prev.triageStatus ||
          !hasLiveSyncRow('triage_watermark', wmItemId)
        ) {
          recordSyncState({
            kind: 'triage_watermark',
            itemId: wmItemId,
            payload: {
              threadId,
              ignored: next.ignored,
              triageStatus: wmStatus,
              lastTriagedDate: next.lastTriagedDate,
            },
            deleted: false,
            updatedAt: now,
          });
        }
      }

      return next;
    },

    linkThreadRecord(
      threadId: string,
      collection: MailLinkCollection,
      recordId: string,
    ): LocalThreadLink {
      const existing = stmts.getThread.get(threadId) as SqlRow | undefined;
      if (!existing) {
        throw new LocalDbError('NOT_FOUND', `Mail thread "${threadId}" does not exist`);
      }
      const prev = parseThreadRow(existing);
      const now = new Date().toISOString();
      stmts.insertThreadLink.run(threadId, collection, recordId, now);
      if (collection === 'projects' && prev.linkedProjectId === null) {
        stmts.setThreadLinkedProject.run(recordId, threadId);
      } else if (collection === 'jobs' && prev.linkedJobId === null) {
        stmts.setThreadLinkedJob.run(recordId, threadId);
      }
      const row = stmts.getThreadLink.get(threadId, collection, recordId) as SqlRow | undefined;
      if (!row) {
        throw new LocalDbError('CORRUPT_ROW', `Failed to read inserted thread link for "${threadId}"`);
      }
      const link = parseThreadLinkRow(row);
      const itemId = canonicalLinkItemId(threadId, collection, recordId);
      if (!hasLiveSyncRow('thread_link', itemId)) {
        recordSyncState({
          kind: 'thread_link',
          itemId,
          payload: {
            threadId,
            collection,
            recordId,
            createdAt: safeIsoFallback(link.linkedAt),
          },
          deleted: false,
          updatedAt: now,
        });
      }
      return link;
    },

    unlinkThreadRecord(
      threadId: string,
      collection: MailLinkCollection,
      recordId: string,
    ): void {
      const existing = stmts.getThreadLink.get(threadId, collection, recordId) as SqlRow | undefined;
      const prevLink = existing ? parseThreadLinkRow(existing) : null;
      stmts.deleteThreadLink.run(threadId, collection, recordId);
      syncLegacyThreadLinkMirror(threadId, collection);
      recordSyncState({
        kind: 'thread_link',
        itemId: canonicalLinkItemId(threadId, collection, recordId),
        payload: prevLink
          ? {
              threadId,
              collection,
              recordId,
              createdAt: safeIsoFallback(prevLink.linkedAt),
            }
          : { threadId, collection, recordId },
        deleted: true,
        updatedAt: new Date().toISOString(),
      });
    },

    isLinkTombstoned(
      threadId: string,
      collection: MailLinkCollection,
      recordId: string,
    ): boolean {
      const itemId = canonicalLinkItemId(threadId, collection, recordId);
      const row = stmts.getMailStateSync.get('thread_link', itemId) as SqlRow | undefined;
      return row !== undefined && Number(row.deleted) !== 0;
    },

    listThreadLinks(threadId: string): LocalThreadLink[] {
      return (stmts.listThreadLinks.all(threadId) as SqlRow[]).map(parseThreadLinkRow);
    },

    listLinkedThreadsForRecord(
      collection: MailLinkCollection,
      recordId: string,
      limit = 100,
    ): LocalMailThread[] {
      return (stmts.listLinkedThreadsForRecord.all(collection, recordId, limit) as SqlRow[]).map(
        parseThreadRow,
      );
    },

    markThreadTriaged(threadId: string, lastTriagedDate?: string): LocalMailThread {
      const existing = stmts.getThread.get(threadId) as SqlRow | undefined;
      if (!existing) {
        throw new LocalDbError('NOT_FOUND', `Mail thread "${threadId}" does not exist`);
      }
      const prev = parseThreadRow(existing);
      const effectiveTriagedDate = lastTriagedDate ?? prev.lastDate;
      stmts.markThreadTriaged.run(effectiveTriagedDate, threadId);
      recordSyncState({
        kind: 'triage_watermark',
        itemId: canonicalWatermarkItemId(threadId),
        payload: {
          threadId,
          ignored: false,
          triageStatus: 'triaged',
          lastTriagedDate: effectiveTriagedDate,
        },
        deleted: false,
        updatedAt: new Date().toISOString(),
      });
      return {
        ...prev,
        ignored: false,
        triageStatus: 'triaged',
        lastTriagedDate: effectiveTriagedDate,
      };
    },

    listThreads(options: ListThreadsOptions = {}): LocalMailThread[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (!options.includeIgnored && options.triageStatus !== 'ignored') {
        clauses.push('ignored = 0');
      }
      if (options.accountId !== undefined) {
        clauses.push('account_id = ?');
        params.push(options.accountId);
      }
      if (options.triageStatus !== undefined) {
        clauses.push('triage_status = ?');
        params.push(options.triageStatus);
      }
      if (options.linkedJobId !== undefined) {
        clauses.push(
          "(linked_job_id = ? OR EXISTS (SELECT 1 FROM mail_thread_links l WHERE l.thread_id = mail_threads.thread_id AND l.collection = 'jobs' AND l.record_id = ?))",
        );
        params.push(options.linkedJobId, options.linkedJobId);
      }
      if (options.linkedProjectId !== undefined) {
        clauses.push(
          "(linked_project_id = ? OR EXISTS (SELECT 1 FROM mail_thread_links l WHERE l.thread_id = mail_threads.thread_id AND l.collection = 'projects' AND l.record_id = ?))",
        );
        params.push(options.linkedProjectId, options.linkedProjectId);
      }
      if (options.linkedCollection !== undefined && options.linkedRecordId !== undefined) {
        clauses.push(
          'EXISTS (SELECT 1 FROM mail_thread_links l WHERE l.thread_id = mail_threads.thread_id AND l.collection = ? AND l.record_id = ?)',
        );
        params.push(options.linkedCollection, options.linkedRecordId);
      } else if (options.linkedCollection !== undefined) {
        clauses.push(
          'EXISTS (SELECT 1 FROM mail_thread_links l WHERE l.thread_id = mail_threads.thread_id AND l.collection = ?)',
        );
        params.push(options.linkedCollection);
      } else if (options.linkedRecordId !== undefined) {
        clauses.push(
          'EXISTS (SELECT 1 FROM mail_thread_links l WHERE l.thread_id = mail_threads.thread_id AND l.record_id = ?)',
        );
        params.push(options.linkedRecordId);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = options.limit ?? 100;
      const sql = `
        SELECT ${THREAD_COLS}
        FROM mail_threads
        ${where}
        ORDER BY last_date DESC, thread_id ASC
        LIMIT ?
      `;
      params.push(limit);
      return (sqlite.prepare(sql).all(...params) as SqlRow[]).map(parseThreadRow);
    },

    listMailRules(): LocalMailRule[] {
      return (stmts.listMailRules.all() as SqlRow[]).map(parseMailRuleRow);
    },

    addMailRule(rule: NewMailRule): LocalMailRule {
      const now = new Date().toISOString();
      const full: LocalMailRule = {
        id: rule.id ?? `rule_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        matchType: rule.matchType,
        matchValue: rule.matchValue,
        action: rule.action,
        target: rule.target ?? {},
        createdAt: rule.createdAt ?? now,
      };
      stmts.insertMailRule.run(
        full.id,
        full.matchType,
        full.matchValue,
        full.action,
        JSON.stringify(full.target),
        full.createdAt,
      );
      recordSyncState({
        kind: 'rule',
        itemId: canonicalRuleItemId(full),
        payload: {
          id: full.id,
          matchType: full.matchType,
          matchValue: full.matchValue,
          action: full.action,
          target: full.target,
          createdAt: full.createdAt,
        },
        deleted: false,
        updatedAt: now,
      });
      return full;
    },

    deleteMailRule(id: string): void {
      const existingRow = stmts.getMailRule.get(id) as SqlRow | undefined;
      if (existingRow) {
        const existing = parseMailRuleRow(existingRow);
        recordSyncState({
          kind: 'rule',
          itemId: canonicalRuleItemId(existing),
          payload: {
            id: existing.id,
            matchType: existing.matchType,
            matchValue: existing.matchValue,
            action: existing.action,
            target: existing.target,
            createdAt: existing.createdAt,
          },
          deleted: true,
          updatedAt: new Date().toISOString(),
        });
      }
      stmts.deleteMailRule.run(id);
    },

    exportMailSyncState(): UserMailStateItem[] {
      const byKey = new Map<string, UserMailStateItem>();

      for (const row of stmts.listMailStateSync.all() as SqlRow[]) {
        const parsed = parseMailStateSyncRow(row);
        if (!parsed) continue;
        byKey.set(syncKey(parsed.kind, parsed.itemId), parsed);
      }

      // Backfill pre-upgrade live rules that existed before Migration 4
      for (const row of stmts.listMailRules.all() as SqlRow[]) {
        const rule = parseMailRuleRow(row);
        const itemId = canonicalRuleItemId(rule);
        const key = syncKey('rule', itemId);
        if (byKey.has(key)) continue;
        const createdAt = safeIsoFallback(rule.createdAt);
        const clean = sanitizeMailStateItem({
          kind: 'rule',
          itemId,
          payload: {
            id: rule.id,
            matchType: rule.matchType,
            matchValue: rule.matchValue,
            action: rule.action,
            target: rule.target,
            createdAt,
          },
          deleted: false,
          updatedAt: createdAt,
        });
        if (clean) byKey.set(key, clean);
      }

      // Backfill pre-upgrade live thread links
      for (const row of stmts.listAllThreadLinks.all() as SqlRow[]) {
        const link = parseThreadLinkRow(row);
        const itemId = canonicalLinkItemId(link.threadId, link.collection, link.recordId);
        const key = syncKey('thread_link', itemId);
        if (byKey.has(key)) continue;
        const createdAt = safeIsoFallback(link.linkedAt);
        const clean = sanitizeMailStateItem({
          kind: 'thread_link',
          itemId,
          payload: {
            threadId: link.threadId,
            collection: link.collection,
            recordId: link.recordId,
            createdAt,
          },
          deleted: false,
          updatedAt: createdAt,
        });
        if (clean) byKey.set(key, clean);
      }

      // Backfill pre-upgrade ignored / triaged thread watermarks
      for (const row of stmts.listAllThreadWatermarks.all() as SqlRow[]) {
        const threadId = asString(row.thread_id, 'mail_threads.thread_id');
        const itemId = canonicalWatermarkItemId(threadId);
        const key = syncKey('triage_watermark', itemId);
        if (byKey.has(key)) continue;
        const ignored = Number(row.ignored) !== 0;
        const lastTriagedDate = asNullableString(row.last_triaged_date, 'mail_threads.last_triaged_date');
        const lastDate = asString(row.last_date, 'mail_threads.last_date');
        const triageStatus = ignored ? 'ignored' : 'triaged';
        const clean = sanitizeMailStateItem({
          kind: 'triage_watermark',
          itemId,
          payload: {
            threadId,
            ignored,
            triageStatus,
            lastTriagedDate: lastTriagedDate ? safeIsoFallback(lastTriagedDate) : null,
          },
          deleted: false,
          updatedAt: safeIsoFallback(lastTriagedDate ?? lastDate),
        });
        if (clean) byKey.set(key, clean);
      }

      return [...byKey.values()].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
        if (a.itemId !== b.itemId) return a.itemId < b.itemId ? -1 : 1;
        return 0;
      });
    },

    importMailSyncState(items: readonly UserMailStateItem[]): ImportMailStateResult {
      const sanitized: UserMailStateItem[] = [];
      for (const raw of items) {
        const clean = sanitizeMailStateItem(raw);
        if (clean) sanitized.push(clean);
      }

      const result: ImportMailStateResult = {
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
      if (sanitized.length === 0) return result;

      const incomingKeys = new Set(sanitized.map((item) => syncKey(item.kind, item.itemId)));
      const ruleItems = sanitized.filter((i) => i.kind === 'rule');
      const linkItems = sanitized.filter((i) => i.kind === 'thread_link');
      const watermarkItems = sanitized.filter((i) => i.kind === 'triage_watermark');

      sqlite.exec('BEGIN IMMEDIATE');
      try {
        // Phase 1: Apply rule additions & tombstones
        let existingRules = (stmts.listMailRules.all() as SqlRow[]).map(parseMailRuleRow);
        const newlyInsertedRules: LocalMailRule[] = [];

        for (const item of ruleItems) {
          recordSyncState(item, true);
          if (item.deleted) {
            const payloadId = typeof item.payload.id === 'string' ? item.payload.id : null;
            const matches = existingRules.filter(
              (r) => canonicalRuleItemId(r) === item.itemId || (payloadId !== null && r.id === payloadId),
            );
            for (const match of matches) {
              const delRes = stmts.deleteMailRule.run(match.id);
              if (Number(delRes.changes) > 0) result.rulesDeleted++;
            }
            if (matches.length > 0) {
              const deletedIds = new Set(matches.map((m) => m.id));
              existingRules = existingRules.filter((r) => !deletedIds.has(r.id));
            }
          } else {
            const payload = item.payload as RuleSyncPayload;
            const alreadyExists = existingRules.some((r) => canonicalRuleItemId(r) === item.itemId);
            if (!alreadyExists) {
              const idTaken = existingRules.some((r) => r.id === payload.id);
              const inserted: LocalMailRule = {
                id: idTaken ? `rule_${randomUUID().replace(/-/g, '').slice(0, 12)}` : payload.id,
                matchType: payload.matchType,
                matchValue: payload.matchValue,
                action: payload.action,
                target: payload.target,
                createdAt: payload.createdAt,
              };
              stmts.insertMailRule.run(
                inserted.id,
                inserted.matchType,
                inserted.matchValue,
                inserted.action,
                JSON.stringify(inserted.target),
                inserted.createdAt,
              );
              existingRules.push(inserted);
              newlyInsertedRules.push(inserted);
              result.rulesAdded++;
            }
          }
        }

        // Phase 2: Apply thread link additions & tombstones
        for (const item of linkItems) {
          recordSyncState(item, true);
          const coords = parseLinkCoords(item);
          if (!coords) continue;
          const threadRow = stmts.getThread.get(coords.threadId) as SqlRow | undefined;
          if (!threadRow) continue;
          const thread = parseThreadRow(threadRow);

          if (item.deleted) {
            const delRes = stmts.deleteThreadLink.run(coords.threadId, coords.collection, coords.recordId);
            if (Number(delRes.changes) > 0) {
              result.linksRemoved++;
              syncLegacyThreadLinkMirror(coords.threadId, coords.collection);
            }
          } else {
            const payload = item.payload as ThreadLinkSyncPayload;
            const insRes = stmts.insertThreadLink.run(
              payload.threadId,
              payload.collection,
              payload.recordId,
              payload.createdAt,
            );
            if (Number(insRes.changes) > 0) {
              result.linksAdded++;
              if (payload.collection === 'projects' && thread.linkedProjectId === null) {
                stmts.setThreadLinkedProject.run(payload.recordId, payload.threadId);
              } else if (payload.collection === 'jobs' && thread.linkedJobId === null) {
                stmts.setThreadLinkedJob.run(payload.recordId, payload.threadId);
              }
            }
          }
        }

        // Phase 3: Apply triage watermarks
        for (const item of watermarkItems) {
          recordSyncState(item, true);
          if (item.deleted) continue;
          const payload = item.payload as TriageWatermarkSyncPayload;
          const threadRow = stmts.getThread.get(payload.threadId) as SqlRow | undefined;
          if (!threadRow) continue;
          const thread = parseThreadRow(threadRow);

          let nextIgnored: boolean;
          let nextTriageStatus: ThreadTriageStatus;
          let nextLastTriagedDate: string | null;

          if (payload.ignored || payload.triageStatus === 'ignored') {
            nextIgnored = true;
            nextTriageStatus = 'ignored';
            nextLastTriagedDate = maxIso(thread.lastTriagedDate, payload.lastTriagedDate);
          } else if (payload.triageStatus === 'triaged') {
            nextIgnored = false;
            nextLastTriagedDate = maxIso(thread.lastTriagedDate, payload.lastTriagedDate);
            const hasNewerLocal = nextLastTriagedDate !== null && thread.lastDate > nextLastTriagedDate;
            if (hasNewerLocal) {
              nextTriageStatus = thread.triageStatus === 'queued' ? 'queued' : 'new';
            } else {
              nextTriageStatus = 'triaged';
            }
          } else {
            nextIgnored = false;
            nextTriageStatus = thread.triageStatus === 'queued' ? 'queued' : 'new';
            nextLastTriagedDate = maxIso(thread.lastTriagedDate, payload.lastTriagedDate);
          }

          if (
            nextIgnored !== thread.ignored ||
            nextTriageStatus !== thread.triageStatus ||
            nextLastTriagedDate !== thread.lastTriagedDate
          ) {
            stmts.updateThreadWatermark.run(
              nextIgnored ? 1 : 0,
              nextTriageStatus,
              nextLastTriagedDate,
              thread.threadId,
            );
            result.watermarksApplied++;
          }
        }

        // Phase 4: Apply newly inserted remote rules retroactively (keep -> ignore -> auto_link)
        if (newlyInsertedRules.length > 0) {
          const actionRank: Record<MailRuleAction, number> = { keep: 0, ignore: 1, auto_link: 2 };
          newlyInsertedRules.sort((a, b) => actionRank[a.action] - actionRank[b.action]);
          activeImportIncomingKeys = incomingKeys;
          try {
            for (const rule of newlyInsertedRules) {
              const retro = applyRuleRetroactively(api, rule);
              result.threadsIgnored += retro.threadsIgnored;
              result.threadsUnignored += retro.threadsUnignored;
              result.threadsLinked += retro.threadsLinked;
              result.proposalsDismissed += retro.proposalsDismissed;
            }
          } finally {
            activeImportIncomingKeys = null;
          }
        }

        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    getPendingSyncedThreadState(threadId: string): PendingSyncedThreadState {
      const trimmed = threadId.trim();
      if (!trimmed) return { links: [], watermark: null };

      let watermark: TriageWatermarkSyncPayload | null = null;
      const wmRow = stmts.getMailStateSync.get('triage_watermark', canonicalWatermarkItemId(trimmed)) as
        | SqlRow
        | undefined;
      if (wmRow && Number(wmRow.deleted) === 0) {
        const parsed = parseMailStateSyncRow(wmRow);
        if (parsed && !parsed.deleted && parsed.kind === 'triage_watermark') {
          watermark = parsed.payload as TriageWatermarkSyncPayload;
        }
      }

      const links: ThreadLinkSyncPayload[] = [];
      for (const row of stmts.listLiveSyncedThreadLinks.all(trimmed) as SqlRow[]) {
        const parsed = parseMailStateSyncRow(row);
        if (!parsed || parsed.deleted || parsed.kind !== 'thread_link') continue;
        const payload = parsed.payload as ThreadLinkSyncPayload;
        if (payload.threadId === trimmed) {
          links.push(payload);
        }
      }

      return { links, watermark };
    },

    upsertMessage(message: LocalMailMessage): void {
      stmts.upsertMessage.run(
        message.messageId,
        message.sourceRef,
        message.threadId,
        message.accountId,
        message.fromAddr,
        JSON.stringify(message.toAddrs),
        JSON.stringify(message.ccAddrs),
        message.date,
        message.direction,
        message.snippet,
        message.bodyText,
        capStoredBodyHtml(message.bodyHtml),
        JSON.stringify(message.attachments),
        message.rfcMessageId ?? null,
        message.listUnsubscribe ?? null,
      );
    },

    getMessage(messageId: string): LocalMailMessage | null {
      const row = stmts.getMessage.get(messageId) as SqlRow | undefined;
      return row ? parseMessageRow(row) : null;
    },

    listThreadMessages(threadId: string): LocalMailMessage[] {
      return (stmts.listThreadMessages.all(threadId) as SqlRow[]).map(parseMessageRow);
    },

    insertTriageItem(item: NewTriageItem): LocalTriageItem {
      const full: LocalTriageItem = {
        id: item.id,
        status: item.status ?? 'pending',
        proposedBy: item.proposedBy,
        messageId: item.messageId,
        sourceRef: item.sourceRef,
        kind: item.kind,
        target: item.target,
        payload: item.payload,
        rationale: item.rationale,
        bucket: item.bucket ?? 'action',
        summary: item.summary ?? '',
        createdAt: item.createdAt ?? new Date().toISOString(),
        resolvedAt: item.resolvedAt ?? null,
      };
      try {
        stmts.insertTriageItem.run(
          full.id,
          full.status,
          full.proposedBy,
          full.messageId,
          full.sourceRef,
          full.kind,
          JSON.stringify(full.target),
          JSON.stringify(full.payload),
          full.rationale,
          full.bucket,
          full.summary,
          full.createdAt,
          full.resolvedAt,
        );
      } catch (err) {
        if (isForeignKeyError(err)) {
          throw new LocalDbError(
            'FOREIGN_KEY_VIOLATION',
            `Cannot insert triage item "${full.id}": message "${full.messageId}" does not exist in mail_messages`,
            err,
          );
        }
        throw err;
      }

      if (full.status === 'pending') {
        const msgRow = stmts.getMessageThreadId.get(full.messageId) as SqlRow | undefined;
        if (msgRow) {
          const threadId = asString(msgRow.thread_id, 'mail_messages.thread_id');
          stmts.markThreadQueued.run(threadId);
        }
      }

      return full;
    },

    listTriageItems(options: ListTriageOptions = {}): LocalTriageItem[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (options.status !== undefined) {
        clauses.push('status = ?');
        params.push(options.status);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = options.limit ?? 100;
      const sql = `
        SELECT ${TRIAGE_COLS}
        FROM triage_items
        ${where}
        ORDER BY created_at DESC, id ASC
        LIMIT ?
      `;
      params.push(limit);
      return (sqlite.prepare(sql).all(...params) as SqlRow[]).map(parseTriageRow);
    },

    resolveTriageItem(
      id: string,
      resolution: TriageResolution,
      resolvedAt: string = new Date().toISOString(),
    ): LocalTriageItem {
      const result = stmts.resolveTriageItem.run(resolution, resolvedAt, id);
      if (Number(result.changes) === 0) {
        throw new LocalDbError('NOT_FOUND', `Triage item "${id}" does not exist`);
      }
      const row = stmts.getTriageItem.get(id) as SqlRow | undefined;
      if (!row) {
        throw new LocalDbError('NOT_FOUND', `Triage item "${id}" disappeared after update`);
      }
      const resolved = parseTriageRow(row);

      const msgRow = stmts.getMessageThreadId.get(resolved.messageId) as SqlRow | undefined;
      if (msgRow) {
        const threadId = asString(msgRow.thread_id, 'mail_messages.thread_id');
        const countRow = stmts.pendingThreadTriageCount.get(threadId) as SqlRow | undefined;
        const remaining = countRow ? Number(countRow.count) : 0;
        if (remaining === 0) {
          const updated = stmts.markQueuedThreadTriaged.run(threadId);
          if (Number(updated.changes) > 0) {
            const thrRow = stmts.getThread.get(threadId) as SqlRow | undefined;
            if (thrRow) {
              const thr = parseThreadRow(thrRow);
              recordSyncState({
                kind: 'triage_watermark',
                itemId: canonicalWatermarkItemId(threadId),
                payload: {
                  threadId,
                  ignored: false,
                  triageStatus: 'triaged',
                  lastTriagedDate: thr.lastTriagedDate,
                },
                deleted: false,
                updatedAt: new Date().toISOString(),
              });
            }
          }
        }
      }

      return resolved;
    },

    pendingTriageCount(): number {
      const row = stmts.pendingTriageCount.get() as SqlRow | undefined;
      return row ? Number(row.count) : 0;
    },

    close(): void {
      if (closed) return;
      closed = true;
      sqlite.close();
    },
  };

  return api;
}
