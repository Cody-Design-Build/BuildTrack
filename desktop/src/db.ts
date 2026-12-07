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
  listThreadLinks(threadId: string): LocalThreadLink[];
  listLinkedThreadsForRecord(
    collection: MailLinkCollection,
    recordId: string,
    limit?: number,
  ): LocalMailThread[];
  markThreadTriaged(threadId: string): LocalMailThread;
  listThreads(options?: ListThreadsOptions): LocalMailThread[];
  listMailRules(): LocalMailRule[];
  addMailRule(rule: NewMailRule): LocalMailRule;
  deleteMailRule(id: string): void;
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
  sql: string;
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
      sqlite.exec(migration.sql);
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
  const MESSAGE_COLS = `message_id, source_ref, thread_id, account_id, from_addr, to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, attachments_json, rfc_message_id, list_unsubscribe`;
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
    insertMailRule: sqlite.prepare(`
      INSERT INTO mail_rules (id, match_type, match_value, action, target_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    deleteMailRule: sqlite.prepare('DELETE FROM mail_rules WHERE id = ?'),

    upsertMessage: sqlite.prepare(`
      INSERT INTO mail_messages (
        message_id, source_ref, thread_id, account_id, from_addr,
        to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, attachments_json,
        rfc_message_id, list_unsubscribe
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

  return {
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
          stmts.deleteThreadLinksByCollection.run(threadId, 'projects');
        } else {
          if (prev.linkedProjectId && prev.linkedProjectId !== link.projectId) {
            stmts.deleteThreadLink.run(threadId, 'projects', prev.linkedProjectId);
          }
          stmts.insertThreadLink.run(threadId, 'projects', link.projectId, now);
        }
      }
      if (link.jobId !== undefined) {
        if (link.jobId === null) {
          stmts.deleteThreadLinksByCollection.run(threadId, 'jobs');
        } else {
          if (prev.linkedJobId && prev.linkedJobId !== link.jobId) {
            stmts.deleteThreadLink.run(threadId, 'jobs', prev.linkedJobId);
          }
          stmts.insertThreadLink.run(threadId, 'jobs', link.jobId, now);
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
      return parseThreadLinkRow(row);
    },

    unlinkThreadRecord(
      threadId: string,
      collection: MailLinkCollection,
      recordId: string,
    ): void {
      stmts.deleteThreadLink.run(threadId, collection, recordId);
      if (collection === 'projects') {
        const remaining = stmts.firstThreadLinkByCollection.get(threadId, 'projects') as SqlRow | undefined;
        const nextProjectId = remaining ? asString(remaining.record_id, 'mail_thread_links.record_id') : null;
        stmts.setThreadLinkedProject.run(nextProjectId, threadId);
      } else if (collection === 'jobs') {
        const remaining = stmts.firstThreadLinkByCollection.get(threadId, 'jobs') as SqlRow | undefined;
        const nextJobId = remaining ? asString(remaining.record_id, 'mail_thread_links.record_id') : null;
        stmts.setThreadLinkedJob.run(nextJobId, threadId);
      }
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

    markThreadTriaged(threadId: string): LocalMailThread {
      const existing = stmts.getThread.get(threadId) as SqlRow | undefined;
      if (!existing) {
        throw new LocalDbError('NOT_FOUND', `Mail thread "${threadId}" does not exist`);
      }
      const prev = parseThreadRow(existing);
      stmts.markThreadTriaged.run(prev.lastDate, threadId);
      return {
        ...prev,
        ignored: false,
        triageStatus: 'triaged',
        lastTriagedDate: prev.lastDate,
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
      const full: LocalMailRule = {
        id: rule.id ?? `rule_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        matchType: rule.matchType,
        matchValue: rule.matchValue,
        action: rule.action,
        target: rule.target ?? {},
        createdAt: rule.createdAt ?? new Date().toISOString(),
      };
      stmts.insertMailRule.run(
        full.id,
        full.matchType,
        full.matchValue,
        full.action,
        JSON.stringify(full.target),
        full.createdAt,
      );
      return full;
    },

    deleteMailRule(id: string): void {
      stmts.deleteMailRule.run(id);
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
          stmts.markQueuedThreadTriaged.run(threadId);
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
}
