// Default IMAP + SMTP MailProvider for BuildTrack Local Companion.
// Uses imapflow for header-first IMAP sync (evaluating mail_rules before downloading bodies)
// and nodemailer for human-triggered SMTP replies and RFC 2822 draft composition.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { ImapFlow } from 'imapflow';
import { createTransport } from 'nodemailer';
import type { LocalFileBytesResult, LocalMailAttachment, MailDirection } from '../../../src/desktop';
import { LocalFilesError, MAX_UPLOAD_FILE_BYTES, mimeTypeOf } from '../local-files';
import type { ImapCredentials } from './imap-secrets';
import {
  capStoredBodyHtml,
  emailSourceRef,
  normalizeMessageId,
  type CreateDraftInput,
  type MailProvider,
  type MailSyncProgressEvent,
  type MailSyncResult,
  type SendReplyInput,
  type SyncedMailMessage,
  type SyncedMailThread,
} from './provider';
import { resolveBulkUnsubscribeMarker, type MailRuleCandidate } from './rules';

export const DEFAULT_MAX_INITIAL_MESSAGES_PER_FOLDER = 500;
export const DEFAULT_INITIAL_LOOKBACK_DAYS = 30;
const BODY_FETCH_CHUNK_SIZE = 50;

const QUIET_IMAP_LOGGER = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export interface ImapAddressLike {
  name?: string;
  address?: string;
}

export interface ImapEnvelopeLike {
  date?: Date | string;
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  from?: ImapAddressLike[];
  to?: ImapAddressLike[];
  cc?: ImapAddressLike[];
}

export interface ImapFetchedMessage {
  uid: number;
  envelope?: ImapEnvelopeLike;
  internalDate?: Date | string;
  headers?: Buffer | string;
  source?: Buffer | string;
  threadId?: string;
  emailId?: string;
  gmailMessageId?: string;
}

export interface ImapMailboxListItem {
  path: string;
  name?: string;
  specialUse?: string;
  flags?: Set<string>;
}

export interface ImapFetchQuery {
  uid?: boolean;
  envelope?: boolean;
  internalDate?: boolean;
  headers?: boolean | string[];
  threadId?: boolean;
  emailId?: boolean;
  source?: boolean;
}

export interface ImapClientLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  close?(): void;
  list(): Promise<ImapMailboxListItem[]>;
  getMailboxLock(path: string, options?: { readOnly?: boolean }): Promise<{ release(): void }>;
  mailbox: { uidValidity?: bigint | number | string; exists?: number; path?: string } | false;
  search(
    query: { since?: Date; uid?: string; all?: boolean; header?: Record<string, string> },
    options?: { uid?: boolean },
  ): Promise<number[] | false | undefined>;
  fetch(
    range: string | number[],
    query: ImapFetchQuery,
    options?: { uid?: boolean },
  ): AsyncIterable<ImapFetchedMessage>;
  append?(
    path: string,
    content: Buffer | string,
    flags?: string[],
  ): Promise<{ uid?: number; destination?: string } | boolean>;
}

export interface SmtpSendMailOptions {
  from: string;
  to: string | string[];
  cc?: string | string[];
  subject: string;
  inReplyTo?: string;
  references?: string | string[];
  text: string;
}

export interface SmtpTransportLike {
  verify(): Promise<boolean | void>;
  sendMail(mail: SmtpSendMailOptions): Promise<{ messageId?: string }>;
  close?(): void;
}

export interface ImapProviderFactories {
  createImapClient?: (credentials: ImapCredentials) => ImapClientLike;
  createSmtpTransport?: (credentials: ImapCredentials) => SmtpTransportLike;
}

export interface ImapProviderOptions extends ImapProviderFactories {
  credentials: ImapCredentials;
  shouldIgnoreHeader?: (candidate: MailRuleCandidate) => boolean;
  maxInitialMessagesPerFolder?: number;
  initialLookbackDays?: number;
  attachmentCacheDir?: string;
  maxAttachmentBytes?: number;
  now?: () => number;
}

export interface ImapFolderCursor {
  uidValidity: string;
  lastUid: number;
}

export interface ImapSyncCursor {
  folders: Record<string, ImapFolderCursor>;
}

export interface TestImapConnectionResult {
  ok: true;
  sentFolder: string | null;
}

export interface ParsedRawEmail {
  headers: Map<string, string>;
  bodyText: string;
  bodyHtml: string | null;
  attachments: LocalMailAttachment[];
}

function defaultCreateImapClient(credentials: ImapCredentials): ImapClientLike {
  return new ImapFlow({
    host: credentials.imapHost,
    port: credentials.imapPort,
    secure: credentials.imapSecure,
    auth: {
      user: credentials.username || credentials.email,
      pass: credentials.password,
    },
    logger: QUIET_IMAP_LOGGER,
    disableAutoIdle: true,
  }) as unknown as ImapClientLike;
}

