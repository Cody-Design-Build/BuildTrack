import type { LocalMailRule, MailLinkCollection } from '../../../src/desktop';
import type { LocalDb } from '../db';

export interface MailRuleCandidate {
  fromAddr: string;
  subject: string;
  listUnsubscribe?: string | null;
}

const VALID_LINK_COLLECTIONS = new Set<string>(['jobs', 'projects', 'tasks', 'people', 'accounts']);

/** Extracts the bare, lowercased email address from a From header (`Name <foo@bar.com>` or `foo@bar.com`). */
export function extractSenderEmail(fromAddr: string): string {
  const trimmed = fromAddr.trim();
  if (!trimmed) return '';
  const match = /<([^<>]+)>/.exec(trimmed);
  return (match ? match[1] : trimmed).trim().toLowerCase();
}

/** Extracts the lowercased sender domain (e.g. `bar.com`) from a From header, or `''` if absent. */
export function extractSenderDomain(fromAddr: string): string {
  const email = extractSenderEmail(fromAddr);
  const at = email.lastIndexOf('@');
  if (at < 0) return '';
  return email.slice(at + 1).trim();
}

/** Pure deterministic check for whether a single mail rule matches a candidate message/thread. */
export function matchesMailRule(rule: LocalMailRule, candidate: MailRuleCandidate): boolean {
  const needle = rule.matchValue.trim().toLowerCase();
  switch (rule.matchType) {
    case 'sender_email': {
      const target = extractSenderEmail(needle);
      if (!target) return false;
      return extractSenderEmail(candidate.fromAddr) === target;
    }
    case 'sender_domain': {
      const targetDomain = needle.replace(/^@+/, '');
      if (!targetDomain) return false;
      return extractSenderDomain(candidate.fromAddr) === targetDomain;
    }
    case 'subject_contains': {
      if (!needle) return false;
      return candidate.subject.toLowerCase().includes(needle);
    }
    case 'list_unsubscribe': {
      const header = (candidate.listUnsubscribe ?? '').trim().toLowerCase();
      if (!header) return false;
      if (needle === '' || needle === '*') return true;
      return header.includes(needle);
    }
    default:
      return false;
  }
}

/**
 * Evaluates a list of mail rules against a candidate message/thread.
 * Prioritizes `'ignore'` rules over `'auto_link'` rules so muted senders are never auto-linked.
 */
export function evaluateMailRules(
  rules: readonly LocalMailRule[],
  candidate: MailRuleCandidate,
): LocalMailRule | null {
  for (const rule of rules) {
    if (rule.action === 'ignore' && matchesMailRule(rule, candidate)) {
      return rule;
    }
  }
  for (const rule of rules) {
    if (rule.action === 'auto_link' && matchesMailRule(rule, candidate)) {
      return rule;
    }
  }
  return null;
}

/** Extracts a validated `{ collection, recordId }` target from an `auto_link` rule, or `null` if invalid. */
export function extractAutoLinkTarget(
  rule: LocalMailRule,
): { collection: MailLinkCollection; recordId: string } | null {
  if (rule.action !== 'auto_link') return null;
  const collection = typeof rule.target.collection === 'string' ? rule.target.collection.trim() : '';
  const recordId = typeof rule.target.recordId === 'string' ? rule.target.recordId.trim() : '';
  if (!VALID_LINK_COLLECTIONS.has(collection) || !recordId) return null;
  return { collection: collection as MailLinkCollection, recordId };
}

/**
 * Retroactively applies a newly added `'ignore'` rule across existing non-ignored threads in `local.db`,
 * marking matching threads ignored (`ignored = 1, triage_status = 'ignored'`) and dismissing any
 * pending triage proposals belonging to those threads.
 */
export function applyRuleRetroactively(
  localDb: LocalDb,
  rule: LocalMailRule,
): { threadsIgnored: number; proposalsDismissed: number } {
  if (rule.action !== 'ignore') {
    return { threadsIgnored: 0, proposalsDismissed: 0 };
  }

  const threads = localDb.listThreads({ includeIgnored: false, limit: 1_000_000 });
  const pendingItems = localDb.listTriageItems({ status: 'pending', limit: 1_000_000 });
  const pendingByMessage = new Map<string, string[]>();
  for (const item of pendingItems) {
    const list = pendingByMessage.get(item.messageId);
    if (list) list.push(item.id);
    else pendingByMessage.set(item.messageId, [item.id]);
  }

  let threadsIgnored = 0;
  let proposalsDismissed = 0;
  const now = new Date().toISOString();

  for (const thread of threads) {
    const messages = localDb.listThreadMessages(thread.threadId);
    const matched =
      messages.length > 0
        ? messages.some((msg) =>
            matchesMailRule(rule, {
              fromAddr: msg.fromAddr,
              subject: thread.subject,
              listUnsubscribe: msg.listUnsubscribe,
            }),
          )
        : matchesMailRule(rule, {
            fromAddr: '',
            subject: thread.subject,
            listUnsubscribe: null,
          });

    if (!matched) continue;

    localDb.linkThread(thread.threadId, { ignored: true });
    threadsIgnored++;

    for (const msg of messages) {
      const ids = pendingByMessage.get(msg.messageId);
      if (!ids) continue;
      for (const id of ids) {
        localDb.resolveTriageItem(id, 'dismissed', now);
        proposalsDismissed++;
      }
    }
  }

  return { threadsIgnored, proposalsDismissed };
}
