import type { LocalMailRule, MailLinkCollection } from '../../../src/desktop';
import type { LocalDb } from '../db';

export interface MailRuleCandidate {
  fromAddr: string;
  toAddrs?: readonly string[];
  ccAddrs?: readonly string[];
  subject: string;
  listUnsubscribe?: string | null;
}

export interface BulkHeaderSignals {
  listUnsubscribe?: string | null;
  precedence?: string | null;
  autoSubmitted?: string | null;
  gmailLabels?: readonly string[];
}

export interface MailRuleClassification {
  ignored: boolean;
  keptBy?: LocalMailRule;
  ignoredBy?: LocalMailRule;
  autoLinks: Array<{ collection: MailLinkCollection; recordId: string }>;
}

const VALID_LINK_COLLECTIONS = new Set<string>(['jobs', 'projects', 'tasks', 'people', 'accounts']);
const BULK_PRECEDENCE_VALUES = new Set(['bulk', 'list', 'junk']);
const BULK_GMAIL_CATEGORIES: ReadonlyArray<{ label: string; marker: string }> = [
  { label: 'CATEGORY_PROMOTIONS', marker: 'bulk:promotions' },
  { label: 'CATEGORY_SOCIAL', marker: 'bulk:social' },
  { label: 'CATEGORY_FORUMS', marker: 'bulk:forums' },
];

/**
 * Resolves the `listUnsubscribe` value persisted on a synced message.
 * Preserves explicit `List-Unsubscribe` headers verbatim; when absent, falls back to a
 * deterministic bulk marker (`bulk:precedence`, `bulk:auto-submitted`, `bulk:promotions`,
 * `bulk:social`, `bulk:forums`) so `list_unsubscribe: *` catches mailing lists and
 * promotional/bulk mail alike without adding extra DB columns.
 */
export function resolveBulkUnsubscribeMarker(signals: BulkHeaderSignals): string | null {
  const explicit = (signals.listUnsubscribe ?? '').trim();
  if (explicit) return explicit;

  const precedence = (signals.precedence ?? '').trim().toLowerCase();
  if (precedence && precedence.split(/[\s,;]+/).some((tok) => BULK_PRECEDENCE_VALUES.has(tok))) {
    return 'bulk:precedence';
  }

  const autoSubmitted = (signals.autoSubmitted ?? '').trim().toLowerCase();
  if (autoSubmitted) {
    const primary = autoSubmitted.split(';')[0]?.trim() ?? '';
    if (primary && primary !== 'no') {
      return 'bulk:auto-submitted';
    }
  }

  if (signals.gmailLabels && signals.gmailLabels.length > 0) {
    for (const { label, marker } of BULK_GMAIL_CATEGORIES) {
      if (signals.gmailLabels.includes(label)) {
        return marker;
      }
    }
  }

  return null;
}

const EMAIL_RE =
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/gi;

