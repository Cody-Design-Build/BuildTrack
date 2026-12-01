import type { LocalMailThread } from '../../../src/desktop';
import type { LocalDb } from '../db';
import type { MailProvider, SyncedMailThread } from './provider';

export interface MailAccountRef {
  id: string;
  email: string;
}

export interface SyncMailAccountResult {
  messagesSynced: number;
  threadsSynced: number;
  cursor: string;
}

/**
 * Runs an incremental (or initial) mail sync for one account into private `local.db`.
 * Preserves existing thread links (`linkedProjectId`, `linkedJobId`, `ignored`), upserts
 * messages idempotently via ON CONFLICT DO UPDATE, and advances `syncCursor` only after
 * all thread and message rows succeed.
 */
export async function syncMailAccount(
  localDb: LocalDb,
  provider: MailProvider,
  account: MailAccountRef,
): Promise<SyncMailAccountResult> {
  const existingAccount = localDb.listAccounts().find((a) => a.id === account.id);
  const previousCursor = existingAccount?.syncCursor ?? null;

  const synced = await provider.syncChanges(previousCursor);

  const existingThreads = new Map<string, LocalMailThread>(
    localDb
      .listThreads({ accountId: account.id, includeIgnored: true, limit: 1_000_000 })
      .map((t) => [t.threadId, t] as const),
  );

  // Merge provider threads and synthesize any thread referenced by messages but omitted from threads.
  const incomingThreads = new Map<string, SyncedMailThread>();
  for (const thread of synced.threads) {
    const current = incomingThreads.get(thread.threadId);
    if (!current) {
      incomingThreads.set(thread.threadId, { ...thread });
    } else {
      if (!current.subject && thread.subject) current.subject = thread.subject;
      if (thread.lastDate > current.lastDate) current.lastDate = thread.lastDate;
    }
  }
  for (const msg of synced.messages) {
    const current = incomingThreads.get(msg.threadId);
    if (!current) {
      incomingThreads.set(msg.threadId, {
        threadId: msg.threadId,
        subject: '',
        lastDate: msg.date,
      });
    } else if (msg.date > current.lastDate) {
      current.lastDate = msg.date;
    }
  }

  for (const thread of incomingThreads.values()) {
    const prev = existingThreads.get(thread.threadId);
    const merged: LocalMailThread = {
      threadId: thread.threadId,
      accountId: account.id,
      subject: prev?.subject || thread.subject || '',
      lastDate: prev && prev.lastDate > thread.lastDate ? prev.lastDate : thread.lastDate,
      linkedProjectId: prev?.linkedProjectId ?? null,
      linkedJobId: prev?.linkedJobId ?? null,
      ignored: prev?.ignored ?? false,
    };
    if (
      prev &&
      prev.accountId === merged.accountId &&
      prev.subject === merged.subject &&
      prev.lastDate === merged.lastDate
    ) {
      continue;
    }
    localDb.upsertThread(merged);
  }

  for (const msg of synced.messages) {
    localDb.upsertMessage({
      ...msg,
      accountId: account.id,
    });
  }

  // Advance syncCursor only after every thread and message upsert succeeded.
  localDb.upsertAccount({
    id: account.id,
    provider: provider.kind,
    email: account.email,
    syncCursor: synced.nextCursor,
    updatedAt: new Date().toISOString(),
  });

  return {
    messagesSynced: synced.messages.length,
    threadsSynced: incomingThreads.size,
    cursor: synced.nextCursor,
  };
}
