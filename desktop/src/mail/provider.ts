import { createHash } from 'node:crypto';
import type { LocalMailMessage, LocalMailThread } from '../../../src/desktop';

export type MailProviderKind = 'gmail' | 'imap';

export const MAX_STORED_BODY_HTML_CHARS = 512_000;

export function capStoredBodyHtml(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_STORED_BODY_HTML_CHARS
    ? trimmed.slice(0, MAX_STORED_BODY_HTML_CHARS)
    : trimmed;
}

export type SyncedMailThread = Omit<
  LocalMailThread,
  'accountId' | 'linkedProjectId' | 'linkedJobId' | 'ignored' | 'triageStatus' | 'lastTriagedDate'
> & {
  ignored?: boolean;
};

export type SyncedMailMessage = Omit<LocalMailMessage, 'accountId'>;

export interface MailSyncResult {
  nextCursor: string;
  threads: SyncedMailThread[];
  messages: SyncedMailMessage[];
}

export interface SendReplyInput {
  threadId: string;
  to: string[];
  cc?: string[];
  subject: string;
  inReplyTo?: string;
  bodyText: string;
}

export interface CreateDraftInput {
  threadId?: string;
  to: string[];
  cc?: string[];
  subject: string;
  inReplyTo?: string;
  bodyText: string;
}

export interface MailSyncProgressEvent {
  phase: 'connecting' | 'scanning' | 'downloading' | 'saving';
  folder?: string | null;
  processed?: number;
  total?: number;
  ignoredSkipped?: number;
}

export interface MailProvider {
  readonly kind: MailProviderKind;
  syncChanges(
    cursor: string | null,
    onProgress?: (event: MailSyncProgressEvent) => void,
  ): Promise<MailSyncResult>;
  sendReply(input: SendReplyInput): Promise<{ messageId: string; threadId: string }>;
  createDraft(input: CreateDraftInput): Promise<{ draftId: string; threadId?: string }>;
}

/** Normalizes an RFC Message-ID: trims whitespace, strips surrounding angle brackets, lowercases. */
export function normalizeMessageId(raw: string): string {
  let value = raw.trim();
  while (value.startsWith('<') && value.endsWith('>') && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  return value.toLowerCase();
}

/**
 * Deterministic cross-machine source reference for an email message (`msg:<24-char sha256>`),
 * so CC'd teammates' desktop apps compute the exact same ref for cloud `db.notes` deduplication.
 */
export function emailSourceRef(messageId: string): string {
  const normalized = normalizeMessageId(messageId);
  if (!normalized) {
    throw new Error('Cannot compute email sourceRef from an empty Message-ID.');
  }
  const digest = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 24);
  return `msg:${digest}`;
}