function defaultCreateSmtpTransport(credentials: ImapCredentials): SmtpTransportLike {
  return createTransport({
    host: credentials.smtpHost,
    port: credentials.smtpPort,
    secure: credentials.smtpSecure,
    auth: {
      user: credentials.username || credentials.email,
      pass: credentials.password,
    },
  });
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function formatMessageIdHeader(raw: string): string {
  const clean = sanitizeHeaderValue(raw);
  if (!clean) return '';
  return clean.startsWith('<') && clean.endsWith('>') ? clean : `<${clean}>`;
}

function formatAddress(addr: ImapAddressLike): string {
  const address = (addr.address ?? '').trim();
  const name = (addr.name ?? '').trim();
  if (!address) return name;
  if (!name || name.toLowerCase() === address.toLowerCase()) return address;
  const safeName = /["<>(),;:@\\]/.test(name) ? `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : name;
  return `${safeName} <${address}>`;
}

function formatAddressList(list: ImapAddressLike[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  return list.map(formatAddress).filter((v) => v.length > 0);
}

function extractEmailAddress(header: string): string {
  const match = /<([^<>]+)>/.exec(header);
  return (match ? match[1] : header).trim().toLowerCase();
}

function toIsoDate(value: Date | string | undefined, fallback?: Date | string): string {
  for (const candidate of [value, fallback]) {
    if (!candidate) continue;
    if (candidate instanceof Date) {
      if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
    } else {
      const ms = Date.parse(candidate);
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

/**
 * Formats an IMAP thread ID cleanly. Pure-decimal 64-bit Gmail `X-GM-THRID` values are
 * converted to lowercase hex so they match Gmail REST API thread IDs and Gmail web deep links.
 */
export function normalizeImapThreadId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{10,}$/.test(trimmed)) {
    try {
      return BigInt(trimmed).toString(16);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function stripSubjectPrefixes(subject: string): string {
  let s = subject.trim();
  for (;;) {
    const next = s.replace(/^(?:(?:re|fwd|fw)(?:\[\d+\])?:\s*)+/i, '').trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, ' ').toLowerCase();
}

function extractMessageIds(headerValue: string): string[] {
  if (!headerValue.trim()) return [];
  const bracketed = [...headerValue.matchAll(/<([^<>]+)>/g)]
    .map((m) => normalizeMessageId(m[1]))
    .filter(Boolean);
  if (bracketed.length > 0) return bracketed;
  return headerValue
    .split(/\s+/)
    .map((tok) => normalizeMessageId(tok))
    .filter(Boolean);
}

/**
 * Computes a deterministic fallback threadId when the IMAP server does not provide `X-GM-THRID`
 * or `OBJECTID` thread IDs. Groups messages by root `References` / `In-Reply-To` Message-ID
 * (or own `Message-ID` for thread roots), falling back to normalized subject hash.
 */
export function computeFallbackThreadId(opts: {
  references?: string;
  inReplyTo?: string;
  rfcMessageId?: string;
  subject?: string;
  uidFallback: string;
}): string {
  const refIds = opts.references ? extractMessageIds(opts.references) : [];
  const replyIds = opts.inReplyTo ? extractMessageIds(opts.inReplyTo) : [];
  const ownId = opts.rfcMessageId ? normalizeMessageId(opts.rfcMessageId) : '';
  const rootId = refIds[0] || replyIds[0] || ownId;
  if (rootId) {
    const digest = createHash('sha256').update(rootId, 'utf8').digest('hex').slice(0, 24);
    return `thr:${digest}`;
  }

  const normSubj = stripSubjectPrefixes(opts.subject ?? '');
  if (normSubj) {
    const digest = createHash('sha256').update(normSubj, 'utf8').digest('hex').slice(0, 24);
    return `subj:${digest}`;
  }

  const digest = createHash('sha256').update(opts.uidFallback, 'utf8').digest('hex').slice(0, 24);
  return `uid:${digest}`;
}

// ── Lightweight RFC 2822 / MIME parser ──────────────────────────────────────────────────────

function decodeCharset(bytes: Uint8Array, charset?: string): string {
  const raw = (charset ?? 'utf-8').trim().toLowerCase();
  const normalized =
    raw === 'utf8'
      ? 'utf-8'
      : raw === 'latin1' || raw === 'iso_8859-1'
        ? 'iso-8859-1'
        : raw === 'us-ascii' || raw === 'ascii'
          ? 'utf-8'
          : raw;
  try {
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

function decodeQuotedPrintableBytes(raw: string): Buffer {
  const unfolded = raw.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === '=' && i + 2 < unfolded.length && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(out);
}

function decodeRfc2047(value: string): string {
  // Collapse whitespace strictly between adjacent encoded words per RFC 2047 §6.2
  const collapsed = value.replace(/\?=\s+=\?/g, '?==?');
  return collapsed.replace(
    /=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g,
    (_full, charset: string, encoding: string, encodedText: string) => {
      try {
        if (encoding.toUpperCase() === 'B') {
          const buf = Buffer.from(encodedText, 'base64');
          return decodeCharset(buf, charset);
        }
        const qText = encodedText.replace(/_/g, ' ');
        const buf = decodeQuotedPrintableBytes(qText);
        return decodeCharset(buf, charset);
      } catch {
        return encodedText;
      }
    },
  );
}

function parseHeaderBlock(rawBlock: string): Map<string, string> {
  const unfolded = rawBlock.replace(/\r?\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!key) continue;
    const prev = headers.get(key);
    headers.set(key, prev ? `${prev}, ${val}` : val);
  }
  return headers;
}

function parseHeaderParams(headerValue: string): { main: string; params: Map<string, string> } {
  const params = new Map<string, string>();
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i];
    if (ch === '"' && headerValue[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === ';') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const main = (parts[0] ?? '').trim().toLowerCase();
  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq <= 0) continue;
    const key = parts[i].slice(0, eq).trim().toLowerCase();
    let val = parts[i].slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    if (key.endsWith('*')) {
      // RFC 2231 extended parameter: charset'lang'percent-encoded
      const baseKey = key.slice(0, -1);
      const match = /^([^']*)'[^']*'(.*)$/.exec(val);
      if (match) {
        try {
          val = decodeURIComponent(match[2]);
        } catch {
          val = match[2];
        }
      }
      params.set(baseKey, val);
    } else if (!params.has(key)) {
      params.set(key, decodeRfc2047(val));
    }
  }
  return { main, params };
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitHeaderAndBody(raw: string): { headerBlock: string; body: string } {
  const crlfIdx = raw.indexOf('\r\n\r\n');
  const lfIdx = raw.indexOf('\n\n');
  if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
    return { headerBlock: raw.slice(0, crlfIdx), body: raw.slice(crlfIdx + 4) };
  }
  if (lfIdx >= 0) {
    return { headerBlock: raw.slice(0, lfIdx), body: raw.slice(lfIdx + 2) };
  }
  return { headerBlock: '', body: raw };
}

function decodePartBytes(body: string, transferEncoding: string): Buffer {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === 'base64') {
    const clean = body.replace(/[^A-Za-z0-9+/=]/g, '');
    return Buffer.from(clean, 'base64');
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintableBytes(body);
  }
  return Buffer.from(body, 'latin1');
}

function splitMultipartBody(body: string, boundary: string): string[] {
  const marker = `--${boundary}`;
  const lines = body.split(/\r?\n/);
  const parts: string[] = [];
  let inPart = false;
  let current: string[] = [];

  for (const line of lines) {
    const trimmedRight = line.replace(/[ \t]+$/, '');
    if (trimmedRight === marker) {
      if (inPart) {
        parts.push(current.join('\r\n'));
      }
      inPart = true;
      current = [];
    } else if (trimmedRight === `${marker}--`) {
      if (inPart) {
        parts.push(current.join('\r\n'));
      }
      break;
    } else if (inPart) {
      current.push(line);
    }
  }
  return parts;
}

export interface ExtractedRawAttachment {
  meta: LocalMailAttachment;
  bytes: Buffer;
}

interface ParsedRawEmailDetailed {
  headers: Map<string, string>;
  bodyText: string;
  bodyHtml: string | null;
  attachments: ExtractedRawAttachment[];
}

function parseRawEmailDetailed(source: Buffer | string): ParsedRawEmailDetailed {
  const raw = Buffer.isBuffer(source) ? source.toString('latin1') : source;
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ExtractedRawAttachment[] = [];

  const { headerBlock: rootHeaderBlock } = splitHeaderAndBody(raw);
  const rootHeaders = parseHeaderBlock(rootHeaderBlock);

  const visitPart = (partRaw: string, depth: number): void => {
    if (depth > 12) return;
    const { headerBlock, body } = splitHeaderAndBody(partRaw);
    const headers = parseHeaderBlock(headerBlock);

    const contentTypeHeader = headers.get('content-type') ?? 'text/plain; charset="utf-8"';
    const { main: mimeType, params: ctParams } = parseHeaderParams(contentTypeHeader);
    const contentDispositionHeader = headers.get('content-disposition') ?? '';
    const { main: disposition, params: cdParams } = parseHeaderParams(contentDispositionHeader);
    const transferEncoding = headers.get('content-transfer-encoding') ?? '7bit';

    if (mimeType.startsWith('multipart/')) {
      const boundary = ctParams.get('boundary');
      if (boundary) {
        for (const child of splitMultipartBody(body, boundary)) {
          visitPart(child, depth + 1);
        }
      }
      return;
    }

    const filename = (cdParams.get('filename') ?? ctParams.get('name') ?? '').trim();
    const isAttachment =
      disposition === 'attachment' ||
      filename.length > 0 ||
      (!mimeType.startsWith('text/') && mimeType !== '' && disposition !== 'inline');

    const decodedBytes = decodePartBytes(body, transferEncoding);

    if (isAttachment) {
      const partIndex = attachments.length;
      attachments.push({
        meta: {
          name: filename || 'attachment',
          contentType: mimeType || 'application/octet-stream',
          size: decodedBytes.length,
          partIndex,
        },
        bytes: decodedBytes,
      });
      return;
    }

    const charset = ctParams.get('charset') ?? 'utf-8';
    const text = decodeCharset(decodedBytes, charset);
    if (mimeType === '' || mimeType === 'text/plain') {
      plainParts.push(text);
    } else if (mimeType === 'text/html') {
      htmlParts.push(text);
    }
  };

  visitPart(raw, 0);

  const bodyText =
    plainParts.length > 0
      ? plainParts.join('\n').trim()
      : htmlParts.length > 0
        ? stripHtml(htmlParts.join('\n'))
        : '';
  const bodyHtml = htmlParts.length > 0 ? capStoredBodyHtml(htmlParts.join('\n')) : null;

  return { headers: rootHeaders, bodyText, bodyHtml, attachments };
}

/**
 * Extracts all MIME attachments (metadata + decoded bytes) from a raw RFC 2822 email,
 * recording 0-based `partIndex` on every attachment.
 */
export function extractRawEmailAttachments(source: Buffer | string): ExtractedRawAttachment[] {
  return parseRawEmailDetailed(source).attachments;
}

/**
 * Lightweight RFC 2822 / MIME parser extracting plain-text body (falling back to HTML-to-text)
 * and attachment metadata (`name`, `contentType`, `size`, `partIndex`) without heavy external dependencies.
 */
export function parseRawEmail(source: Buffer | string): ParsedRawEmail {
  const detailed = parseRawEmailDetailed(source);
  return {
    headers: detailed.headers,
    bodyText: detailed.bodyText,
    bodyHtml: detailed.bodyHtml,
    attachments: detailed.attachments.map((a) => a.meta),
  };
}

const SMALL_OTHER_ATTACHMENT_CACHE_BYTES = 5 * 1024 * 1024;
const CACHEABLE_MEDIA_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.heic', '.tif', '.tiff']);

function shouldCacheAttachment(meta: LocalMailAttachment, bytes: Buffer, maxBytes: number): boolean {
  if (bytes.length === 0 || bytes.length > maxBytes) return false;
  const ct = (meta.contentType ?? '').toLowerCase();
  const ext = extname(meta.name).toLowerCase();
  if (ct === 'application/pdf' || ct.startsWith('image/') || CACHEABLE_MEDIA_EXTS.has(ext)) {
    return true;
  }
  return bytes.length <= SMALL_OTHER_ATTACHMENT_CACHE_BYTES;
}

function cacheMailAttachmentBytes(cacheDir: string, bytes: Buffer): { sha256: string; localPath: string } {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const resolvedDir = resolve(cacheDir);
  mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      chmodSync(resolvedDir, 0o700);
    } catch {
      /* ignore chmod error on shared tmpfs */
    }
  }
  const dest = join(resolvedDir, sha256);
  if (!existsSync(dest)) {
    const tmpPath = join(resolvedDir, `.tmp-${sha256.slice(0, 12)}-${process.pid}-${randomBytes(4).toString('hex')}`);
    try {
      writeFileSync(tmpPath, bytes, { mode: 0o600 });
      if (process.platform !== 'win32') chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, dest);
      if (process.platform !== 'win32') chmodSync(dest, 0o600);
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }
  return { sha256, localPath: dest };
}

/**
 * Reads a cached local mail attachment strictly confined inside `cacheDir` (verified via `realpath()`)
 * and capped at `maxBytes` (default 25 MB). Refuses path traversal, symlink escapes, and oversized files.
 */
export async function readCachedMailAttachment(
  cacheDir: string,
  localPath: string,
  name: string,
  contentType?: string,
  maxBytes = MAX_UPLOAD_FILE_BYTES,
): Promise<LocalFileBytesResult> {
  if (typeof cacheDir !== 'string' || !cacheDir.trim() || cacheDir.includes('\0')) {
    throw new LocalFilesError('INVALID_PATH', 'Attachment cache directory must be a valid path.');
  }
  if (typeof localPath !== 'string' || !localPath.trim() || localPath.includes('\0')) {
    throw new LocalFilesError('INVALID_PATH', 'Attachment path must be a valid path.');
  }

  let realCacheDir: string;
  try {
    realCacheDir = await realpath(resolve(cacheDir.trim()));
  } catch {
    throw new LocalFilesError('NOT_FOUND', 'Mail attachment cache directory does not exist.');
  }

  let realTarget: string;
  try {
    realTarget = await realpath(resolve(localPath.trim()));
  } catch {
    throw new LocalFilesError('NOT_FOUND', `Cached attachment not found: ${name}`);
  }

  const prefix = realCacheDir.endsWith(sep) ? realCacheDir : realCacheDir + sep;
  if (realTarget === realCacheDir || !realTarget.startsWith(prefix)) {
    throw new LocalFilesError(
      'OUTSIDE_ROOTS',
      'Access refused: attachment path is outside the local mail attachment cache.',
    );
  }

  const fileStat = await stat(realTarget);
  if (!fileStat.isFile()) {
    throw new LocalFilesError('NOT_A_FILE', 'Cached attachment path is not a regular file.');
  }
  if (fileStat.size > maxBytes) {
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    throw new LocalFilesError(
      'TOO_LARGE',
      `Attachment "${name}" exceeds the ${mb} MB limit (${Math.ceil(fileStat.size / (1024 * 1024))} MB).`,
    );
  }

  const bytes = await readFile(realTarget);
  if (bytes.length > maxBytes) {
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    throw new LocalFilesError(
      'TOO_LARGE',
      `Attachment "${name}" exceeds the ${mb} MB limit (${Math.ceil(bytes.length / (1024 * 1024))} MB).`,
    );
  }

  return {
    name,
    mimeType: contentType?.trim() || mimeTypeOf(name),
    size: bytes.length,
    base64: bytes.toString('base64'),
  };
}

export interface FetchImapAttachmentBytesOptions extends ImapProviderFactories {
  credentials: ImapCredentials;
  messageId: string;
  rfcMessageId?: string | null;
  attachmentIndex: number;
  partIndex?: number;
  attachmentName?: string;
  contentType?: string;
  cacheDir?: string;
  maxBytes?: number;
}

/**
 * Fallback IMAP fetch for attachments on previously synced messages whose bytes aren't cached on disk yet.
 * Locates the message by UID (when `messageId` is `<uidValidity>:<uid>`) or `Message-ID` header search,
 * extracts the requested MIME attachment, enforces `maxBytes`, and optionally populates the local cache.
 */
export async function fetchImapAttachmentBytes(
  opts: FetchImapAttachmentBytesOptions,
): Promise<LocalFileBytesResult> {
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_FILE_BYTES;
  const createImap = opts.createImapClient ?? defaultCreateImapClient;
  const uidMatch = /^(\d+):(\d+)$/.exec(opts.messageId.trim());
  const expectedUidValidity = uidMatch?.[1] ?? null;
  const expectedUid = uidMatch ? Number(uidMatch[2]) : null;
  const rfcId = opts.rfcMessageId?.trim() || '';

  const client = createImap(opts.credentials);
  await client.connect();
  try {
    const mailboxes = await client.list();
    const inboxPath = findInboxPath(mailboxes);
    const sentPath = findSentPath(mailboxes);
    const folders = [inboxPath];
    if (sentPath && sentPath.toLowerCase() !== inboxPath.toLowerCase()) {
      folders.push(sentPath);
    }

    for (const folderPath of folders) {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        const rawUidValidity =
          client.mailbox && client.mailbox.uidValidity !== undefined
            ? String(client.mailbox.uidValidity)
            : '0';

        const candidateUids: number[] = [];
        if (expectedUid !== null && expectedUidValidity === rawUidValidity) {
          candidateUids.push(expectedUid);
        } else if (rfcId) {
          const searched = await client.search({ header: { 'message-id': rfcId } }, { uid: true });
          if (Array.isArray(searched)) {
            for (const uid of searched) {
              if (Number.isInteger(uid) && uid > 0) candidateUids.push(uid);
            }
          }
          if (candidateUids.length === 0 && !rfcId.startsWith('<')) {
            const bracketed = await client.search({ header: { 'message-id': `<${rfcId}>` } }, { uid: true });
            if (Array.isArray(bracketed)) {
              for (const uid of bracketed) {
                if (Number.isInteger(uid) && uid > 0) candidateUids.push(uid);
              }
            }
          }
        }

        if (candidateUids.length === 0) continue;

        for await (const msg of client.fetch(candidateUids, { uid: true, source: true }, { uid: true })) {
          if (!msg.source) continue;
          const extracted = extractRawEmailAttachments(msg.source);
          const wantedIdx =
            typeof opts.partIndex === 'number' && Number.isInteger(opts.partIndex) && opts.partIndex >= 0
              ? opts.partIndex
              : opts.attachmentIndex;
          const found =
            extracted[wantedIdx] ??
            extracted[opts.attachmentIndex] ??
            (opts.attachmentName
              ? extracted.find((a) => a.meta.name.toLowerCase() === opts.attachmentName!.toLowerCase())
              : undefined);
          if (!found) continue;

          if (found.bytes.length > maxBytes) {
            const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
            throw new LocalFilesError(
              'TOO_LARGE',
              `Attachment "${opts.attachmentName || found.meta.name}" exceeds the ${mb} MB limit (${Math.ceil(found.bytes.length / (1024 * 1024))} MB).`,
            );
          }

          if (opts.cacheDir && found.bytes.length > 0) {
            try {
              cacheMailAttachmentBytes(opts.cacheDir, found.bytes);
            } catch {
              /* cache write is best-effort */
            }
          }

          const finalName = opts.attachmentName || found.meta.name;
          const finalMime = opts.contentType?.trim() || found.meta.contentType || mimeTypeOf(finalName);
          return {
            name: finalName,
            mimeType: finalMime,
            size: found.bytes.length,
            base64: found.bytes.toString('base64'),
          };
        }
      } finally {
        lock.release();
      }
    }

    throw new Error(
      `Could not locate IMAP message "${opts.messageId}" to download "${opts.attachmentName || 'attachment'}".`,
    );
  } finally {
    await closeImapSafely(client);
  }
}

// ── Folder discovery & cursor helpers ───────────────────────────────────────────────────────

function findInboxPath(mailboxes: ImapMailboxListItem[]): string {
  const exact = mailboxes.find((m) => m.path.toUpperCase() === 'INBOX');
  return exact?.path ?? 'INBOX';
}

function findSentPath(mailboxes: ImapMailboxListItem[]): string | null {
  const bySpecialUse = mailboxes.find(
    (m) => m.specialUse === '\\Sent' || m.flags?.has('\\Sent'),
  );
  if (bySpecialUse) return bySpecialUse.path;

  const gmailSent = mailboxes.find((m) => /^\[gmail\]\/sent mail$/i.test(m.path));
  if (gmailSent) return gmailSent.path;

  const genericSent = mailboxes.find(
    (m) =>
      /^sent(\s+(items|mail|messages))?$/i.test(m.path) ||
      (m.name !== undefined && /^sent(\s+(items|mail|messages))?$/i.test(m.name)),
  );
  return genericSent?.path ?? null;
}

function findDraftsPath(mailboxes: ImapMailboxListItem[]): string | null {
  const bySpecialUse = mailboxes.find(
    (m) => m.specialUse === '\\Drafts' || m.flags?.has('\\Drafts'),
  );
  if (bySpecialUse) return bySpecialUse.path;

  const gmailDrafts = mailboxes.find((m) => /^\[gmail\]\/drafts$/i.test(m.path));
  if (gmailDrafts) return gmailDrafts.path;

  const genericDrafts = mailboxes.find(
    (m) => /^drafts?$/i.test(m.path) || (m.name !== undefined && /^drafts?$/i.test(m.name)),
  );
  return genericDrafts?.path ?? null;
}

function parseSyncCursor(raw: string | null): ImapSyncCursor {
  if (!raw) return { folders: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<ImapSyncCursor>;
    if (!parsed || typeof parsed !== 'object' || !parsed.folders || typeof parsed.folders !== 'object') {
      return { folders: {} };
    }
    const folders: Record<string, ImapFolderCursor> = {};
    for (const [path, entry] of Object.entries(parsed.folders)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.uidValidity === 'string' &&
        typeof entry.lastUid === 'number' &&
        Number.isInteger(entry.lastUid) &&
        entry.lastUid >= 0
      ) {
        folders[path] = { uidValidity: entry.uidValidity, lastUid: entry.lastUid };
      }
    }
    return { folders };
  } catch {
    return { folders: {} };
  }
}

async function closeImapSafely(client: ImapClientLike): Promise<void> {
  try {
    await client.logout();
  } catch {
    try {
      client.close?.();
    } catch {
      // ignore cleanup failure
    }
  }
}

async function buildRawDraftBuffer(opts: {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  inReplyTo?: string;
  bodyText: string;
}): Promise<{ raw: Buffer; messageId: string }> {
  const composer = createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  const formattedInReplyTo = opts.inReplyTo ? formatMessageIdHeader(opts.inReplyTo) : '';
  const info = await composer.sendMail({
    from: opts.from,
    to: opts.to,
    ...(opts.cc && opts.cc.length > 0 ? { cc: opts.cc } : {}),
    subject: opts.subject,
    ...(formattedInReplyTo ? { inReplyTo: formattedInReplyTo, references: formattedInReplyTo } : {}),
    text: opts.bodyText,
  });

  const msg = info.message;
  let raw: Buffer;
  if (Buffer.isBuffer(msg)) {
    raw = msg;
  } else {
    const chunks: Buffer[] = [];
    for await (const chunk of msg) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
    }
    raw = Buffer.concat(chunks);
  }
  return { raw, messageId: info.messageId || `draft:${randomUUID()}` };
}

/**
 * Verifies BOTH IMAP login + mailbox listing AND SMTP authentication before saving credentials.
 * Throws a clear error naming whether IMAP or SMTP failed.
 */
export async function testImapAndSmtpConnection(
  credentials: ImapCredentials,
  factories?: ImapProviderFactories,
): Promise<TestImapConnectionResult> {
  const createImap = factories?.createImapClient ?? defaultCreateImapClient;
  const createSmtp = factories?.createSmtpTransport ?? defaultCreateSmtpTransport;

  let sentFolder: string | null = null;
  const imapClient = createImap(credentials);
  try {
    await imapClient.connect();
    const mailboxes = await imapClient.list();
    sentFolder = findSentPath(mailboxes);
    await imapClient.logout();
  } catch (err) {
    try {
      imapClient.close?.();
    } catch {
      // ignore cleanup error
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `IMAP connection failed (${credentials.imapHost}:${credentials.imapPort}): ${detail}`,
    );
  }

  const smtpTransport = createSmtp(credentials);
  try {
    await smtpTransport.verify();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `SMTP connection failed (${credentials.smtpHost}:${credentials.smtpPort}): ${detail}`,
    );
  } finally {
    try {
      smtpTransport.close?.();
    } catch {
      // ignore cleanup error
    }
  }

  return { ok: true, sentFolder };
}

const HEADER_FETCH_QUERY: ImapFetchQuery = {
  uid: true,
  envelope: true,
  internalDate: true,
  headers: ['message-id', 'in-reply-to', 'references', 'list-unsubscribe', 'precedence', 'auto-submitted'],
  threadId: true,
  emailId: true,
};

interface HeaderEntry {
  uid: number;
  messageId: string;
  sourceRef: string;
  threadId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  date: string;
  direction: MailDirection;
  rfcMessageId: string | null;
  listUnsubscribe: string | null;
  ignored: boolean;
}

/**
 * Creates a `MailProvider` (`kind: 'imap'`) backed by IMAP (`imapflow`) for sync + drafts
 * and SMTP (`nodemailer`) for human-triggered replies.
 */
export function createImapProvider(opts: ImapProviderOptions): MailProvider {
  const credentials = opts.credentials;
  const createImap = opts.createImapClient ?? defaultCreateImapClient;
  const createSmtp = opts.createSmtpTransport ?? defaultCreateSmtpTransport;
  const maxInitialMessagesPerFolder =
    opts.maxInitialMessagesPerFolder ?? DEFAULT_MAX_INITIAL_MESSAGES_PER_FOLDER;
  const initialLookbackDays = opts.initialLookbackDays ?? DEFAULT_INITIAL_LOOKBACK_DAYS;
  const now = opts.now ?? (() => Date.now());
  const ownEmail = credentials.email.trim().toLowerCase();

  return {
    kind: 'imap',

    async syncChanges(
      cursor: string | null,
      onProgress?: (event: MailSyncProgressEvent) => void,
    ): Promise<MailSyncResult> {
      const prevCursor = parseSyncCursor(cursor);
      const nextCursor: ImapSyncCursor = { folders: { ...prevCursor.folders } };

      const client = createImap(credentials);
      const messageMap = new Map<string, SyncedMailMessage>();
      const threadMap = new Map<string, SyncedMailThread>();
      let totalIgnoredSkipped = 0;

      onProgress?.({ phase: 'connecting', folder: null, processed: 0, total: 0 });
      await client.connect();
      try {
        const mailboxes = await client.list();
        const inboxPath = findInboxPath(mailboxes);
        const sentPath = findSentPath(mailboxes);
        const foldersToSync: Array<{ path: string; isSent: boolean }> = [
          { path: inboxPath, isSent: false },
        ];
        if (sentPath && sentPath.toLowerCase() !== inboxPath.toLowerCase()) {
          foldersToSync.push({ path: sentPath, isSent: true });
        }

        for (const folder of foldersToSync) {
          onProgress?.({
            phase: 'scanning',
            folder: folder.path,
            processed: 0,
            total: 0,
            ignoredSkipped: totalIgnoredSkipped,
          });
          const lock = await client.getMailboxLock(folder.path, { readOnly: true });
          try {
            const rawUidValidity =
              client.mailbox && client.mailbox.uidValidity !== undefined
                ? String(client.mailbox.uidValidity)
                : '0';
            const prevFolder = prevCursor.folders[folder.path];
            const isIncremental =
              prevFolder !== undefined &&
              prevFolder.uidValidity === rawUidValidity &&
              prevFolder.lastUid > 0;

            let headerFetchRange: string | number[] | null = null;
            let minExclusiveUid = 0;

            if (isIncremental) {
              headerFetchRange = `${prevFolder.lastUid + 1}:*`;
              minExclusiveUid = prevFolder.lastUid;
            } else {
              const since = new Date(now() - initialLookbackDays * 86_400_000);
              const searched = await client.search({ since }, { uid: true });
              const sortedUids = Array.isArray(searched)
                ? [...new Set(searched.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
                : [];
              const capped =
                sortedUids.length > maxInitialMessagesPerFolder
                  ? sortedUids.slice(-maxInitialMessagesPerFolder)
                  : sortedUids;
              if (capped.length > 0) {
                headerFetchRange = capped.join(',');
              }
            }

            let maxUidSeen = isIncremental ? prevFolder.lastUid : 0;
            const headerEntries: HeaderEntry[] = [];

            if (headerFetchRange !== null) {
              // Pass 1: Fetch headers/envelope ONLY (never message source) so rules filter before body download.
              for await (const msg of client.fetch(headerFetchRange, HEADER_FETCH_QUERY, { uid: true })) {
                if (typeof msg.uid !== 'number' || msg.uid <= minExclusiveUid) continue;
                if (msg.uid > maxUidSeen) maxUidSeen = msg.uid;

                const headerText = msg.headers
                  ? Buffer.isBuffer(msg.headers)
                    ? msg.headers.toString('latin1')
                    : msg.headers
                  : '';
                const parsedHeaders = headerText ? parseHeaderBlock(headerText) : new Map<string, string>();

                const rawRfcMessageId =
                  (parsedHeaders.get('message-id') ?? msg.envelope?.messageId ?? '').trim();
                const inReplyTo =
                  (parsedHeaders.get('in-reply-to') ?? msg.envelope?.inReplyTo ?? '').trim();
                const references = (parsedHeaders.get('references') ?? '').trim();
                const listUnsubscribe = resolveBulkUnsubscribeMarker({
                  listUnsubscribe: parsedHeaders.get('list-unsubscribe'),
                  precedence: parsedHeaders.get('precedence'),
                  autoSubmitted: parsedHeaders.get('auto-submitted'),
                });

                const fromList = formatAddressList(msg.envelope?.from);
                const fromAddr = fromList[0] ?? '';
                const toAddrs = formatAddressList(msg.envelope?.to);
                const ccAddrs = formatAddressList(msg.envelope?.cc);
                const subject = decodeRfc2047((msg.envelope?.subject ?? '').trim());
                const date = toIsoDate(msg.envelope?.date, msg.internalDate);

                const direction: MailDirection =
                  folder.isSent || (ownEmail.length > 0 && extractEmailAddress(fromAddr) === ownEmail)
                    ? 'outbound'
                    : 'inbound';

                const uidFallback = `${rawUidValidity}:${msg.uid}`;
                const providerMsgId =
                  (typeof msg.emailId === 'string' && msg.emailId.trim()) ||
                  (typeof msg.gmailMessageId === 'string' && msg.gmailMessageId.trim()) ||
                  uidFallback;

                const providerThreadId =
                  typeof msg.threadId === 'string' && msg.threadId.trim()
                    ? normalizeImapThreadId(msg.threadId)
                    : '';
                const threadId =
                  providerThreadId ||
                  computeFallbackThreadId({
                    references,
                    inReplyTo,
                    rfcMessageId: rawRfcMessageId,
                    subject,
                    uidFallback,
                  });

                const sourceRef = emailSourceRef(
                  rawRfcMessageId || `${folder.path}:${uidFallback}@imap.local`,
                );

                const ignored = Boolean(
                  opts.shouldIgnoreHeader?.({
                    fromAddr,
                    subject,
                    listUnsubscribe,
                  }),
                );

                headerEntries.push({
                  uid: msg.uid,
                  messageId: providerMsgId,
                  sourceRef,
                  threadId,
                  fromAddr,
                  toAddrs,
                  ccAddrs,
                  subject,
                  date,
                  direction,
                  rfcMessageId: rawRfcMessageId || null,
                  listUnsubscribe,
                  ignored,
                });
              }
            }

            // Pass 2: Fetch full message sources ONLY for non-ignored messages.
            const nonIgnored = headerEntries.filter((h) => !h.ignored);
            const folderIgnored = headerEntries.length - nonIgnored.length;
            totalIgnoredSkipped += folderIgnored;
            const bodiesByUid = new Map<
              number,
              { bodyText: string; bodyHtml: string | null; attachments: LocalMailAttachment[] }
            >();

            if (nonIgnored.length > 0) {
              let downloadedCount = 0;
              onProgress?.({
                phase: 'downloading',
                folder: folder.path,
                processed: 0,
                total: nonIgnored.length,
                ignoredSkipped: totalIgnoredSkipped,
              });

              for (let i = 0; i < nonIgnored.length; i += BODY_FETCH_CHUNK_SIZE) {
                const chunk = nonIgnored.slice(i, i + BODY_FETCH_CHUNK_SIZE);
                const uidRange = chunk.map((h) => h.uid).join(',');
                for await (const bodyMsg of client.fetch(uidRange, { uid: true, source: true }, { uid: true })) {
                  if (typeof bodyMsg.uid !== 'number' || !bodyMsg.source) continue;
                  const parsed = parseRawEmailDetailed(bodyMsg.source);
                  const maxAttBytes = opts.maxAttachmentBytes ?? MAX_UPLOAD_FILE_BYTES;
                  const attachments: LocalMailAttachment[] = parsed.attachments.map((att) => {
                    if (
                      opts.attachmentCacheDir &&
                      shouldCacheAttachment(att.meta, att.bytes, maxAttBytes)
                    ) {
                      try {
                        const cached = cacheMailAttachmentBytes(opts.attachmentCacheDir, att.bytes);
                        return {
                          ...att.meta,
                          sha256: cached.sha256,
                          localPath: cached.localPath,
                        };
                      } catch {
                        // Caching failure is non-fatal; attachment can still be fetched on demand.
                      }
                    }
                    return att.meta;
                  });
                  bodiesByUid.set(bodyMsg.uid, {
                    bodyText: parsed.bodyText,
                    bodyHtml: parsed.bodyHtml,
                    attachments,
                  });
                  downloadedCount++;
                  onProgress?.({
                    phase: 'downloading',
                    folder: folder.path,
                    processed: downloadedCount,
                    total: nonIgnored.length,
                    ignoredSkipped: totalIgnoredSkipped,
                  });
                }
              }
            } else if (folderIgnored > 0) {
              onProgress?.({
                phase: 'scanning',
                folder: folder.path,
                processed: headerEntries.length,
                total: headerEntries.length,
                ignoredSkipped: totalIgnoredSkipped,
              });
            }

            // Assemble messages & threads (including header-only ignored stubs).
            for (const entry of headerEntries) {
              const body = entry.ignored ? undefined : bodiesByUid.get(entry.uid);
              const bodyText = body?.bodyText ?? '';
              const bodyHtml = entry.ignored ? null : (body?.bodyHtml ?? null);
              const attachments = body?.attachments ?? [];
              const snippet = entry.ignored
                ? ''
                : bodyText.replace(/\s+/g, ' ').trim().slice(0, 160);

              const syncedMsg: SyncedMailMessage = {
                messageId: entry.messageId,
                sourceRef: entry.sourceRef,
                threadId: entry.threadId,
                fromAddr: entry.fromAddr,
                toAddrs: entry.toAddrs,
                ccAddrs: entry.ccAddrs,
                date: entry.date,
                direction: entry.direction,
                snippet,
                bodyText,
                bodyHtml,
                attachments,
                rfcMessageId: entry.rfcMessageId,
                listUnsubscribe: entry.listUnsubscribe,
              };

              const existingMsg = messageMap.get(syncedMsg.messageId);
              if (
                !existingMsg ||
                (!existingMsg.bodyText && syncedMsg.bodyText) ||
                (!existingMsg.bodyHtml && syncedMsg.bodyHtml) ||
                (existingMsg.direction === 'inbound' && syncedMsg.direction === 'outbound')
              ) {
                messageMap.set(syncedMsg.messageId, {
                  ...syncedMsg,
                  bodyHtml: syncedMsg.bodyHtml ?? existingMsg?.bodyHtml ?? null,
                });
              }

              const existingThread = threadMap.get(entry.threadId);
              if (!existingThread) {
                threadMap.set(entry.threadId, {
                  threadId: entry.threadId,
                  subject: entry.subject,
                  lastDate: entry.date,
                  ...(entry.ignored ? { ignored: true } : {}),
                });
              } else {
                if (!existingThread.subject && entry.subject) existingThread.subject = entry.subject;
                if (entry.date > existingThread.lastDate) existingThread.lastDate = entry.date;
                if (entry.ignored) existingThread.ignored = true;
              }
            }

            nextCursor.folders[folder.path] = {
              uidValidity: rawUidValidity,
              lastUid: maxUidSeen,
            };
          } finally {
            lock.release();
          }
        }
      } finally {
        await closeImapSafely(client);
      }

      const messages = [...messageMap.values()].sort(
        (a, b) => a.date.localeCompare(b.date) || a.messageId.localeCompare(b.messageId),
      );
      const threads = [...threadMap.values()].sort(
        (a, b) => b.lastDate.localeCompare(a.lastDate) || a.threadId.localeCompare(b.threadId),
      );

      return {
        nextCursor: JSON.stringify(nextCursor),
        threads,
        messages,
      };
    },

    async sendReply(input: SendReplyInput): Promise<{ messageId: string; threadId: string }> {
      const transport = createSmtp(credentials);
      const formattedInReplyTo = input.inReplyTo ? formatMessageIdHeader(input.inReplyTo) : '';
      try {
        const info = await transport.sendMail({
          from: credentials.email,
          to: input.to,
          ...(input.cc && input.cc.length > 0 ? { cc: input.cc } : {}),
          subject: input.subject,
          ...(formattedInReplyTo
            ? { inReplyTo: formattedInReplyTo, references: formattedInReplyTo }
            : {}),
          text: input.bodyText,
        });
        const messageId =
          typeof info.messageId === 'string' && info.messageId.trim()
            ? info.messageId.trim()
            : `<${randomUUID()}@buildtrack.local>`;
        return { messageId, threadId: input.threadId };
      } finally {
        try {
          transport.close?.();
        } catch {
          // ignore cleanup error
        }
      }
    },

    async createDraft(input: CreateDraftInput): Promise<{ draftId: string; threadId?: string }> {
      const { raw, messageId } = await buildRawDraftBuffer({
        from: credentials.email,
        to: input.to,
        cc: input.cc,
        subject: input.subject,
        inReplyTo: input.inReplyTo,
        bodyText: input.bodyText,
      });

      const client = createImap(credentials);
      await client.connect();
      try {
        const mailboxes = await client.list();
        const draftsPath = findDraftsPath(mailboxes);
        if (draftsPath && typeof client.append === 'function') {
          const appended = await client.append(draftsPath, raw, ['\\Draft']);
          if (appended !== false) {
            const uid =
              typeof appended === 'object' && appended && typeof appended.uid === 'number'
                ? appended.uid
                : undefined;
            return {
              draftId: uid !== undefined ? `${draftsPath}:${uid}` : messageId,
              ...(input.threadId ? { threadId: input.threadId } : {}),
            };
          }
        }
        return {
          draftId: `local-draft:${randomUUID()}`,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        };
      } finally {
        await closeImapSafely(client);
      }
    },
  };
}
