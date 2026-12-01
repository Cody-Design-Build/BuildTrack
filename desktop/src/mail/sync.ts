import type { LocalMailThread, MailLinkCollection, ThreadTriageStatus } from '../../../src/desktop';
import type { LocalDb } from '../db';
import type {
  MailProvider,
  MailSyncProgressEvent,
  SyncedMailMessage,
  SyncedMailThread,
} from './provider';
import { evaluateMailRules, extractAutoLinkTarget } from './rules';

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
 * Evaluates deterministic `mail_rules` (ignore / auto_link) on ingest, preserves existing
 * thread links and ignored flags, wakes up `'triaged'` threads back to `'new'` when a newer
 * message arrives (`date > lastTriagedDate`), upserts messages idempotently via
 * ON CONFLICT DO UPDATE, and advances `syncCursor` only after all thread and message rows succeed.
 */
export async function syncMailAccount(
  localDb: LocalDb,
  provider: MailProvider,
  account: MailAccountRef,
  onProgress?: (event: MailSyncProgressEvent) => void,
): Promise<SyncMailAccountResult> {
  const existingAccount = localDb.listAccounts().find((a) => a.id === account.id);
  const previousCursor = existingAccount?.syncCursor ?? null;

  const synced = await provider.syncChanges(previousCursor, onProgress);
  onProgress?.({
    phase: 'saving',
    processed: synced.messages.length,
    total: synced.messages.length,
  });
  const rules = localDb.listMailRules();

  const existingThreads = new Map<string, LocalMailThread>(
    localDb
      .listThreads({ accountId: account.id, includeIgnored: true, limit: 1_000_000 })
      .map((t) => [t.threadId, t] as const),
  );

  // Merge provider threads and synthesize any thread referenced by messages but omitted from threads.
  const incomingThreads = new Map<string, SyncedMailThread>();
  const messagesByThread = new Map<string, SyncedMailMessage[]>();

  for (const thread of synced.threads) {
    const current = incomingThreads.get(thread.threadId);
    if (!current) {
      incomingThreads.set(thread.threadId, { ...thread });
    } else {
      if (!current.subject && thread.subject) current.subject = thread.subject;
      if (thread.lastDate > current.lastDate) current.lastDate = thread.lastDate;
      if (thread.ignored) current.ignored = true;
    }
  }
  for (const msg of synced.messages) {
    const list = messagesByThread.get(msg.threadId);
    if (list) list.push(msg);
    else messagesByThread.set(msg.threadId, [msg]);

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

  const pendingAutoLinks: Array<{
    threadId: string;
    collection: MailLinkCollection;
    recordId: string;
  }> = [];

  for (const thread of incomingThreads.values()) {
    const prev = existingThreads.get(thread.threadId);
    const subject = prev?.subject || thread.subject || '';
    const lastDate = prev && prev.lastDate > thread.lastDate ? prev.lastDate : thread.lastDate;
    const threadMessages = messagesByThread.get(thread.threadId) ?? [];

    let matchedIgnore = false;
    const threadAutoLinks: Array<{ collection: MailLinkCollection; recordId: string }> = [];

    if (rules.length > 0) {
      if (threadMessages.length > 0) {
        for (const msg of threadMessages) {
          const matched = evaluateMailRules(rules, {
            fromAddr: msg.fromAddr,
            subject,
            listUnsubscribe: msg.listUnsubscribe,
          });
          if (!matched) continue;
          if (matched.action === 'ignore') {
            matchedIgnore = true;
            break;
          }
          const target = extractAutoLinkTarget(matched);
          if (target) threadAutoLinks.push(target);
        }
      } else {
        const matched = evaluateMailRules(rules, {
          fromAddr: '',
          subject,
          listUnsubscribe: null,
        });
        if (matched?.action === 'ignore') {
          matchedIgnore = true;
        } else if (matched) {
          const target = extractAutoLinkTarget(matched);
          if (target) threadAutoLinks.push(target);
        }
      }
    }

    const ignored = Boolean(prev?.ignored || thread.ignored || matchedIgnore);
    let triageStatus: ThreadTriageStatus;
    const lastTriagedDate = prev?.lastTriagedDate ?? null;

    if (ignored) {
      triageStatus = 'ignored';
    } else if (!prev) {
      triageStatus = 'new';
    } else if (prev.triageStatus === 'queued') {
      triageStatus = 'queued';
    } else if (prev.triageStatus === 'triaged') {
      const hasNewerMessage =
        prev.lastTriagedDate === null
          ? threadMessages.length > 0
          : threadMessages.some((m) => m.date > prev.lastTriagedDate!) ||
            thread.lastDate > prev.lastTriagedDate;
      triageStatus = hasNewerMessage ? 'new' : 'triaged';
    } else {
      triageStatus = 'new';
    }

    const merged: LocalMailThread = {
      threadId: thread.threadId,
      accountId: account.id,
      subject,
      lastDate,
      linkedProjectId: prev?.linkedProjectId ?? null,
      linkedJobId: prev?.linkedJobId ?? null,
      ignored,
      triageStatus,
      lastTriagedDate,
    };

    const unchanged =
      prev !== undefined &&
      prev.accountId === merged.accountId &&
      prev.subject === merged.subject &&
      prev.lastDate === merged.lastDate &&
      prev.ignored === merged.ignored &&
      prev.triageStatus === merged.triageStatus &&
      prev.lastTriagedDate === merged.lastTriagedDate;

    if (!unchanged) {
      localDb.upsertThread(merged);
    }

    if (!ignored) {
      for (const link of threadAutoLinks) {
        pendingAutoLinks.push({
          threadId: thread.threadId,
          collection: link.collection,
          recordId: link.recordId,
        });
      }
    }
  }

  for (const link of pendingAutoLinks) {
    localDb.linkThreadRecord(link.threadId, link.collection, link.recordId);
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
