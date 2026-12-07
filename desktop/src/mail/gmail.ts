import { createHash } from 'node:crypto';
import type { LocalFileBytesResult, LocalMailAttachment, MailDirection } from '../../../src/desktop';
import { MAX_UPLOAD_FILE_BYTES, mimeTypeOf } from '../local-files';
import {
  capStoredBodyHtml,
  emailSourceRef,
  type CreateDraftInput,
  type MailProvider,
  type MailSyncProgressEvent,
  type MailSyncResult,
  type SendReplyInput,
  type SyncedMailMessage,
  type SyncedMailThread,
} from './provider';
import { resolveBulkUnsubscribeMarker } from './rules';

export const GMAIL_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GMAIL_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GMAIL_API_BASE_URL = 'https://gmail.googleapis.com';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

export class GmailApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GmailApiError';
    this.status = status;
  }
}

export interface GmailAuthUrlOptions {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  loginHint?: string;
  scopes?: readonly string[];
  authUrl?: string;
}

export interface GmailTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  tokenType: string;
  scope?: string;
}

export interface ExchangeGmailCodeOptions {
  clientId: string;
  clientSecret?: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface RefreshGmailTokenOptions {
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface GmailProviderOptions {
  email: string;
  accessToken: () => Promise<string>;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  maxResults?: number;
}

/** Computes the S256 PKCE code_challenge for a code_verifier. */
export function pkceChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
}

/** Builds the Google OAuth 2.0 PKCE authorization URL for Gmail loopback login. */
export function buildGmailAuthUrl(opts: GmailAuthUrlOptions): string {
  const url = new URL(opts.authUrl ?? GMAIL_AUTH_URL);
  url.searchParams.set('client_id', opts.clientId);
  url.searchParams.set('redirect_uri', opts.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (opts.scopes ?? GMAIL_SCOPES).join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('code_challenge', opts.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', opts.state);
  if (opts.loginHint) url.searchParams.set('login_hint', opts.loginHint);
  return url.toString();
}

async function postTokenForm(
  params: URLSearchParams,
  tokenUrl: string,
  fetchImpl: typeof fetch,
): Promise<GmailTokenResponse> {
  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  if (!res.ok) {
    const desc =
      typeof parsed.error_description === 'string'
        ? parsed.error_description
        : typeof parsed.error === 'string'
          ? parsed.error
          : text || `HTTP ${res.status}`;
    throw new GmailApiError(res.status, `Gmail OAuth token request failed (${res.status}): ${desc}`);
  }
  if (typeof parsed.access_token !== 'string' || !parsed.access_token) {
    throw new GmailApiError(res.status, 'Gmail OAuth token response missing access_token.');
  }
  return {
    accessToken: parsed.access_token,
    ...(typeof parsed.refresh_token === 'string' && parsed.refresh_token
      ? { refreshToken: parsed.refresh_token }
      : {}),
    expiresIn: typeof parsed.expires_in === 'number' ? parsed.expires_in : Number(parsed.expires_in ?? 3600),
    tokenType: typeof parsed.token_type === 'string' ? parsed.token_type : 'Bearer',
    ...(typeof parsed.scope === 'string' ? { scope: parsed.scope } : {}),
  };
}

/** Exchanges an OAuth authorization code + PKCE verifier for Gmail API tokens. */
export function exchangeGmailCode(opts: ExchangeGmailCodeOptions): Promise<GmailTokenResponse> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: opts.clientId,
    code: opts.code,
    code_verifier: opts.codeVerifier,
    redirect_uri: opts.redirectUri,
  });
  if (opts.clientSecret) params.set('client_secret', opts.clientSecret);
  return postTokenForm(params, opts.tokenUrl ?? GMAIL_TOKEN_URL, opts.fetchImpl ?? fetch);
}

/** Refreshes an expired Gmail OAuth access token using a stored refresh token. */
export function refreshGmailToken(opts: RefreshGmailTokenOptions): Promise<GmailTokenResponse> {
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: opts.clientId,
    refresh_token: opts.refreshToken,
  });
  if (opts.clientSecret) params.set('client_secret', opts.clientSecret);
  return postTokenForm(params, opts.tokenUrl ?? GMAIL_TOKEN_URL, opts.fetchImpl ?? fetch);
}

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: {
    data?: string;
    size?: number;
    attachmentId?: string;
  };
  parts?: GmailPart[];
}

