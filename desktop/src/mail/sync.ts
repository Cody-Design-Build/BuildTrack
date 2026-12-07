import type { Db } from '../../../src/data';
import type { LocalMailThread, MailLinkCollection, ThreadTriageStatus } from '../../../src/desktop';
import type { LocalDb } from '../db';
import { resolveCrmAutoLinks } from './crm-autolink';
import type {
  MailProvider,
  MailSyncProgressEvent,
  SyncedMailMessage,
  SyncedMailThread,
} from './provider';
import { classifyMailCandidates, type MailRuleCandidate } from './rules';

export interface MailAccountRef {
  id: string;
  email: string;
}

export interface SyncMailAccountOptions {
  crmDb?: Db;
  crmAutoLinkEnabled?: boolean;
}

export interface SyncMailAccountResult {
  messagesSynced: number;
  threadsSynced: number;
  cursor: string;
}

/**
 * Runs an incremental (or initial) mail sync for one account into private `local.db`.
 * Evaluates deterministic `mail_rules` (keep / ignore / auto_link) on ingest, preserves existing
 * thread links and ignored flags, wakes up `'triaged'` threads back to `'new'` when a newer
 * message arrives (`date > lastTriagedDate`), upserts messages idempotently via
 * ON CONFLICT DO UPDATE, and advances `syncCursor` only after all thread and message rows succeed.
 */
export async function syncMailAccount(
  localDb: LocalDb,
  provider: MailProvider,
  account: MailAccountRef,
  onProgress?: (event: MailSyncProgressEvent) => void,
  options?: SyncMailAccountOptions,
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
  const seenPendingLinks = new Set<string>();
  const queueAutoLink = (threadId: string, collection: MailLinkCollection, recordId: string): void => {
    const key = `${threadId}\0${collection}\0${recordId}`;
    if (seenPendingLinks.has(key)) return;
    seenPendingLinks.add(key);
    pendingAutoLinks.push({ threadId, collection, recordId });
  };

  for (const thread of incomingThreads.values()) {
    const prev = existingThreads.get(thread.threadId);
    const pendingSynced = !prev ? localDb.getPendingSyncedThreadState(thread.threadId) : null;
    const pendingWm = pendingSynced?.watermark ?? null;
    const subject = prev?.subject || thread.subject || '';
    const lastDate = prev && prev.lastDate > thread.lastDate ? prev.lastDate : thread.lastDate;
    const threadMessages = messagesByThread.get(thread.threadId) ?? [];

    const candidates: MailRuleCandidate[] =
      threadMessages.length > 0
        ? threadMessages.map((msg) => ({
            fromAddr: msg.fromAddr,
            toAddrs: msg.toAddrs,
            ccAddrs: msg.ccAddrs,
            subject,
            listUnsubscribe: msg.listUnsubscribe,
          }))
        : [{ fromAddr: '', toAddrs: [], ccAddrs: [], subject, listUnsubscribe: null }];

    const classification =
      rules.length > 0
        ? classifyMailCandidates(rules, candidates)
        : { ignored: false, autoLinks: [] };

    const ignored = classification.keptBy
      ? false
      : Boolean(prev?.ignored || thread.ignored || classification.ignored || pendingWm?.ignored);
    let triageStatus: ThreadTriageStatus;
    const lastTriagedDate = prev?.lastTriagedDate ?? pendingWm?.lastTriagedDate ?? null;

    if (ignored) {
      triageStatus = 'ignored';
    } else if (!prev) {
      if (pendingWm && pendingWm.triageStatus === 'triaged') {
        const hasNewerMessage =
          pendingWm.lastTriagedDate === null
            ? false
            : threadMessages.some((m) => m.date > pendingWm.lastTriagedDate!) ||
              lastDate > pendingWm.lastTriagedDate;
        triageStatus = hasNewerMessage ? 'new' : 'triaged';
      } else {
        triageStatus = 'new';
      }
    } else if (prev.ignored) {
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

    if (pendingSynced && pendingSynced.links.length > 0) {
      for (const link of pendingSynced.links) {
        queueAutoLink(thread.threadId, link.collection, link.recordId);
      }
    }

    if (!ignored) {
      for (const link of classification.autoLinks) {
        queueAutoLink(thread.threadId, link.collection, link.recordId);
      }

      if (options?.crmDb && options.crmAutoLinkEnabled !== false) {
        const prevMessages = prev ? localDb.listThreadMessages(thread.threadId) : [];
        const combinedMessages =
          prevMessages.length > 0 ? [...prevMessages, ...threadMessages] : threadMessages;
        if (combinedMessages.length > 0) {
          const crmResolved = resolveCrmAutoLinks(
            options.crmDb,
            { subject, messages: combinedMessages },
            { excludeEmails: [account.email] },
          );
          for (const link of crmResolved.links) {
            if (localDb.isLinkTombstoned(thread.threadId, link.collection, link.recordId)) {
              continue;
            }
            queueAutoLink(thread.threadId, link.collection, link.recordId);
          }
        }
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