/** Extracts all bare, lowercased, deduplicated email addresses from display-name headers or comma-joined lists. */
export function extractAllEmails(addrs: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of addrs) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    EMAIL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMAIL_RE.exec(raw)) !== null) {
      const email = match[0].toLowerCase().replace(/^\.+|\.+$/g, '');
      const at = email.indexOf('@');
      if (at <= 0 || at === email.length - 1) continue;
      const local = email.slice(0, at);
      const domain = email.slice(at + 1);
      if (!local || !domain || local.startsWith('.') || local.endsWith('.')) continue;
      if (!seen.has(email)) {
        seen.add(email);
        out.push(email);
      }
    }
  }
  return out;
}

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
  const matchAllParticipants = rule.action === 'auto_link';
  switch (rule.matchType) {
    case 'sender_email': {
      const target = extractSenderEmail(needle);
      if (!target) return false;
      if (matchAllParticipants) {
        const participants = extractAllEmails([
          candidate.fromAddr,
          ...(candidate.toAddrs ?? []),
          ...(candidate.ccAddrs ?? []),
        ]);
        return participants.includes(target);
      }
      return extractSenderEmail(candidate.fromAddr) === target;
    }
    case 'sender_domain': {
      const targetDomain = needle.replace(/^@+/, '');
      if (!targetDomain) return false;
      if (matchAllParticipants) {
        const participants = extractAllEmails([
          candidate.fromAddr,
          ...(candidate.toAddrs ?? []),
          ...(candidate.ccAddrs ?? []),
        ]);
        return participants.some((email) => {
          const at = email.lastIndexOf('@');
          return at >= 0 && email.slice(at + 1) === targetDomain;
        });
      }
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
 * Classifies one or more candidate messages (e.g. all messages in a thread) against `rules`.
 * Single source of truth for rule precedence: `'keep'` > `'ignore'` > `'auto_link'`.
 * When a `'keep'` rule matches, `ignored` is `false` even if an `'ignore'` rule also matches,
 * and matching `'auto_link'` targets are still returned.
 */
export function classifyMailCandidates(
  rules: readonly LocalMailRule[],
  candidates: readonly MailRuleCandidate[],
): MailRuleClassification {
  let keptBy: LocalMailRule | undefined;
  let ignoredBy: LocalMailRule | undefined;
  const autoLinks: Array<{ collection: MailLinkCollection; recordId: string }> = [];
  const seenLinks = new Set<string>();

  for (const rule of rules) {
    if (rule.action !== 'keep') continue;
    if (candidates.some((c) => matchesMailRule(rule, c))) {
      keptBy = rule;
      break;
    }
  }

  if (!keptBy) {
    for (const rule of rules) {
      if (rule.action !== 'ignore') continue;
      if (candidates.some((c) => matchesMailRule(rule, c))) {
        ignoredBy = rule;
        break;
      }
    }
  }

  if (!ignoredBy) {
    for (const rule of rules) {
      if (rule.action !== 'auto_link') continue;
      if (!candidates.some((c) => matchesMailRule(rule, c))) continue;
      const target = extractAutoLinkTarget(rule);
      if (!target) continue;
      const key = `${target.collection}:${target.recordId}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      autoLinks.push(target);
    }
  }

  return {
    ignored: Boolean(ignoredBy),
    ...(keptBy ? { keptBy } : {}),
    ...(ignoredBy ? { ignoredBy } : {}),
    autoLinks,
  };
}

/** Single-candidate convenience wrapper over `classifyMailCandidates`. */
export function classifyMailCandidate(
  rules: readonly LocalMailRule[],
  candidate: MailRuleCandidate,
): MailRuleClassification {
  return classifyMailCandidates(rules, [candidate]);
}

/**
 * Evaluates a list of mail rules against a candidate message/thread.
 * Precedence order: `'keep'` > `'ignore'` > `'auto_link'`.
 */
export function evaluateMailRules(
  rules: readonly LocalMailRule[],
  candidate: MailRuleCandidate,
): LocalMailRule | null {
  for (const rule of rules) {
    if (rule.action === 'keep' && matchesMailRule(rule, candidate)) {
      return rule;
    }
  }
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
 * Retroactively applies a newly added rule across existing threads in `local.db`:
 * - `'ignore'`: scans non-ignored threads, respects all existing `'keep'` allowlist rules via
 *   `classifyMailCandidates`, ignores unprotected matching threads, and dismisses their pending proposals.
 * - `'keep'`: scans ignored threads and restores matching threads back to non-ignored (`triageStatus = 'new'`).
 * - `'auto_link'`: scans non-ignored threads (checking `fromAddr`, `toAddrs`, and `ccAddrs`) and links
 *   matching threads to the rule's target record.
 */
export function applyRuleRetroactively(
  localDb: LocalDb,
  rule: LocalMailRule,
): { threadsIgnored: number; proposalsDismissed: number; threadsUnignored: number; threadsLinked: number } {
  if (rule.action === 'keep') {
    const ignoredThreads = localDb.listThreads({
      includeIgnored: true,
      triageStatus: 'ignored',
      limit: 1_000_000,
    });
    let threadsUnignored = 0;

    for (const thread of ignoredThreads) {
      const messages = localDb.listThreadMessages(thread.threadId);
      const candidates: MailRuleCandidate[] =
        messages.length > 0
          ? messages.map((msg) => ({
              fromAddr: msg.fromAddr,
              toAddrs: msg.toAddrs,
              ccAddrs: msg.ccAddrs,
              subject: thread.subject,
              listUnsubscribe: msg.listUnsubscribe,
            }))
          : [{ fromAddr: '', toAddrs: [], ccAddrs: [], subject: thread.subject, listUnsubscribe: null }];

      if (candidates.some((c) => matchesMailRule(rule, c))) {
        localDb.linkThread(thread.threadId, { ignored: false });
        threadsUnignored++;
      }
    }

    return { threadsIgnored: 0, proposalsDismissed: 0, threadsUnignored, threadsLinked: 0 };
  }

  if (rule.action === 'auto_link') {
    const target = extractAutoLinkTarget(rule);
    if (!target) {
      return { threadsIgnored: 0, proposalsDismissed: 0, threadsUnignored: 0, threadsLinked: 0 };
    }

    const alreadyLinkedIds = new Set(
      localDb
        .listLinkedThreadsForRecord(target.collection, target.recordId, 1_000_000)
        .map((t) => t.threadId),
    );
    const threads = localDb.listThreads({ includeIgnored: false, limit: 1_000_000 });
    let threadsLinked = 0;

    for (const thread of threads) {
      const messages = localDb.listThreadMessages(thread.threadId);
      const candidates: MailRuleCandidate[] =
        messages.length > 0
          ? messages.map((msg) => ({
              fromAddr: msg.fromAddr,
              toAddrs: msg.toAddrs,
              ccAddrs: msg.ccAddrs,
              subject: thread.subject,
              listUnsubscribe: msg.listUnsubscribe,
            }))
          : [{ fromAddr: '', toAddrs: [], ccAddrs: [], subject: thread.subject, listUnsubscribe: null }];

      if (!candidates.some((c) => matchesMailRule(rule, c))) continue;

      localDb.linkThreadRecord(thread.threadId, target.collection, target.recordId);
      if (!alreadyLinkedIds.has(thread.threadId)) {
        alreadyLinkedIds.add(thread.threadId);
        threadsLinked++;
      }
    }

    return { threadsIgnored: 0, proposalsDismissed: 0, threadsUnignored: 0, threadsLinked };
  }

  if (rule.action !== 'ignore') {
    return { threadsIgnored: 0, proposalsDismissed: 0, threadsUnignored: 0, threadsLinked: 0 };
  }

  const keepRules = localDb.listMailRules().filter((r) => r.action === 'keep');
  const effectiveRules: LocalMailRule[] = [...keepRules, rule];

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
    const candidates: MailRuleCandidate[] =
      messages.length > 0
        ? messages.map((msg) => ({
            fromAddr: msg.fromAddr,
            toAddrs: msg.toAddrs,
            ccAddrs: msg.ccAddrs,
            subject: thread.subject,
            listUnsubscribe: msg.listUnsubscribe,
          }))
        : [{ fromAddr: '', toAddrs: [], ccAddrs: [], subject: thread.subject, listUnsubscribe: null }];

    const classification = classifyMailCandidates(effectiveRules, candidates);
    if (!classification.ignored) continue;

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

  return { threadsIgnored, proposalsDismissed, threadsUnignored: 0, threadsLinked: 0 };
}