interface GmailMessageResource {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string | number;
  internalDate?: string;
  payload?: GmailPart;
}

function headerLookup(headers: GmailHeader[] | undefined, target: string): string {
  if (!headers) return '';
  const needle = target.toLowerCase();
  const found = headers.find((h) => (h.name ?? '').toLowerCase() === needle);
  return (found?.value ?? '').trim();
}

function splitAddressList(raw: string): string[] {
  if (!raw.trim()) return [];
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === '<') {
      angleDepth++;
      current += ch;
    } else if (!inQuotes && ch === '>' && angleDepth > 0) {
      angleDepth--;
      current += ch;
    } else if (!inQuotes && angleDepth === 0 && ch === ',') {
      const trimmed = current.trim();
      if (trimmed) out.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) out.push(tail);
  return out;
}

function extractEmailAddress(header: string): string {
  const match = /<([^<>]+)>/.exec(header);
  return (match ? match[1] : header).trim().toLowerCase();
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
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

function extractBodyAndAttachmentsDetailed(payload: GmailPart | undefined): {
  bodyText: string;
  bodyHtml: string | null;
  attachments: Array<{ meta: LocalMailAttachment; inlineData?: string }>;
} {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: Array<{ meta: LocalMailAttachment; inlineData?: string }> = [];

  const visit = (part: GmailPart | undefined): void => {
    if (!part) return;
    const filename = (part.filename ?? '').trim();
    const disposition = headerLookup(part.headers, 'content-disposition').toLowerCase();
    const isAttachment = filename.length > 0 || disposition.startsWith('attachment') || Boolean(part.body?.attachmentId);

    if (isAttachment && (filename.length > 0 || part.body?.attachmentId)) {
      attachments.push({
        meta: {
          name: filename || 'attachment',
          ...(part.mimeType ? { contentType: part.mimeType } : {}),
          ...(typeof part.body?.size === 'number' ? { size: part.body.size } : {}),
          ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
        },
        ...(part.body?.data ? { inlineData: part.body.data } : {}),
      });
    } else if (part.body?.data) {
      const mime = (part.mimeType ?? 'text/plain').toLowerCase();
      if (mime.startsWith('text/plain')) {
        plainParts.push(decodeBase64Url(part.body.data));
      } else if (mime.startsWith('text/html')) {
        htmlParts.push(decodeBase64Url(part.body.data));
      }
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) visit(child);
    }
  };

  visit(payload);

  const bodyText =
    plainParts.length > 0
      ? plainParts.join('\n').trim()
      : htmlParts.length > 0
        ? stripHtml(htmlParts.join('\n'))
        : '';
  const bodyHtml = htmlParts.length > 0 ? capStoredBodyHtml(htmlParts.join('\n')) : null;

  return { bodyText, bodyHtml, attachments };
}

function extractBodyAndAttachments(payload: GmailPart | undefined): {
  bodyText: string;
  bodyHtml: string | null;
  attachments: LocalMailAttachment[];
} {
  const detailed = extractBodyAndAttachmentsDetailed(payload);
  return {
    bodyText: detailed.bodyText,
    bodyHtml: detailed.bodyHtml,
    attachments: detailed.attachments.map((a) => a.meta),
  };
}

function formatAttachmentTooLargeError(name: string, size: number, maxBytes: number): string {
  const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  const actualMb = Math.max(1, Math.ceil(size / (1024 * 1024)));
  return `Attachment "${name}" exceeds the ${limitMb} MB limit (${actualMb} MB).`;
}

