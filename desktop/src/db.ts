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
  LocalMailThread,
  LocalTriageItem,
  MailDirection,
  TriageActionKind,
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
  upsertThread(thread: LocalMailThread): void;
  getThread(threadId: string): LocalMailThread | null;
  linkThread(threadId: string, link: LinkThreadInput): LocalMailThread;
  listThreads(options?: ListThreadsOptions): LocalMailThread[];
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
];

type SqlRow = Record<string, SQLOutputValue>;

function asString(value: SQLOutputValue, field: string): string {
  if (typeof value !== 'string') {
    throw new LocalDbError('CORRUPT_ROW', `Expected string for ${field}`);
  }
  return value;
}

function asNullableString(value: SQLOutputValue, field: string): string | null {
  if (value === null) return null;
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
  return {
    threadId: asString(row.thread_id, 'mail_threads.thread_id'),
    accountId: asString(row.account_id, 'mail_threads.account_id'),
    subject: asString(row.subject, 'mail_threads.subject'),
    lastDate: asString(row.last_date, 'mail_threads.last_date'),
    linkedProjectId: asNullableString(row.linked_project_id, 'mail_threads.linked_project_id'),
    linkedJobId: asNullableString(row.linked_job_id, 'mail_threads.linked_job_id'),
    ignored: Number(row.ignored) !== 0,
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
  };
}

function parseTriageRow(row: SqlRow): LocalTriageItem {
  const status = asString(row.status, 'triage_items.status');
  if (status !== 'pending' && status !== 'approved' && status !== 'dismissed') {
    throw new LocalDbError('CORRUPT_ROW', `Invalid triage status: ${status}`);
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
    createdAt: asString(row.created_at, 'triage_items.created_at'),
    resolvedAt: asNullableString(row.resolved_at, 'triage_items.resolved_at'),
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
        thread_id, account_id, subject, last_date, linked_project_id, linked_job_id, ignored
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        account_id = excluded.account_id,
        subject = excluded.subject,
        last_date = excluded.last_date,
        linked_project_id = excluded.linked_project_id,
        linked_job_id = excluded.linked_job_id,
        ignored = excluded.ignored
    `),
    getThread: sqlite.prepare(`
      SELECT thread_id, account_id, subject, last_date, linked_project_id, linked_job_id, ignored
      FROM mail_threads
      WHERE thread_id = ?
    `),

    upsertMessage: sqlite.prepare(`
      INSERT INTO mail_messages (
        message_id, source_ref, thread_id, account_id, from_addr,
        to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, attachments_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        attachments_json = excluded.attachments_json
    `),
    getMessage: sqlite.prepare(`
      SELECT message_id, source_ref, thread_id, account_id, from_addr,
             to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, attachments_json
      FROM mail_messages
      WHERE message_id = ?
    `),
    listThreadMessages: sqlite.prepare(`
      SELECT message_id, source_ref, thread_id, account_id, from_addr,
             to_addrs_json, cc_addrs_json, date, direction, snippet, body_text, attachments_json
      FROM mail_messages
      WHERE thread_id = ?
      ORDER BY date ASC, message_id ASC
    `),

    insertTriageItem: sqlite.prepare(`
      INSERT INTO triage_items (
        id, status, proposed_by, message_id, source_ref, kind,
        target_json, payload_json, rationale, created_at, resolved_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getTriageItem: sqlite.prepare(`
      SELECT id, status, proposed_by, message_id, source_ref, kind,
             target_json, payload_json, rationale, created_at, resolved_at
      FROM triage_items
      WHERE id = ?
    `),
    resolveTriageItem: sqlite.prepare(
      'UPDATE triage_items SET status = ?, resolved_at = ? WHERE id = ?',
    ),
    pendingTriageCount: sqlite.prepare(
      "SELECT COUNT(*) AS count FROM triage_items WHERE status = 'pending'",
    ),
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

    upsertThread(thread: LocalMailThread): void {
      stmts.upsertThread.run(
        thread.threadId,
        thread.accountId,
        thread.subject,
        thread.lastDate,
        thread.linkedProjectId,
        thread.linkedJobId,
        thread.ignored ? 1 : 0,
      );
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
      const next: LocalMailThread = {
        ...prev,
        linkedProjectId: link.projectId !== undefined ? link.projectId : prev.linkedProjectId,
        linkedJobId: link.jobId !== undefined ? link.jobId : prev.linkedJobId,
        ignored: link.ignored !== undefined ? link.ignored : prev.ignored,
      };
      stmts.upsertThread.run(
        next.threadId,
        next.accountId,
        next.subject,
        next.lastDate,
        next.linkedProjectId,
        next.linkedJobId,
        next.ignored ? 1 : 0,
      );
      return next;
    },

    listThreads(options: ListThreadsOptions = {}): LocalMailThread[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (!options.includeIgnored) {
        clauses.push('ignored = 0');
      }
      if (options.accountId !== undefined) {
        clauses.push('account_id = ?');
        params.push(options.accountId);
      }
      if (options.linkedJobId !== undefined) {
        clauses.push('linked_job_id = ?');
        params.push(options.linkedJobId);
      }
      if (options.linkedProjectId !== undefined) {
        clauses.push('linked_project_id = ?');
        params.push(options.linkedProjectId);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = options.limit ?? 100;
      const sql = `
        SELECT thread_id, account_id, subject, last_date, linked_project_id, linked_job_id, ignored
        FROM mail_threads
        ${where}
        ORDER BY last_date DESC, thread_id ASC
        LIMIT ?
      `;
      params.push(limit);
      return (sqlite.prepare(sql).all(...params) as SqlRow[]).map(parseThreadRow);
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
        SELECT id, status, proposed_by, message_id, source_ref, kind,
               target_json, payload_json, rationale, created_at, resolved_at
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
      return parseTriageRow(row);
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