export interface FetchGmailAttachmentBytesParams {
  accessToken: string;
  gmailMessageId: string;
  attachmentId: string;
  name: string;
  contentType?: string;
  maxBytes?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Downloads a single Gmail attachment via `messages.attachments.get`, decodes base64url bytes,
 * enforces the size cap (default 25 MB), and returns standard base64 `LocalFileBytesResult`.
 */
export async function fetchGmailAttachmentBytes(
  params: FetchGmailAttachmentBytesParams,
): Promise<LocalFileBytesResult> {
  const maxBytes = params.maxBytes ?? MAX_UPLOAD_FILE_BYTES;
  const baseUrl = (params.baseUrl ?? GMAIL_API_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = params.fetchImpl ?? fetch;
  const path = `/gmail/v1/users/me/messages/${encodeURIComponent(params.gmailMessageId)}/attachments/${encodeURIComponent(params.attachmentId)}`;

  const res = await fetchImpl(`${baseUrl}${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${params.accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } | string };
      if (typeof parsed.error === 'string') detail = parsed.error;
      else if (parsed.error?.message) detail = parsed.error.message;
    } catch {
      // keep plain error body
    }
    throw new GmailApiError(res.status, `Gmail API GET ${path} failed (${res.status}): ${detail}`);
  }

  const parsed = (text ? JSON.parse(text) : {}) as { size?: unknown; data?: unknown };
  if (typeof parsed.size === 'number' && parsed.size > maxBytes) {
    throw new Error(formatAttachmentTooLargeError(params.name, parsed.size, maxBytes));
  }
  if (typeof parsed.data !== 'string') {
    throw new GmailApiError(res.status, `Gmail attachment response for "${params.name}" is missing data.`);
  }

  const bytes = Buffer.from(parsed.data, 'base64url');
  if (bytes.length > maxBytes) {
    throw new Error(formatAttachmentTooLargeError(params.name, bytes.length, maxBytes));
  }

  return {
    name: params.name,
    mimeType: params.contentType?.trim() || mimeTypeOf(params.name),
    size: bytes.length,
    base64: bytes.toString('base64'),
  };
}

export interface GmailTokenSource {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  getAccessToken?: () => Promise<string>;
  onTokenRefreshed?: (next: { accessToken: string; refreshToken?: string; expiresAt: string }) => void;
  now?: () => number;
  skewMs?: number;
}

export interface FetchAccountGmailAttachmentParams {
  token: GmailTokenSource;
  gmailMessageId: string;
  attachmentIndex: number;
  attachmentId?: string;
  name: string;
  contentType?: string;
  maxBytes?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

async function resolveGmailAccessToken(
  token: GmailTokenSource,
  fetchImpl: typeof fetch,
): Promise<string> {
  if (token.getAccessToken) {
    return await token.getAccessToken();
  }
  const now = token.now ?? (() => Date.now());
  const skewMs = token.skewMs ?? 60_000;
  const expiresMs = token.expiresAt ? Date.parse(token.expiresAt) : NaN;
  const isFresh =
    Boolean(token.accessToken) &&
    (Number.isNaN(expiresMs) || expiresMs - skewMs > now());

  if (isFresh && token.accessToken) {
    return token.accessToken;
  }
  if (!token.refreshToken || !token.clientId) {
    if (token.accessToken) return token.accessToken;
    throw new Error('Gmail account is not connected or missing OAuth credentials.');
  }

  const refreshed = await refreshGmailToken({
    clientId: token.clientId,
    clientSecret: token.clientSecret,
    refreshToken: token.refreshToken,
    tokenUrl: token.tokenUrl,
    fetchImpl,
  });
  const nextExpiresAt = new Date(now() + Math.max(0, refreshed.expiresIn) * 1000).toISOString();
  token.onTokenRefreshed?.({
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken ?? token.refreshToken,
    expiresAt: nextExpiresAt,
  });
  return refreshed.accessToken;
}

/**
 * Resolves/refreshes the Gmail account OAuth access token and fetches the requested attachment.
 * If a previously synced message lacks `attachmentId`, looks up the Gmail message payload once
 * to recover the attachmentId (or inline data) before fetching.
 */
export async function fetchAccountGmailAttachmentBytes(
  params: FetchAccountGmailAttachmentParams,
): Promise<LocalFileBytesResult> {
  const maxBytes = params.maxBytes ?? MAX_UPLOAD_FILE_BYTES;
  const baseUrl = (params.baseUrl ?? GMAIL_API_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = params.fetchImpl ?? fetch;
  const accessToken = await resolveGmailAccessToken(params.token, fetchImpl);

  if (params.attachmentId) {
    return fetchGmailAttachmentBytes({
      accessToken,
      gmailMessageId: params.gmailMessageId,
      attachmentId: params.attachmentId,
      name: params.name,
      contentType: params.contentType,
      maxBytes,
      baseUrl,
      fetchImpl,
    });
  }

  // Fallback for messages synced before attachmentId was recorded: look up message payload once.
  const msgPath = `/gmail/v1/users/me/messages/${encodeURIComponent(params.gmailMessageId)}?format=full`;
  const res = await fetchImpl(`${baseUrl}${msgPath}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GmailApiError(res.status, `Gmail API GET ${msgPath} failed (${res.status}): ${text || res.statusText}`);
  }
  const rawMsg = (text ? JSON.parse(text) : {}) as GmailMessageResource;
  const { attachments } = extractBodyAndAttachmentsDetailed(rawMsg.payload);
  const found =
    attachments[params.attachmentIndex] ??
    attachments.find((a) => a.meta.name.toLowerCase() === params.name.toLowerCase());
  if (!found) {
    throw new Error(`Attachment "${params.name}" was not found on Gmail message "${params.gmailMessageId}".`);
  }
  if (found.meta.attachmentId) {
    return fetchGmailAttachmentBytes({
      accessToken,
      gmailMessageId: params.gmailMessageId,
      attachmentId: found.meta.attachmentId,
      name: params.name || found.meta.name,
      contentType: params.contentType || found.meta.contentType,
      maxBytes,
      baseUrl,
      fetchImpl,
    });
  }
  if (found.inlineData) {
    const bytes = Buffer.from(found.inlineData, 'base64url');
    if (bytes.length > maxBytes) {
      throw new Error(formatAttachmentTooLargeError(params.name, bytes.length, maxBytes));
    }
    return {
      name: params.name || found.meta.name,
      mimeType: params.contentType?.trim() || found.meta.contentType || mimeTypeOf(params.name),
      size: bytes.length,
      base64: bytes.toString('base64'),
    };
  }
  throw new Error(`Gmail attachment "${params.name}" has no downloadable data.`);
}

function parseIsoDate(headerDate: string, internalDate?: string): string {
  if (headerDate) {
    const parsed = Date.parse(headerDate);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  if (internalDate && /^\d+$/.test(internalDate)) {
    const ms = Number(internalDate);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

function maxHistoryId(a: string, b: string | number | undefined): string {
  if (b === undefined || b === null) return a;
  const next = String(b).trim();
  if (!next) return a;
  if (!a) return next;
  if (/^\d+$/.test(a) && /^\d+$/.test(next)) {
    return BigInt(next) > BigInt(a) ? next : a;
  }
  return next;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function formatMessageIdHeader(raw: string): string {
  const clean = sanitizeHeaderValue(raw);
  if (!clean) return '';
  return clean.startsWith('<') && clean.endsWith('>') ? clean : `<${clean}>`;
}

function buildRawRfc2822(opts: {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  inReplyTo?: string;
  bodyText: string;
}): string {
  const lines = [
    `From: ${sanitizeHeaderValue(opts.from)}`,
    `To: ${opts.to.map(sanitizeHeaderValue).join(', ')}`,
  ];
  if (opts.cc && opts.cc.length > 0) {
    lines.push(`Cc: ${opts.cc.map(sanitizeHeaderValue).join(', ')}`);
  }
  lines.push(`Subject: ${sanitizeHeaderValue(opts.subject)}`);
  if (opts.inReplyTo && opts.inReplyTo.trim()) {
    const formatted = formatMessageIdHeader(opts.inReplyTo);
    lines.push(`In-Reply-To: ${formatted}`);
    lines.push(`References: ${formatted}`);
  }
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${opts.bodyText}`, 'utf8').toString('base64url');
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function createGmailProvider(opts: GmailProviderOptions): MailProvider {
  const baseUrl = (opts.baseUrl ?? GMAIL_API_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ownEmail = opts.email.trim().toLowerCase();

  async function gmailJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await opts.accessToken();
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    if (init.body && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    const res = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    const text = await res.text();
    if (!res.ok) {
      let detail = text || `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } | string };
        if (typeof parsed.error === 'string') detail = parsed.error;
        else if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // keep plain error body
      }
      throw new GmailApiError(res.status, `Gmail API ${init.method ?? 'GET'} ${path} failed (${res.status}): ${detail}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  function parseGmailMessage(raw: GmailMessageResource): {
    message: SyncedMailMessage;
    subject: string;
  } {
    const headers = raw.payload?.headers;
    const rawRfcMessageId = headerLookup(headers, 'message-id');
    const rfcMessageId = rawRfcMessageId || `${raw.id}@gmail.local`;
    const labels = raw.labelIds ?? [];
    const listUnsubscribe = resolveBulkUnsubscribeMarker({
      listUnsubscribe: headerLookup(headers, 'list-unsubscribe'),
      precedence: headerLookup(headers, 'precedence'),
      autoSubmitted: headerLookup(headers, 'auto-submitted'),
      gmailLabels: labels,
    });
    const fromAddr = headerLookup(headers, 'from');
    const toAddrs = splitAddressList(headerLookup(headers, 'to'));
    const ccAddrs = splitAddressList(headerLookup(headers, 'cc'));
    const subject = headerLookup(headers, 'subject');
    const date = parseIsoDate(headerLookup(headers, 'date'), raw.internalDate);

    const direction: MailDirection =
      labels.includes('SENT') || (ownEmail.length > 0 && extractEmailAddress(fromAddr) === ownEmail)
        ? 'outbound'
        : 'inbound';

    const { bodyText, bodyHtml, attachments } = extractBodyAndAttachments(raw.payload);
    const snippet =
      raw.snippet && raw.snippet.trim().length > 0
        ? raw.snippet.trim()
        : bodyText.replace(/\s+/g, ' ').trim().slice(0, 160);

    return {
      subject,
      message: {
        messageId: raw.id,
        sourceRef: emailSourceRef(rfcMessageId),
        threadId: raw.threadId,
        fromAddr,
        toAddrs,
        ccAddrs,
        date,
        direction,
        snippet,
        bodyText,
        bodyHtml,
        attachments,
        rfcMessageId: rawRfcMessageId || null,
        listUnsubscribe,
      },
    };
  }

  async function fetchMessagesAndBuildResult(
    messageIds: string[],
    initialCursor: string,
    onProgress?: (event: MailSyncProgressEvent) => void,
  ): Promise<MailSyncResult> {
    const uniqueIds = [...new Set(messageIds)];
    const total = uniqueIds.length;
    let processed = 0;
    if (total > 0) {
      onProgress?.({ phase: 'downloading', folder: 'Gmail', processed: 0, total });
    }
    const fetched = await mapConcurrent(uniqueIds, 10, async (id) => {
      try {
        return await gmailJson<GmailMessageResource>(
          `/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`,
        );
      } catch (err) {
        if (err instanceof GmailApiError && err.status === 404) return null;
        throw err;
      } finally {
        processed++;
        onProgress?.({ phase: 'downloading', folder: 'Gmail', processed, total });
      }
    });

    let nextCursor = initialCursor;
    const messages: SyncedMailMessage[] = [];
    const threadMap = new Map<string, SyncedMailThread>();

    for (const raw of fetched) {
      if (!raw) continue;
      nextCursor = maxHistoryId(nextCursor, raw.historyId);
      const { message, subject } = parseGmailMessage(raw);
      messages.push(message);

      const existing = threadMap.get(message.threadId);
      if (!existing) {
        threadMap.set(message.threadId, {
          threadId: message.threadId,
          subject,
          lastDate: message.date,
        });
      } else {
        if (!existing.subject && subject) existing.subject = subject;
        if (message.date > existing.lastDate) existing.lastDate = message.date;
      }
    }

    messages.sort((a, b) => a.date.localeCompare(b.date) || a.messageId.localeCompare(b.messageId));
    const threads = [...threadMap.values()].sort(
      (a, b) => b.lastDate.localeCompare(a.lastDate) || a.threadId.localeCompare(b.threadId),
    );
    return { nextCursor, threads, messages };
  }

  async function fullSync(
    onProgress?: (event: MailSyncProgressEvent) => void,
  ): Promise<MailSyncResult> {
    const profile = await gmailJson<{ historyId?: string | number }>('/gmail/v1/users/me/profile');
    const profileHistoryId = profile.historyId !== undefined ? String(profile.historyId) : '0';

    onProgress?.({ phase: 'scanning', folder: 'Gmail', processed: 0, total: 0 });
    const messageIds: string[] = [];
    let pageToken: string | undefined;
    do {
      const qs = new URLSearchParams();
      if (opts.maxResults) qs.set('maxResults', String(opts.maxResults));
      if (pageToken) qs.set('pageToken', pageToken);
      const query = qs.toString();
      const page = await gmailJson<{
        messages?: Array<{ id: string }>;
        nextPageToken?: string;
      }>(`/gmail/v1/users/me/messages${query ? `?${query}` : ''}`);
      for (const item of page.messages ?? []) {
        if (item.id) messageIds.push(item.id);
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    return fetchMessagesAndBuildResult(messageIds, profileHistoryId, onProgress);
  }

  return {
    kind: 'gmail',

    async syncChanges(
      cursor: string | null,
      onProgress?: (event: MailSyncProgressEvent) => void,
    ): Promise<MailSyncResult> {
      onProgress?.({ phase: 'connecting', folder: 'Gmail', processed: 0, total: 0 });
      if (!cursor) {
        return fullSync(onProgress);
      }

      onProgress?.({ phase: 'scanning', folder: 'Gmail', processed: 0, total: 0 });
      const addedIds: string[] = [];
      let latestHistoryId = cursor;
      let pageToken: string | undefined;

      try {
        do {
          const qs = new URLSearchParams({
            startHistoryId: cursor,
            historyTypes: 'messageAdded',
          });
          if (pageToken) qs.set('pageToken', pageToken);
          const page = await gmailJson<{
            history?: Array<{
              messagesAdded?: Array<{ message?: { id?: string } }>;
              messages?: Array<{ id?: string }>;
            }>;
            historyId?: string | number;
            nextPageToken?: string;
          }>(`/gmail/v1/users/me/history?${qs.toString()}`);

          latestHistoryId = maxHistoryId(latestHistoryId, page.historyId);
          for (const entry of page.history ?? []) {
            if (Array.isArray(entry.messagesAdded)) {
              for (const added of entry.messagesAdded) {
                if (added.message?.id) addedIds.push(added.message.id);
              }
            } else if (Array.isArray(entry.messages)) {
              for (const msg of entry.messages) {
                if (msg.id) addedIds.push(msg.id);
              }
            }
          }
          pageToken = page.nextPageToken;
        } while (pageToken);
      } catch (err) {
        if (err instanceof GmailApiError && err.status === 404) {
          return fullSync(onProgress);
        }
        throw err;
      }

      if (addedIds.length === 0) {
        return { nextCursor: latestHistoryId, threads: [], messages: [] };
      }

      return fetchMessagesAndBuildResult(addedIds, latestHistoryId, onProgress);
    },

    async sendReply(input: SendReplyInput): Promise<{ messageId: string; threadId: string }> {
      const raw = buildRawRfc2822({
        from: opts.email,
        to: input.to,
        cc: input.cc,
        subject: input.subject,
        inReplyTo: input.inReplyTo,
        bodyText: input.bodyText,
      });
      const res = await gmailJson<{ id: string; threadId?: string }>('/gmail/v1/users/me/messages/send', {
        method: 'POST',
        body: JSON.stringify({ raw, threadId: input.threadId }),
      });
      return {
        messageId: String(res.id),
        threadId: String(res.threadId ?? input.threadId),
      };
    },

    async createDraft(input: CreateDraftInput): Promise<{ draftId: string; threadId?: string }> {
      const raw = buildRawRfc2822({
        from: opts.email,
        to: input.to,
        cc: input.cc,
        subject: input.subject,
        inReplyTo: input.inReplyTo,
        bodyText: input.bodyText,
      });
      const res = await gmailJson<{ id: string; message?: { threadId?: string } }>('/gmail/v1/users/me/drafts', {
        method: 'POST',
        body: JSON.stringify({
          message: {
            raw,
            ...(input.threadId ? { threadId: input.threadId } : {}),
          },
        }),
      });
      const threadId = res.message?.threadId ?? input.threadId;
      return {
        draftId: String(res.id),
        ...(threadId ? { threadId: String(threadId) } : {}),
      };
    },
  };
}
