// Tests personal Gmail OAuth + API provider (desktop/src/mail/gmail.ts),
// incremental local SQLite sync (desktop/src/mail/sync.ts),
// triage validation & cloud source.ref dedupe (desktop/src/mail/triage.ts),
// and local mail/triage MCP tools (desktop/src/mail/tools.ts) over a live 127.0.0.1 MCP server.
// Run with `node scripts/agent-test.mjs scripts/mail-triage.test.ts`.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { AgentContext } from '../src/agent/sdk';
import { createSkillGate } from '../src/agent/skill-gate';
import type { Db } from '../src/data';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { allBases } from '../src/plugins/installed';
import type { TasksDb } from '../src/plugins/tasks/types';
import { seed } from '../src/seed';
import { openLocalDb, type LocalDb } from '../desktop/src/db';
import { ensureLocalToken, startLocalMcpServer } from '../desktop/src/mcp';
import {
  emailSourceRef,
  normalizeMessageId,
  type MailSyncProgressEvent,
} from '../desktop/src/mail/provider';
import {
  buildGmailAuthUrl,
  createGmailProvider,
  exchangeGmailCode,
  GMAIL_SCOPES,
  pkceChallenge,
  refreshGmailToken,
} from '../desktop/src/mail/gmail';
import { syncMailAccount } from '../desktop/src/mail/sync';
import {
  collectRecordContactEmails,
  extractEmailAddresses,
  findCandidateThreadsForRecord,
  matchThreadParticipants,
} from '../desktop/src/mail/candidates';
import { proposeTriageItem, whyNotTriageProposal } from '../desktop/src/mail/triage';
import { localMailTools } from '../desktop/src/mail/tools';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

const USER = { email: 'dana@example.com', name: 'Dana Cole' };

function makeSampleStore(): { db: TasksDb } {
  const sample = seed() as TasksDb;
  return {
    db: {
      ...sample,
      team: sample.team.map((t, i) => (i === 0 ? { ...t, email: USER.email } : t)),
    },
  };
}

function makeLoadContext(store: { db: Db }): () => Promise<AgentContext> {
  return async () => ({
    db: store.db,
    plugins: activeOf(allBases(PLUGIN_BASES, store.db), normalizeChoices(store.db.plugins)),
    company: { id: 'c1', name: store.db.companyName },
    user: USER,
    save: async (next) => {
      store.db = next;
    },
    rpc: async () => null as never,
    history: async () => [],
    hasPdf: false,
    pdf: async () => {
      throw new Error('No PDF server in this test.');
    },
    templates: async () => {
      throw new Error('No PDF server in this test.');
    },
  });
}

const textOf = (r: { content?: unknown }) => ((r.content as { text: string }[])[0]?.text ?? '');

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  return {
    isError: !!r.isError,
    error: r.isError ? textOf(r) : '',
    data: r.isError ? null : JSON.parse(textOf(r)),
  };
}

async function connectHttp(url: string, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: 'mail-triage-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

interface FakeGmailMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  historyId: string;
  internalDate: string;
  payload: {
    mimeType: string;
    headers: Array<{ name: string; value: string }>;
    body?: { data?: string; size?: number };
    parts?: Array<{
      mimeType: string;
      filename?: string;
      headers?: Array<{ name: string; value: string }>;
      body?: { data?: string; size?: number; attachmentId?: string };
    }>;
  };
}

function encodeB64Url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function makeFakeGmailMessage(opts: {
  id: string;
  threadId: string;
  rfcMessageId: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string;
  bodyText: string;
  bodyHtml?: string;
  snippet?: string;
  labelIds?: string[];
  historyId: string;
  listUnsubscribe?: string;
  precedence?: string;
  autoSubmitted?: string;
  attachments?: Array<{ name: string; contentType: string; size: number }>;
}): FakeGmailMessage {
  const headers = [
    { name: 'Message-ID', value: opts.rfcMessageId },
    { name: 'From', value: opts.from },
    { name: 'To', value: opts.to },
    ...(opts.cc ? [{ name: 'Cc', value: opts.cc }] : []),
    ...(opts.listUnsubscribe ? [{ name: 'List-Unsubscribe', value: opts.listUnsubscribe }] : []),
    ...(opts.precedence ? [{ name: 'Precedence', value: opts.precedence }] : []),
    ...(opts.autoSubmitted ? [{ name: 'Auto-Submitted', value: opts.autoSubmitted }] : []),
    { name: 'Subject', value: opts.subject },
    { name: 'Date', value: opts.date },
  ];
  const parts: FakeGmailMessage['payload']['parts'] = [
    {
      mimeType: 'text/plain',
      body: { data: encodeB64Url(opts.bodyText), size: Buffer.byteLength(opts.bodyText, 'utf8') },
    },
    ...(opts.bodyHtml
      ? [
          {
            mimeType: 'text/html',
            body: { data: encodeB64Url(opts.bodyHtml), size: Buffer.byteLength(opts.bodyHtml, 'utf8') },
          },
        ]
      : []),
    ...(opts.attachments ?? []).map((att, idx) => ({
      mimeType: att.contentType,
      filename: att.name,
      body: { attachmentId: `att-${opts.id}-${idx}`, size: att.size },
    })),
  ];
  return {
    id: opts.id,
    threadId: opts.threadId,
    labelIds: opts.labelIds ?? ['INBOX'],
    snippet: opts.snippet ?? opts.bodyText.slice(0, 120),
    historyId: opts.historyId,
    internalDate: String(Date.parse(opts.date)),
    payload: {
      mimeType: 'multipart/mixed',
      headers,
      parts,
    },
  };
}

async function readReqBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function writeJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

interface FakeGmailServer {
  baseUrl: string;
  tokenUrl: string;
  addMessage(msg: FakeGmailMessage): void;
  setMinValidHistoryId(id: number): void;
  sentRequests: Array<{ threadId?: string; raw: string; decoded: string }>;
  draftRequests: Array<{ threadId?: string; raw: string; decoded: string }>;
  tokenRequests: Array<Record<string, string>>;
  historyCalls: string[];
  listCalls: number;
  close(): Promise<void>;
}

async function startFakeGmailServer(expectedBearer: string): Promise<FakeGmailServer> {
  const messages = new Map<string, FakeGmailMessage>();
  const historyLog: Array<{ historyId: number; messageId: string }> = [];
  let currentHistoryId = 100;
  let minValidHistoryId = 1;
  const sentRequests: FakeGmailServer['sentRequests'] = [];
  const draftRequests: FakeGmailServer['draftRequests'] = [];
  const tokenRequests: FakeGmailServer['tokenRequests'] = [];
  const historyCalls: string[] = [];
  let listCalls = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readReqBody(req));
      const record = Object.fromEntries(form.entries());
      tokenRequests.push(record);
      if (record.grant_type === 'authorization_code') {
        writeJson(res, 200, {
          access_token: 'gmail-access-from-code',
          refresh_token: 'gmail-refresh-1',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: GMAIL_SCOPES.join(' '),
        });
        return;
      }
      if (record.grant_type === 'refresh_token') {
        writeJson(res, 200, {
          access_token: 'gmail-access-refreshed',
          expires_in: 3600,
          token_type: 'Bearer',
        });
        return;
      }
      writeJson(res, 400, { error: 'unsupported_grant_type' });
      return;
    }

    if (req.headers.authorization !== `Bearer ${expectedBearer}`) {
      writeJson(res, 401, { error: { message: 'Invalid Credentials' } });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/profile' && req.method === 'GET') {
      writeJson(res, 200, { emailAddress: USER.email, historyId: String(currentHistoryId) });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/messages' && req.method === 'GET') {
      listCalls++;
      const list = [...messages.values()].map((m) => ({ id: m.id, threadId: m.threadId }));
      writeJson(res, 200, { messages: list, resultSizeEstimate: list.length });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/history' && req.method === 'GET') {
      const start = Number(url.searchParams.get('startHistoryId') ?? '0');
      historyCalls.push(String(start));
      if (start < minValidHistoryId) {
        writeJson(res, 404, { error: { message: 'Start historyId expired' } });
        return;
      }
      const added = historyLog
        .filter((h) => h.historyId > start)
        .map((h) => ({
          id: String(h.historyId),
          messagesAdded: [{ message: { id: h.messageId } }],
        }));
      writeJson(res, 200, { history: added, historyId: String(currentHistoryId) });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/messages/send' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req)) as { raw: string; threadId?: string };
      const decoded = Buffer.from(body.raw, 'base64url').toString('utf8');
      sentRequests.push({ threadId: body.threadId, raw: body.raw, decoded });
      writeJson(res, 200, {
        id: `sent-${sentRequests.length}`,
        threadId: body.threadId ?? `thr-sent-${sentRequests.length}`,
      });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/drafts' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req)) as {
        message: { raw: string; threadId?: string };
      };
      const decoded = Buffer.from(body.message.raw, 'base64url').toString('utf8');
      draftRequests.push({ threadId: body.message.threadId, raw: body.message.raw, decoded });
      writeJson(res, 200, {
        id: `draft-${draftRequests.length}`,
        message: {
          id: `draft-msg-${draftRequests.length}`,
          threadId: body.message.threadId,
        },
      });
      return;
    }

    const msgMatch = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/.exec(url.pathname);
    if (msgMatch && req.method === 'GET') {
      const id = decodeURIComponent(msgMatch[1]);
      const msg = messages.get(id);
      if (!msg) {
        writeJson(res, 404, { error: { message: 'Message not found' } });
        return;
      }
      writeJson(res, 200, msg);
      return;
    }

    writeJson(res, 404, { error: { message: `Unhandled fake Gmail route ${req.method} ${url.pathname}` } });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    tokenUrl: `${baseUrl}/oauth/token`,
    addMessage(msg: FakeGmailMessage) {
      messages.set(msg.id, msg);
      const hid = Number(msg.historyId);
      if (hid > currentHistoryId) currentHistoryId = hid;
      historyLog.push({ historyId: hid, messageId: msg.id });
    },
    setMinValidHistoryId(id: number) {
      minValidHistoryId = id;
    },
    sentRequests,
    draftRequests,
    tokenRequests,
    historyCalls,
    get listCalls() {
      return listCalls;
    },
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
        server.closeAllConnections?.();
      }),
  };
}

const tempDir = mkdtempSync(join(tmpdir(), 'buildtrack-mail-triage-test-'));

try {
  // ── 1. Message-ID normalization & deterministic cross-machine sourceRef ───────────────────
  {
    const n1 = normalizeMessageId('<ABC@mail.com>');
    const n2 = normalizeMessageId('  abc@mail.com  ');
    const n3 = normalizeMessageId('<<ABC@MAIL.COM>>');
    check(
      n1 === 'abc@mail.com' && n2 === 'abc@mail.com' && n3 === 'abc@mail.com',
      'normalizeMessageId strips angle brackets, trims whitespace, and lowercases',
    );

    const ref1 = emailSourceRef('<ABC@mail.com>');
    const ref2 = emailSourceRef('abc@mail.com');
    const ref3 = emailSourceRef('<OTHER@mail.com>');
    check(
      /^msg:[0-9a-f]{24}$/.test(ref1) && ref1 === ref2 && ref1 !== ref3,
      'emailSourceRef produces deterministic msg:<24-char sha256> identical across angle-bracket and case variants',
    );

    let threwOnEmpty = false;
    try {
      emailSourceRef('  <>  ');
    } catch {
      threwOnEmpty = true;
    }
    check(threwOnEmpty, 'emailSourceRef refuses empty Message-ID');
  }

  // ── 2. OAuth PKCE helpers + live fake Gmail HTTP server sync/send/draft ───────────────────
  const fakeGmail = await startFakeGmailServer('test-gmail-token');
  const localDbPath = join(tempDir, 'mail-sync', 'local.db');
  const localDb = openLocalDb(localDbPath);

  try {
    // OAuth URL + token exchange + token refresh
    const challenge = pkceChallenge('verifier-1234567890');
    const authUrl = new URL(
      buildGmailAuthUrl({
        clientId: 'desktop-client-id',
        redirectUri: 'http://127.0.0.1:43129/oauth/callback',
        codeChallenge: challenge,
        state: 'state-xyz',
        loginHint: USER.email,
      }),
    );
    const scopeSet = new Set((authUrl.searchParams.get('scope') ?? '').split(' '));
    check(
      authUrl.origin === 'https://accounts.google.com' &&
        authUrl.pathname === '/o/oauth2/v2/auth' &&
        authUrl.searchParams.get('code_challenge') === challenge &&
        authUrl.searchParams.get('code_challenge_method') === 'S256' &&
        scopeSet.has('https://www.googleapis.com/auth/gmail.readonly') &&
        scopeSet.has('https://www.googleapis.com/auth/gmail.compose') &&
        scopeSet.has('https://www.googleapis.com/auth/gmail.send'),
      'buildGmailAuthUrl targets Google OAuth2 with PKCE S256 and readonly/compose/send scopes',
    );

    const exchanged = await exchangeGmailCode({
      clientId: 'desktop-client-id',
      code: 'auth-code-1',
      codeVerifier: 'verifier-1234567890',
      redirectUri: 'http://127.0.0.1:43129/oauth/callback',
      tokenUrl: fakeGmail.tokenUrl,
    });
    const refreshed = await refreshGmailToken({
      clientId: 'desktop-client-id',
      refreshToken: exchanged.refreshToken ?? '',
      tokenUrl: fakeGmail.tokenUrl,
    });
    check(
      exchanged.accessToken === 'gmail-access-from-code' &&
        exchanged.refreshToken === 'gmail-refresh-1' &&
        refreshed.accessToken === 'gmail-access-refreshed' &&
        fakeGmail.tokenRequests[0].code_verifier === 'verifier-1234567890',
      'exchangeGmailCode and refreshGmailToken round-trip against tokenUrl',
    );

    const provider = createGmailProvider({
      email: USER.email,
      accessToken: async () => 'test-gmail-token',
      baseUrl: fakeGmail.baseUrl,
    });
    const account = { id: 'acct-dana', email: USER.email };

    // Initial messages in fake Gmail
    const longBody = `Hi Dana,\n\nWe need confirmation on the window flashing delivery for 2243 Lincoln Way.\n${'Detail line about flashing trim and inspection timing.\n'.repeat(120)}`;
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-1',
        threadId: 'thr-flashing',
        rfcMessageId: '<FLASHING-001@Supplier.Example>',
        from: 'Ana Mendes <ana@supplier.example>',
        to: 'Dana Cole <dana@example.com>',
        cc: 'Teammate <alex@example.com>',
        subject: '2243 Lincoln Way window flashing',
        date: '2026-11-28T16:10:00.000Z',
        bodyText: longBody,
        bodyHtml: '<div><p>Hi Dana,</p><p>We need confirmation on the <strong>window flashing</strong> delivery.</p></div>',
        snippet: 'We need confirmation on the window flashing delivery',
        historyId: '101',
        attachments: [{ name: 'flashing-spec.pdf', contentType: 'application/pdf', size: 84210 }],
      }),
    );
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-2',
        threadId: 'thr-permit',
        rfcMessageId: '<PERMIT-002@City.Gov>',
        from: 'City Permits <permits@city.gov>',
        to: 'dana@example.com',
        subject: 'Permit 2026-884 inspection scheduled',
        date: '2026-11-28T18:00:00.000Z',
        bodyText: 'Rough framing inspection is confirmed for Thursday at 9:00 AM.',
        historyId: '102',
      }),
    );

    // Initial full sync
    const gmailProgressEvents: MailSyncProgressEvent[] = [];
    const sync1 = await syncMailAccount(localDb, provider, account, (ev) =>
      gmailProgressEvents.push(ev),
    );
    const savedMsg1 = localDb.getMessage('gm-1');
    const savedMsg2 = localDb.getMessage('gm-2');
    check(
      sync1.messagesSynced === 2 &&
        sync1.threadsSynced === 2 &&
        sync1.cursor === '102' &&
        localDb.listAccounts()[0]?.syncCursor === '102' &&
        savedMsg1?.direction === 'inbound' &&
        savedMsg1.sourceRef === emailSourceRef('flashing-001@supplier.example') &&
        savedMsg1.bodyHtml ===
          '<div><p>Hi Dana,</p><p>We need confirmation on the <strong>window flashing</strong> delivery.</p></div>' &&
        savedMsg2?.bodyHtml === null &&
        savedMsg1.attachments.length === 1 &&
        savedMsg1.attachments[0].name === 'flashing-spec.pdf' &&
        savedMsg1.attachments[0].size === 84210,
      'initial sync pulls messages.list, decodes base64url body/HTML & attachments, computes canonical sourceRef, and saves cursor',
    );
    const gmailDownloads = gmailProgressEvents.filter((e) => e.phase === 'downloading');
    const gmailSaving = gmailProgressEvents[gmailProgressEvents.length - 1];
    check(
      gmailProgressEvents[0]?.phase === 'connecting' &&
        gmailProgressEvents[0].folder === 'Gmail' &&
        gmailProgressEvents.some((e) => e.phase === 'scanning' && e.folder === 'Gmail') &&
        gmailDownloads.length === 3 &&
        gmailDownloads[0].processed === 0 &&
        gmailDownloads[0].total === 2 &&
        gmailDownloads[1].processed === 1 &&
        gmailDownloads[2].processed === 2 &&
        gmailDownloads[2].total === 2 &&
        gmailSaving?.phase === 'saving' &&
        gmailSaving.processed === 2 &&
        gmailSaving.total === 2,
      'Gmail syncChanges + syncMailAccount emit connecting -> scanning -> downloading (0..N/N) -> saving progress events',
    );

    // Link one thread and ignore another to verify re-sync preserves user links/flags
    const thrFlashing = localDb.listThreads().find((t) => t.threadId === 'thr-flashing')!;
    localDb.upsertThread({
      ...thrFlashing,
      linkedProjectId: 'p1',
      linkedJobId: 'j6',
      ignored: false,
    });

    // Incremental sync picks up an outbound reply sent from regular Gmail (SENT label + own email)
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-3',
        threadId: 'thr-flashing',
        rfcMessageId: '<FLASHING-REPLY-003@Example.Com>',
        from: 'Dana Cole <dana@example.com>',
        to: 'Ana Mendes <ana@supplier.example>',
        subject: 'Re: 2243 Lincoln Way window flashing',
        date: '2026-11-29T09:15:00.000Z',
        bodyText: 'Approved for Tuesday morning drop-off at the side driveway.',
        labelIds: ['SENT'],
        historyId: '105',
      }),
    );
    const listCallsBeforeInc = fakeGmail.listCalls;
    const sync2 = await syncMailAccount(localDb, provider, account);
    const savedReply = localDb.getMessage('gm-3');
    const thrAfterInc = localDb.listThreads({ includeIgnored: true }).find((t) => t.threadId === 'thr-flashing')!;
    check(
      sync2.messagesSynced === 1 &&
        sync2.cursor === '105' &&
        fakeGmail.listCalls === listCallsBeforeInc &&
        fakeGmail.historyCalls.includes('102') &&
        savedReply?.direction === 'outbound' &&
        thrAfterInc.linkedProjectId === 'p1' &&
        thrAfterInc.linkedJobId === 'j6' &&
        thrAfterInc.lastDate === '2026-11-29T09:15:00.000Z',
      'incremental history.list sync detects outbound Gmail reply (SENT) and preserves existing thread links',
    );

    // Expired 404 cursor falls back cleanly to full list sync
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-4',
        threadId: 'thr-newsletter',
        rfcMessageId: '<NEWS-004@Promo.Example>',
        from: 'Promo <news@promo.example>',
        to: 'dana@example.com',
        subject: 'Weekly tool deals',
        date: '2026-11-29T10:00:00.000Z',
        bodyText: 'Save 20% on laser levels this week.',
        historyId: '200',
      }),
    );
    fakeGmail.setMinValidHistoryId(150); // cursor 105 is now expired -> 404
    const listCallsBeforeFallback = fakeGmail.listCalls;
    const sync3 = await syncMailAccount(localDb, provider, account);
    check(
      fakeGmail.listCalls === listCallsBeforeFallback + 1 &&
        sync3.cursor === '200' &&
        localDb.getMessage('gm-4') !== null &&
        localDb.listThreads({ includeIgnored: true }).find((t) => t.threadId === 'thr-flashing')?.linkedProjectId === 'p1',
      'expired 404 historyId falls back cleanly to full sync while preserving thread links',
    );

    // Mark newsletter thread as ignored so mail_unfiled excludes it
    const thrNews = localDb.listThreads({ includeIgnored: true }).find((t) => t.threadId === 'thr-newsletter')!;
    localDb.upsertThread({ ...thrNews, ignored: true });

    // Crash/retry idempotency: fail midway through upsertMessage -> cursor stays at 200 -> retry converges
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-5',
        threadId: 'thr-cabinet',
        rfcMessageId: '<CABINET-005@Millwork.Example>',
        from: 'Sam Millwork <sam@millwork.example>',
        to: 'dana@example.com',
        cc: 'alex@example.com',
        subject: 'Kitchen island cabinet shop drawings',
        date: '2026-11-29T14:00:00.000Z',
        bodyText: 'Shop drawings are ready. Please confirm island overhang dimension by Wednesday.',
        historyId: '205',
      }),
    );
    fakeGmail.addMessage(
      makeFakeGmailMessage({
        id: 'gm-6',
        threadId: 'thr-cabinet',
        rfcMessageId: '<CABINET-006@Millwork.Example>',
        from: 'Sam Millwork <sam@millwork.example>',
        to: 'dana@example.com',
        subject: 'Re: Kitchen island cabinet shop drawings',
        date: '2026-11-29T14:30:00.000Z',
        bodyText: 'Also attached revised pull hardware list.',
        historyId: '206',
      }),
    );
    let failOnSecondWrite = 0;
    const crashingDb: LocalDb = {
      ...localDb,
      upsertMessage(msg) {
        failOnSecondWrite++;
        if (failOnSecondWrite === 2) {
          throw new Error('Simulated crash during message write');
        }
        localDb.upsertMessage(msg);
      },
    };
    let crashed = false;
    try {
      await syncMailAccount(crashingDb, provider, account);
    } catch {
      crashed = true;
    }
    const cursorAfterCrash = localDb.listAccounts().find((a) => a.id === account.id)?.syncCursor;
    const retrySync = await syncMailAccount(localDb, provider, account);
    const cursorAfterRetry = localDb.listAccounts().find((a) => a.id === account.id)?.syncCursor;
    check(
      crashed &&
        cursorAfterCrash === '200' &&
        retrySync.messagesSynced === 2 &&
        cursorAfterRetry === '206' &&
        localDb.listThreadMessages('thr-cabinet').length === 2,
      'crash midway through sync leaves syncCursor unchanged and retry converges idempotently without duplicates',
    );

    // sendReply and createDraft round-trip
    const sent = await provider.sendReply({
      threadId: 'thr-flashing',
      to: ['ana@supplier.example'],
      cc: ['alex@example.com'],
      subject: 'Re: 2243 Lincoln Way window flashing',
      inReplyTo: 'flashing-001@supplier.example',
      bodyText: 'Thanks Ana, see you Tuesday.',
    });
    const drafted = await provider.createDraft({
      threadId: 'thr-cabinet',
      to: ['sam@millwork.example'],
      subject: 'Re: Kitchen island cabinet shop drawings',
      inReplyTo: '<CABINET-005@Millwork.Example>',
      bodyText: 'Overhang is 12 inches per plan sheet A4.1.',
    });
    check(
      sent.messageId === 'sent-1' &&
        sent.threadId === 'thr-flashing' &&
        fakeGmail.sentRequests[0].decoded.includes('In-Reply-To: <flashing-001@supplier.example>') &&
        fakeGmail.sentRequests[0].decoded.includes('Thanks Ana, see you Tuesday.') &&
        drafted.draftId === 'draft-1' &&
        drafted.threadId === 'thr-cabinet' &&
        fakeGmail.draftRequests[0].decoded.includes('Overhang is 12 inches per plan sheet A4.1.'),
      'sendReply and createDraft encode RFC 2822 base64url payloads and round-trip threadId/ids',
    );

    // ── 3. Live 127.0.0.1 MCP server + SkillGate + localMailTools ───────────────────────────
    const store = makeSampleStore();
    const initialCloudNotesCount = store.db.notes.length;
    // Seed a cloud note already logged by a CC'd teammate for gm-2 (<PERMIT-002@City.Gov>)
    const teammateSourceRef = emailSourceRef('permit-002@city.gov');
    store.db = {
      ...store.db,
      notes: [
        ...store.db.notes,
        {
          id: 'n-teammate-1',
          about: [{ collection: 'projects', id: 'p1' }],
          kind: 'note',
          date: '2026-11-28',
          author: 'Alex Rivera',
          body: 'Rough framing inspection confirmed for Thursday at 9:00 AM.',
          source: { kind: 'email', ref: teammateSourceRef, label: 'Email from City Permits, Nov 28' },
          created: '2026-11-28T18:10:00',
          updated: '2026-11-28T18:10:00',
        },
      ],
    };
    const notesCountBeforeMcp = store.db.notes.length;

    const mcpToken = ensureLocalToken(join(tempDir, 'mcp-auth', 'token'));
    const sentCountBeforeMcp = fakeGmail.sentRequests.length;
    const draftCountBeforeMcp = fakeGmail.draftRequests.length;

    const mcpServer = await startLocalMcpServer({
      host: '127.0.0.1',
      port: 0,
      token: mcpToken,
      gate: createSkillGate(),
      loadContext: makeLoadContext(store),
      extraTools: () => localMailTools({ localDb, provider }),
    });

    try {
      const { client, transport } = await connectHttp(mcpServer.url, mcpToken);

      // Read-only mail tools succeed BEFORE reading any skills.
      // v2: mail_unfiled returns all non-ignored triageStatus='new' threads (including linked threads
      // that have not yet been marked triaged) with existingLinks and CRM candidate hints.
      const unfiled = await callTool(client, 'mail_unfiled', { limit: 10 });
      const unfiledThreads = (unfiled.data?.threads ?? []) as Array<{
        threadId: string;
        triageStatus: string;
        lastTriagedDate: string | null;
        existingLinks: Array<{ collection: string; recordId: string }>;
        matchedPeople: Array<{ id: string; name: string; email: string }>;
        matchedAccounts: Array<{ id: string; name: string }>;
        candidateJobs: Array<{ id: string; name: string; reason: string }>;
        candidateProjects: Array<{ id: string; name: string; reason: string }>;
      }>;
      const unfiledIds = unfiledThreads.map((t) => t.threadId);
      const unfiledFlashing = unfiledThreads.find((t) => t.threadId === 'thr-flashing');
      check(
        !unfiled.isError &&
          unfiledIds.includes('thr-permit') &&
          unfiledIds.includes('thr-cabinet') &&
          unfiledIds.includes('thr-flashing') &&
          !unfiledIds.includes('thr-newsletter') && // ignored
          unfiledFlashing?.triageStatus === 'new' &&
          unfiledFlashing.lastTriagedDate === null &&
          unfiledFlashing.existingLinks.some((l) => l.collection === 'projects' && l.recordId === 'p1') &&
          unfiledFlashing.existingLinks.some((l) => l.collection === 'jobs' && l.recordId === 'j6') &&
          Array.isArray(unfiledFlashing.matchedPeople) &&
          Array.isArray(unfiledFlashing.candidateJobs),
        'mail_unfiled succeeds before reading skills, returns triageStatus=new threads (including untriaged linked threads) with existingLinks and excludes ignored',
      );

      const threadView = await callTool(client, 'mail_thread', {
        threadId: 'thr-flashing',
        maxBodyChars: 200,
      });
      check(
        !threadView.isError &&
          threadView.data?.messages?.length === 2 &&
          threadView.data.messages[0].messageId === 'gm-1' &&
          threadView.data.messages[0].truncated === true &&
          threadView.data.messages[0].bodyText.length <= 220 &&
          threadView.data.messages[1].messageId === 'gm-3' &&
          threadView.data.messages[1].direction === 'outbound',
        'mail_thread returns chronological messages and clips oversized bodies cleanly',
      );

      const searchRes = await callTool(client, 'mail_search', {
        query: 'overhang',
        sender: 'millwork',
        direction: 'inbound',
        limit: 10,
      });
      check(
        !searchRes.isError &&
          searchRes.data?.count === 1 &&
          searchRes.data.messages[0].messageId === 'gm-5',
        'mail_search filters local.db messages by query, sender, and direction before reading skills',
      );

      const initialTriageList = await callTool(client, 'list_triage', { status: 'pending' });
      check(
        !initialTriageList.isError && initialTriageList.data?.count === 0,
        'list_triage succeeds before reading skills',
      );

      // propose_triage is hard-refused until triaging-email skill is read
      const blockedTriage = await callTool(client, 'propose_triage', {
        messageId: 'gm-5',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'Millwork requested island overhang dimension confirmation by Wednesday.' },
        rationale: 'Actionable supplier question on cabinet shop drawings.',
      });
      check(
        blockedTriage.isError &&
          blockedTriage.error.includes('triaging-email') &&
          blockedTriage.error.includes('read_skill') &&
          localDb.pendingTriageCount() === 0,
        'propose_triage is hard-refused until triaging-email skill is read',
      );

      // Unlock by reading triaging-email
      const readSkillRes = await callTool(client, 'read_skill', { name: 'triaging-email' });
      check(!readSkillRes.isError, 'read_skill({ name: "triaging-email" }) succeeds');

      // Grounded propose_triage succeeds and writes ONLY to local.db (never Supabase cloud db)
      const proposedNote = await callTool(client, 'propose_triage', {
        messageId: 'gm-5',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'Millwork requested island overhang dimension confirmation by Wednesday.' },
        rationale: 'Actionable supplier question on cabinet shop drawings.',
      });
      const serializedCloudDb = JSON.stringify(store.db);
      check(
        !proposedNote.isError &&
          proposedNote.data?.item?.status === 'pending' &&
          proposedNote.data.item.messageId === 'gm-5' &&
          proposedNote.data.item.sourceRef === emailSourceRef('cabinet-005@millwork.example') &&
          localDb.pendingTriageCount() === 1 &&
          store.db.notes.length === notesCountBeforeMcp &&
          !serializedCloudDb.includes('Detail line about flashing trim') &&
          !serializedCloudDb.includes('Please confirm island overhang dimension'),
        'grounded propose_triage inserts pending TriageItem into local.db while zero raw email bodies enter cloud db',
      );

      // Duplicate pending (messageId, kind) is refused
      const dupPending = await callTool(client, 'propose_triage', {
        messageId: 'gm-5',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'Duplicate note proposal for the same message.' },
        rationale: 'Duplicate check.',
      });
      check(
        dupPending.isError && dupPending.error.includes('already exists') && localDb.pendingTriageCount() === 1,
        'propose_triage refuses duplicate pending (messageId, kind)',
      );

      // Same message with a different kind (create_task) succeeds; missing name refused
      const badTask = await callTool(client, 'propose_triage', {
        messageId: 'gm-5',
        kind: 'create_task',
        target: { projectId: 'p1' },
        payload: { name: '   ' },
        rationale: 'Empty task name test.',
      });
      const goodTask = await callTool(client, 'propose_triage', {
        messageId: 'gm-5',
        kind: 'create_task',
        target: { projectId: 'p1' },
        payload: { name: 'Confirm island overhang dimension with Sam Millwork' },
        rationale: 'Due Wednesday per shop drawing email.',
      });
      check(
        badTask.isError && !goodTask.isError && localDb.pendingTriageCount() === 2,
        'propose_triage validates create_task payload.name and allows distinct kind on same message',
      );

      // Fabricated messageId is refused
      const fabricated = await callTool(client, 'propose_triage', {
        messageId: 'gm-fabricated-999',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'Hallucinated update.' },
        rationale: 'Fabricated message test.',
      });
      check(
        fabricated.isError && fabricated.error.includes('gm-fabricated-999'),
        'propose_triage refuses fabricated messageId',
      );

      // Raw email dump (> 1500 chars) is refused
      const rawDump = await callTool(client, 'propose_triage', {
        messageId: 'gm-6',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'X'.repeat(1501) },
        rationale: 'Raw body dump test.',
      });
      check(
        rawDump.isError && rawDump.error.includes('1500'),
        'propose_triage refuses log_note payload.body exceeding 1500 characters',
      );

      // CC-teammate dedupe: gm-2's sourceRef already exists in cloud store.db.notes
      const ccDup = await callTool(client, 'propose_triage', {
        messageId: 'gm-2',
        kind: 'log_note',
        target: { projectId: 'p1' },
        payload: { body: 'Rough framing inspection confirmed for Thursday at 9 AM.' },
        rationale: 'City permit confirmation.',
      });
      check(
        ccDup.isError &&
          ccDup.error.includes('n-teammate-1') &&
          whyNotTriageProposal(localDb, store.db, {
            messageId: 'gm-2',
            kind: 'log_note',
            payload: { body: 'Rough framing inspection confirmed.' },
          }).includes(teammateSourceRef),
        'propose_triage refuses CC-teammate duplicate already logged in cloud db.notes by sourceRef',
      );

      // draft_reply: refuses unknown threadId, creates Gmail draft (never sends!)
      const badDraft = await callTool(client, 'draft_reply', {
        threadId: 'thr-does-not-exist',
        to: ['sam@millwork.example'],
        subject: 'Re: Unknown',
        bodyText: 'Hello',
      });
      const okDraft = await callTool(client, 'draft_reply', {
        threadId: 'thr-cabinet',
        to: ['sam@millwork.example'],
        subject: 'Re: Kitchen island cabinet shop drawings',
        bodyText: 'Confirmed: 12-inch overhang per A4.1.',
      });
      check(
        badDraft.isError &&
          !okDraft.isError &&
          okDraft.data?.mode === 'gmail_draft' &&
          okDraft.data?.sent === false &&
          fakeGmail.draftRequests.length === draftCountBeforeMcp + 1 &&
          fakeGmail.sentRequests.length === sentCountBeforeMcp,
        'draft_reply validates threadId, creates Gmail draft, and never calls sendReply',
      );

      // draft_reply without provider queues a grounded triage proposal in local.db
      const offlineTools = localMailTools({ localDb });
      const offlineDraftTool = offlineTools.find((t) => t.name === 'draft_reply')!;
      const offlineCtx = await makeLoadContext(store)();
      const offlineDraftRes = (await offlineDraftTool.run(offlineCtx, {
        threadId: 'thr-flashing',
        to: ['ana@supplier.example'],
        subject: 'Re: 2243 Lincoln Way window flashing',
        bodyText: 'Confirmed for Tuesday 8am.',
      } as never)) as { mode: string; sent: boolean; item: { id: string; messageId: string } };
      check(
        offlineDraftRes.mode === 'triage_proposal' &&
          offlineDraftRes.sent === false &&
          offlineDraftRes.item.messageId === 'gm-3' &&
          store.db.notes.length === initialCloudNotesCount + 1,
        'draft_reply without provider queues a grounded local triage proposal without sending or touching cloud db',
      );

      // v2: rfcMessageId + listUnsubscribe extraction, ingest-time mail_rules (ignore & auto_link),
      // wake-up rule on triaged threads, and bucket/summary/update_waiting_on validation
      check(
        localDb.getMessage('gm-1')?.rfcMessageId === '<FLASHING-001@Supplier.Example>',
        'Gmail sync persists raw RFC Message-ID header on synced messages',
      );

      // Wake-up rule: mark thr-flashing triaged -> newer reply wakes it back up to triageStatus='new'
      const triagedFlashing = localDb.markThreadTriaged('thr-flashing');
      check(
        triagedFlashing.triageStatus === 'triaged' &&
          triagedFlashing.lastTriagedDate === '2026-11-29T09:15:00.000Z',
        'markThreadTriaged sets triageStatus=triaged and lastTriagedDate=lastDate on linked thread',
      );

      // Add an ingest-time ignore rule (list_unsubscribe) and an auto_link rule (sender_email)
      localDb.addMailRule({
        matchType: 'list_unsubscribe',
        matchValue: '*',
        action: 'ignore',
      });
      localDb.addMailRule({
        matchType: 'sender_email',
        matchValue: 'inspector@county.gov',
        action: 'auto_link',
        target: { collection: 'projects', recordId: 'p2' },
      });

      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-7',
          threadId: 'thr-flashing',
          rfcMessageId: '<FLASHING-007@Supplier.Example>',
          from: 'Ana Mendes <ana@supplier.example>',
          to: 'Dana Cole <dana@example.com>',
          subject: 'Re: 2243 Lincoln Way window flashing',
          date: '2026-11-30T08:00:00.000Z',
          bodyText: 'Truck will arrive at 8:15 AM Tuesday.',
          historyId: '210',
        }),
      );
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-8',
          threadId: 'thr-unsub-spam',
          rfcMessageId: '<SPAM-008@Digest.Example>',
          from: 'Digest <hello@digest.example>',
          to: 'dana@example.com',
          subject: 'Weekly construction digest',
          date: '2026-11-30T08:10:00.000Z',
          bodyText: 'Top stories this week...',
          listUnsubscribe: '<https://digest.example/unsubscribe>',
          historyId: '211',
        }),
      );
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-9',
          threadId: 'thr-autolink',
          rfcMessageId: '<INSP-009@County.Gov>',
          from: 'County Inspector <inspector@county.gov>',
          to: 'dana@example.com',
          subject: 'Electrical rough-in passed',
          date: '2026-11-30T08:20:00.000Z',
          bodyText: 'Electrical rough-in inspection signed off.',
          historyId: '212',
        }),
      );

      await syncMailAccount(localDb, provider, account);
      const wokeFlashing = localDb.getThread('thr-flashing')!;
      const spamThread = localDb.getThread('thr-unsub-spam')!;
      const autoLinkedThread = localDb.getThread('thr-autolink')!;
      const autoLinks = localDb.listThreadLinks('thr-autolink');
      check(
        wokeFlashing.triageStatus === 'new' &&
          wokeFlashing.linkedProjectId === 'p1' &&
          wokeFlashing.linkedJobId === 'j6' &&
          wokeFlashing.lastTriagedDate === '2026-11-29T09:15:00.000Z',
        'syncMailAccount wakes up triaged linked thread back to triageStatus=new when a newer reply arrives',
      );
      check(
        spamThread.ignored === true &&
          spamThread.triageStatus === 'ignored' &&
          localDb.getMessage('gm-8')?.listUnsubscribe === '<https://digest.example/unsubscribe>',
        'syncMailAccount applies list_unsubscribe ignore rule on ingest and persists listUnsubscribe header',
      );
      check(
        autoLinkedThread.ignored === false &&
          autoLinkedThread.linkedProjectId === 'p2' &&
          autoLinks.some((l) => l.collection === 'projects' && l.recordId === 'p2'),
        'syncMailAccount applies auto_link rule on ingest via mail_thread_links and mirrors linkedProjectId',
      );

      // Re-syncing without newer messages keeps a triaged thread in triaged state
      localDb.markThreadTriaged('thr-autolink');
      await syncMailAccount(localDb, provider, account);
      check(
        localDb.getThread('thr-autolink')?.triageStatus === 'triaged',
        'syncMailAccount preserves triageStatus=triaged when no newer message arrives',
      );

      // Gmail CATEGORY_PROMOTIONS + Precedence: bulk are caught by list_unsubscribe:*,
      // while a keep allowlist rule overrides ignore AND still allows auto_link
      localDb.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'buildertrend.example',
        action: 'keep',
      });
      localDb.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'buildertrend.example',
        action: 'auto_link',
        target: { collection: 'jobs', recordId: 'j6' },
      });
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-10-promo',
          threadId: 'thr-gmail-promo',
          rfcMessageId: '<PROMO-010@Shop.Example>',
          from: 'Tool Deals <deals@shop.example>',
          to: 'dana@example.com',
          subject: 'Flash sale on saws',
          date: '2026-11-30T08:30:00.000Z',
          bodyText: '20% off today only.',
          labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'],
          historyId: '213',
        }),
      );
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-11-kept-portal',
          threadId: 'thr-kept-portal',
          rfcMessageId: '<BT-011@Buildertrend.Example>',
          from: 'Buildertrend <notify@buildertrend.example>',
          to: 'dana@example.com',
          subject: 'Client approved tile selection',
          date: '2026-11-30T08:35:00.000Z',
          bodyText: 'Harper Household approved tile option B.',
          listUnsubscribe: '<https://buildertrend.example/unsub>',
          precedence: 'bulk',
          historyId: '214',
        }),
      );
      await syncMailAccount(localDb, provider, account);
      const promoThread = localDb.getThread('thr-gmail-promo')!;
      const keptPortalThread = localDb.getThread('thr-kept-portal')!;
      const keptPortalLinks = localDb.listThreadLinks('thr-kept-portal');
      check(
        promoThread.ignored === true &&
          promoThread.triageStatus === 'ignored' &&
          localDb.getMessage('gm-10-promo')?.listUnsubscribe === 'bulk:promotions' &&
          keptPortalThread.ignored === false &&
          keptPortalThread.triageStatus === 'new' &&
          keptPortalLinks.some((l) => l.collection === 'jobs' && l.recordId === 'j6'),
        'Gmail CATEGORY_PROMOTIONS is muted by list_unsubscribe:*, while keep overrides ignore and still runs auto_link',
      );

      // syncMailAccount auto-links BOTH incoming AND outgoing threads to/from an auto_link person (toAddrs & ccAddrs)
      localDb.addMailRule({
        matchType: 'sender_email',
        matchValue: 'richard@natoma.example',
        action: 'auto_link',
        target: { collection: 'jobs', recordId: 'j12' },
      });
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-12-richard-in',
          threadId: 'thr-richard-sync-in',
          rfcMessageId: '<NATOMA-012@Natoma.Example>',
          from: 'Richard <richard@natoma.example>',
          to: 'Dana Cole <dana@example.com>',
          subject: '538 Natoma tile sample drop-off',
          date: '2026-11-30T08:40:00.000Z',
          bodyText: 'Dropping off tile samples at 2pm.',
          historyId: '215',
        }),
      );
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-13-richard-out-to',
          threadId: 'thr-richard-sync-out-to',
          rfcMessageId: '<NATOMA-013@Example.Com>',
          from: 'Dana Cole <dana@example.com>',
          to: 'Richard <richard@natoma.example>',
          subject: '538 Natoma framing walkthrough',
          date: '2026-11-30T08:45:00.000Z',
          bodyText: 'Let us walk the site Friday at 10am.',
          labelIds: ['SENT'],
          historyId: '216',
        }),
      );
      fakeGmail.addMessage(
        makeFakeGmailMessage({
          id: 'gm-14-richard-out-cc',
          threadId: 'thr-richard-sync-out-cc',
          rfcMessageId: '<NATOMA-014@Example.Com>',
          from: 'Dana Cole <dana@example.com>',
          to: 'Alex <alex@example.com>',
          cc: 'Richard <richard@natoma.example>',
          subject: '538 Natoma structural sign-off',
          date: '2026-11-30T08:50:00.000Z',
          bodyText: 'Looping in Richard on structural sign-off.',
          labelIds: ['SENT'],
          historyId: '217',
        }),
      );
      await syncMailAccount(localDb, provider, account);
      check(
        localDb.getThread('thr-richard-sync-in')?.linkedJobId === 'j12' &&
          localDb.listThreadLinks('thr-richard-sync-in').some((l) => l.collection === 'jobs' && l.recordId === 'j12') &&
          localDb.getThread('thr-richard-sync-out-to')?.linkedJobId === 'j12' &&
          localDb.listThreadLinks('thr-richard-sync-out-to').some((l) => l.collection === 'jobs' && l.recordId === 'j12') &&
          localDb.getThread('thr-richard-sync-out-cc')?.linkedJobId === 'j12' &&
          localDb.listThreadLinks('thr-richard-sync-out-cc').some((l) => l.collection === 'jobs' && l.recordId === 'j12'),
        'syncMailAccount auto-links new incoming and outgoing (To and CC) threads to/from an auto_link person',
      );

      // proposeTriageItem validates bucket, summary (max 400 chars), and update_waiting_on target.projectId
      const badWaiting = whyNotTriageProposal(localDb, store.db, {
        messageId: 'gm-7',
        kind: 'update_waiting_on',
        target: {},
        payload: { waitingOn: { side: 'us', since: '2026-11-30', note: 'Confirm drop' } },
      });
      const badSummary = whyNotTriageProposal(localDb, store.db, {
        messageId: 'gm-7',
        kind: 'update_waiting_on',
        target: { projectId: 'p1' },
        payload: { clear: true },
        summary: 'S'.repeat(401),
      });
      const goodWaiting = proposeTriageItem(localDb, store.db, {
        proposedBy: USER.email,
        messageId: 'gm-7',
        kind: 'update_waiting_on',
        target: { projectId: 'p1' },
        payload: { clear: true },
        rationale: 'Supplier confirmed Tuesday 8:15 AM delivery, no longer waiting.',
        bucket: 'decision',
        summary: 'Flashing delivery confirmed for Tuesday 8:15 AM',
      });
      check(
        badWaiting.includes('target.projectId') &&
          badSummary.includes('400') &&
          goodWaiting.kind === 'update_waiting_on' &&
          goodWaiting.bucket === 'decision' &&
          goodWaiting.summary === 'Flashing delivery confirmed for Tuesday 8:15 AM' &&
          localDb.getThread('thr-flashing')?.triageStatus === 'queued',
        'proposeTriageItem validates update_waiting_on target.projectId, bucket, and summary and transitions thread to queued',
      );

      // ── 3b. PM-12: Pure CRM candidate matcher & new/upgraded local MCP tools ────────────────
      {
        // Pure helper: extractEmailAddresses
        const extracted = extractEmailAddresses([
          '"Mendes, Ana" <Sales@Example.Com>, dana@example.com',
          'Maya Harper <maya.harper@example.com>',
          'SALES@example.com',
          'not-an-email',
          '',
        ]);
        check(
          extracted.join(',') === 'sales@example.com,dana@example.com,maya.harper@example.com',
          'extractEmailAddresses parses quoted display names, comma lists, lowercases, and deduplicates',
        );

        // Pure helper: matchThreadParticipants excludes ownEmail even if ownEmail exists in people/accounts
        const dbWithOwnContact: TasksDb = {
          ...store.db,
          people: [
            ...store.db.people,
            {
              id: 'p-self',
              firstName: 'Dana',
              lastName: 'Cole',
              email: USER.email,
              phone: '',
              address: '',
              notes: '',
            },
          ],
        };
        const selfOnlyMatch = matchThreadParticipants(
          dbWithOwnContact,
          [`Dana Cole <${USER.email}>`],
          USER.email,
        );
        check(
          selfOnlyMatch.matchedPeople.length === 0 &&
            selfOnlyMatch.matchedAccounts.length === 0 &&
            selfOnlyMatch.candidateJobs.length === 0 &&
            selfOnlyMatch.candidateProjects.length === 0,
          'matchThreadParticipants excludes ownEmail so user never matches their own company/records',
        );

        // Matches Person -> Membership -> Account -> candidateJobs & candidateProjects
        const anaMatch = matchThreadParticipants(
          store.db,
          ['Ana Mendes <sales@example.com>', USER.email],
          USER.email,
        );
        const irisMatch = matchThreadParticipants(
          store.db,
          ['Iris Okafor <iris@example.com>', USER.email],
          USER.email,
        );
        check(
          anaMatch.matchedPeople.some((p) => p.id === 'p20' && p.accountId === 'v1') &&
            anaMatch.matchedAccounts.some((a) => a.id === 'v1' && a.name === 'Stoneworks Tile Co.') &&
            anaMatch.candidateJobs.some((j) => j.id === 'j12') &&
            anaMatch.candidateJobs.some((j) => j.id === 'j6') &&
            anaMatch.candidateProjects.some((p) => p.id === 'p1' && p.jobId === 'j6') &&
            irisMatch.matchedPeople.some((p) => p.id === 'p30' && p.accountId === 'a1') &&
            irisMatch.matchedAccounts.some((a) => a.id === 'a1' && a.name === 'Lumen Architecture') &&
            irisMatch.candidateJobs.some((j) => j.id === 'j12'),
          'matchThreadParticipants resolves people -> memberships -> accounts -> candidate jobs and projects',
        );

        // collectRecordContactEmails across all 5 collections
        const job12Emails = collectRecordContactEmails(store.db, 'jobs', 'j12');
        const proj1Emails = collectRecordContactEmails(store.db, 'projects', 'p1');
        const task5Emails = collectRecordContactEmails(store.db, 'tasks', 't5');
        const person1Emails = collectRecordContactEmails(store.db, 'people', 'p1');
        const acctA1Emails = collectRecordContactEmails(store.db, 'accounts', 'a1');
        check(
          job12Emails.includes('maya.harper@example.com') &&
            job12Emails.includes('iris@example.com') &&
            job12Emails.includes('sales@example.com') &&
            proj1Emails.includes('sales@example.com') &&
            task5Emails.includes('sales@example.com') &&
            person1Emails.join(',') === 'maya.harper@example.com' &&
            acctA1Emails.includes('studio@example.com') &&
            acctA1Emails.includes('iris@example.com'),
          'collectRecordContactEmails collects contact emails across jobs, projects, tasks, people, and accounts',
        );

        // Seed CRM-matching threads in localDb to test mail_unfiled hints, mail_for_record, link/unlink, triaged & rules
        localDb.upsertThread({
          threadId: 'thr-stoneworks-quote',
          accountId: account.id,
          subject: '2243 Lincoln Way bathroom tile quote',
          lastDate: '2026-11-30T11:00:00.000Z',
          linkedProjectId: null,
          linkedJobId: null,
          ignored: false,
        });
        localDb.upsertMessage({
          messageId: 'gm-sw-1',
          sourceRef: emailSourceRef('stoneworks-quote-1@example.com'),
          threadId: 'thr-stoneworks-quote',
          accountId: account.id,
          fromAddr: 'Ana Mendes <sales@example.com>',
          toAddrs: [USER.email],
          ccAddrs: [],
          date: '2026-11-30T11:00:00.000Z',
          direction: 'inbound',
          snippet: 'Updated bathroom tile quote attached for 2243 Lincoln Way.',
          bodyText: 'Hi Dana, here is the updated tile quote for 2243 Lincoln Way.',
          attachments: [],
          rfcMessageId: '<stoneworks-quote-1@example.com>',
          listUnsubscribe: null,
        });

        localDb.upsertThread({
          threadId: 'thr-harper-walk',
          accountId: account.id,
          subject: 'Site walk time for Lincoln Way',
          lastDate: '2026-11-30T11:30:00.000Z',
          linkedProjectId: null,
          linkedJobId: null,
          ignored: false,
        });
        localDb.upsertMessage({
          messageId: 'gm-hp-1',
          sourceRef: emailSourceRef('harper-walk-1@example.com'),
          threadId: 'thr-harper-walk',
          accountId: account.id,
          fromAddr: 'Maya Harper <maya.harper@example.com>',
          toAddrs: [USER.email],
          ccAddrs: ['Iris Okafor <iris@example.com>'],
          date: '2026-11-30T11:30:00.000Z',
          direction: 'inbound',
          snippet: 'Can we meet Thursday at 2pm to review fixtures?',
          bodyText: 'Can we meet Thursday at 2pm to review fixtures with Iris?',
          attachments: [],
          rfcMessageId: '<harper-walk-1@example.com>',
          listUnsubscribe: null,
        });

        localDb.upsertThread({
          threadId: 'thr-stoneworks-ignored',
          accountId: account.id,
          subject: 'Old ignored Stoneworks promo',
          lastDate: '2026-11-30T11:45:00.000Z',
          linkedProjectId: null,
          linkedJobId: null,
          ignored: true,
        });
        localDb.upsertMessage({
          messageId: 'gm-sw-ign',
          sourceRef: emailSourceRef('stoneworks-ign-1@example.com'),
          threadId: 'thr-stoneworks-ignored',
          accountId: account.id,
          fromAddr: 'Ana Mendes <sales@example.com>',
          toAddrs: [USER.email],
          ccAddrs: [],
          date: '2026-11-30T11:45:00.000Z',
          direction: 'inbound',
          snippet: 'Showroom holiday hours',
          bodyText: 'Showroom holiday hours',
          attachments: [],
          rfcMessageId: '<stoneworks-ign-1@example.com>',
          listUnsubscribe: null,
        });

        // Direct pure helper check: findCandidateThreadsForRecord excludes ignored & already-linked
        const pureJob12Candidates = findCandidateThreadsForRecord(localDb, store.db, 'jobs', 'j12', {
          ownEmail: USER.email,
        });
        const pureJob12Ids = pureJob12Candidates.map((c) => c.thread.threadId);
        check(
          pureJob12Ids.includes('thr-stoneworks-quote') &&
            pureJob12Ids.includes('thr-harper-walk') &&
            !pureJob12Ids.includes('thr-stoneworks-ignored') &&
            pureJob12Candidates.every((c) => c.candidate === true && c.matchedEmails.length > 0),
          'findCandidateThreadsForRecord returns unlinked non-ignored contact matches with candidate: true',
        );

        // Upgraded mail_unfiled includes CRM candidate hints + woken-up linked thread, excludes triaged/ignored/queued
        // Resolve all pending proposals on thr-flashing so it transitions queued -> triaged with lastTriagedDate = 2026-11-30T08:00:00.000Z
        localDb.resolveTriageItem(offlineDraftRes.item.id, 'dismissed');
        localDb.resolveTriageItem(goodWaiting.id, 'approved');
        const unfiledWhileTriaged = await callTool(client, 'mail_unfiled', { limit: 50 });
        const unfiledWhileTriagedIds = (unfiledWhileTriaged.data?.threads ?? []).map(
          (t: { threadId: string }) => t.threadId,
        );
        const swHintRow = (unfiledWhileTriaged.data?.threads ?? []).find(
          (t: { threadId: string }) => t.threadId === 'thr-stoneworks-quote',
        );
        check(
          !unfiledWhileTriaged.isError &&
            !unfiledWhileTriagedIds.includes('thr-flashing') && // triaged
            !unfiledWhileTriagedIds.includes('thr-autolink') && // triaged
            !unfiledWhileTriagedIds.includes('thr-unsub-spam') && // ignored
            !unfiledWhileTriagedIds.includes('thr-stoneworks-ignored') && // ignored
            unfiledWhileTriagedIds.includes('thr-stoneworks-quote') &&
            swHintRow?.matchedPeople?.some((p: { id: string }) => p.id === 'p20') &&
            swHintRow?.matchedAccounts?.some((a: { id: string }) => a.id === 'v1') &&
            swHintRow?.candidateJobs?.some((j: { id: string }) => j.id === 'j12') &&
            swHintRow?.candidateProjects?.some((p: { id: string }) => p.id === 'p1'),
          'upgraded mail_unfiled excludes triaged/ignored threads and attaches CRM candidate hints',
        );

        // New reply wakes up linked thr-flashing -> appears in mail_unfiled with existingLinks & lastTriagedDate
        fakeGmail.addMessage(
          makeFakeGmailMessage({
            id: 'gm-10',
            threadId: 'thr-flashing',
            rfcMessageId: '<FLASHING-010@Supplier.Example>',
            from: 'Ana Mendes <sales@example.com>',
            to: 'Dana Cole <dana@example.com>',
            subject: 'Re: 2243 Lincoln Way window flashing',
            date: '2026-11-30T12:00:00.000Z',
            bodyText: 'Driver confirmed side gate access code works.',
            historyId: '220',
          }),
        );
        await syncMailAccount(localDb, provider, account);
        const unfiledAfterWakeup = await callTool(client, 'mail_unfiled', { limit: 50 });
        const wokenRow = (unfiledAfterWakeup.data?.threads ?? []).find(
          (t: { threadId: string }) => t.threadId === 'thr-flashing',
        );
        check(
          !unfiledAfterWakeup.isError &&
            wokenRow !== undefined &&
            wokenRow.triageStatus === 'new' &&
            wokenRow.lastTriagedDate === '2026-11-30T08:00:00.000Z' &&
            wokenRow.existingLinks?.some((l: { collection: string; recordId: string }) => l.collection === 'projects' && l.recordId === 'p1') &&
            wokenRow.matchedPeople?.some((p: { id: string }) => p.id === 'p20'),
          'upgraded mail_unfiled surfaces woken-up linked thread with existingLinks, lastTriagedDate, and CRM hints',
        );

        // mail_link_thread: link & unlink across collections (local-only, never touches cloud db)
        const cloudSnapshotBeforeLocalTools = JSON.stringify(store.db);
        const linkJobRes = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-harper-walk',
          collection: 'jobs',
          recordId: 'j12',
        });
        const linkTaskRes = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-stoneworks-quote',
          collection: 'tasks',
          recordId: 't5',
        });
        const linkPersonRes = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-harper-walk',
          collection: 'people',
          recordId: 'p1',
        });
        const linkAcctRes = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-harper-walk',
          collection: 'accounts',
          recordId: 'a1',
        });
        check(
          !linkJobRes.isError &&
            !linkTaskRes.isError &&
            !linkPersonRes.isError &&
            !linkAcctRes.isError &&
            linkAcctRes.data?.links?.length === 3 &&
            JSON.stringify(store.db) === cloudSnapshotBeforeLocalTools,
          'mail_link_thread links threads across jobs, tasks, people, and accounts without mutating cloud db',
        );

        // mail_for_record across all 5 collections: jobs, projects, tasks, people, accounts
        const forJob12 = await callTool(client, 'mail_for_record', {
          collection: 'jobs',
          recordId: 'j12',
        });
        const forJob12NoCand = await callTool(client, 'mail_for_record', {
          collection: 'jobs',
          recordId: 'j12',
          includeCandidates: false,
        });
        const forProj1 = await callTool(client, 'mail_for_record', {
          collection: 'projects',
          recordId: 'p1',
        });
        const forTask5 = await callTool(client, 'mail_for_record', {
          collection: 'tasks',
          recordId: 't5',
        });
        const forPerson1 = await callTool(client, 'mail_for_record', {
          collection: 'people',
          recordId: 'p1',
        });
        const forAcctV1 = await callTool(client, 'mail_for_record', {
          collection: 'accounts',
          recordId: 'v1',
        });
        check(
          !forJob12.isError &&
            forJob12.data?.linked?.some((t: { threadId: string }) => t.threadId === 'thr-harper-walk') &&
            forJob12.data?.candidates?.some(
              (c: { threadId: string; candidate: boolean; matchedEmails: string[] }) =>
                c.threadId === 'thr-stoneworks-quote' &&
                c.candidate === true &&
                c.matchedEmails.includes('sales@example.com'),
            ) &&
            !forJob12.data?.candidates?.some((c: { threadId: string }) => c.threadId === 'thr-harper-walk') &&
            typeof forJob12.data?.hint === 'string' &&
            forJob12.data.hint.toLowerCase().includes('hint') &&
            !forJob12NoCand.isError &&
            forJob12NoCand.data?.candidates?.length === 0 &&
            !forProj1.isError &&
            forProj1.data?.linked?.some((t: { threadId: string }) => t.threadId === 'thr-flashing') &&
            forProj1.data?.candidates?.some((c: { threadId: string; candidate: boolean }) => c.threadId === 'thr-stoneworks-quote' && c.candidate === true) &&
            !forTask5.isError &&
            forTask5.data?.linked?.some((t: { threadId: string }) => t.threadId === 'thr-stoneworks-quote') &&
            forTask5.data?.candidates?.some((c: { threadId: string; candidate: boolean }) => c.threadId === 'thr-flashing' && c.candidate === true) &&
            !forPerson1.isError &&
            forPerson1.data?.linked?.some((t: { threadId: string }) => t.threadId === 'thr-harper-walk') &&
            !forAcctV1.isError &&
            forAcctV1.data?.candidates?.some((c: { threadId: string; candidate: boolean }) => c.threadId === 'thr-stoneworks-quote' && c.candidate === true),
          'mail_for_record returns linked threads and candidate: true hints across jobs, projects, tasks, people, and accounts',
        );

        // mail_link_thread unlink action
        const unlinkAcctRes = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-harper-walk',
          collection: 'accounts',
          recordId: 'a1',
          action: 'unlink',
        });
        const badLinkThread = await callTool(client, 'mail_link_thread', {
          threadId: 'thr-missing-999',
          collection: 'jobs',
          recordId: 'j12',
        });
        check(
          !unlinkAcctRes.isError &&
            unlinkAcctRes.data?.links?.every((l: { collection: string; recordId: string }) => !(l.collection === 'accounts' && l.recordId === 'a1')) &&
            badLinkThread.isError,
          'mail_link_thread unlinks records and rejects unknown threadId',
        );

        // mail_mark_triaged marks thread triaged and removes it from mail_unfiled
        const markTriagedRes = await callTool(client, 'mail_mark_triaged', {
          threadId: 'thr-harper-walk',
        });
        const unfiledAfterMark = await callTool(client, 'mail_unfiled', { limit: 50 });
        check(
          !markTriagedRes.isError &&
            markTriagedRes.data?.thread?.triageStatus === 'triaged' &&
            markTriagedRes.data?.thread?.lastTriagedDate === '2026-11-30T11:30:00.000Z' &&
            !(unfiledAfterMark.data?.threads ?? []).some(
              (t: { threadId: string }) => t.threadId === 'thr-harper-walk',
            ),
          'mail_mark_triaged transitions thread to triaged with lastTriagedDate and removes it from mail_unfiled',
        );

        // Upgraded propose_triage over live MCP: bucket, summary, update_waiting_on, taskId & multi-record links
        const mcpWaitingProposal = await callTool(client, 'propose_triage', {
          messageId: 'gm-10',
          kind: 'update_waiting_on',
          bucket: 'fyi',
          summary: 'Driver confirmed side gate access for flashing drop-off',
          target: {
            projectId: 'p1',
            taskId: 't5',
            links: [
              { collection: 'projects', recordId: 'p1' },
              { collection: 'jobs', recordId: 'j6' },
              { collection: 'tasks', recordId: 't5' },
            ],
          },
          payload: {
            clear: true,
            taskId: 't5',
            links: [
              { collection: 'projects', recordId: 'p1' },
              { collection: 'tasks', recordId: 't5' },
            ],
          },
          rationale: 'Access confirmed, no longer waiting on Stoneworks.',
        });
        const mcpDecisionProposal = await callTool(client, 'propose_triage', {
          messageId: 'gm-sw-1',
          kind: 'flag_change_order',
          bucket: 'decision',
          summary: 'Updated bathroom tile quote ready for 2243 Lincoln Way review',
          target: {
            jobId: 'j12',
            taskId: 't5',
            links: [
              { collection: 'jobs', recordId: 'j12' },
              { collection: 'accounts', recordId: 'v1' },
            ],
          },
          payload: {
            body: 'Stoneworks sent an updated bathroom tile quote for 2243 Lincoln Way.',
            taskId: 't5',
          },
          rationale: 'Pricing quote requires human decision.',
        });
        check(
          !mcpWaitingProposal.isError &&
            mcpWaitingProposal.data?.item?.bucket === 'fyi' &&
            mcpWaitingProposal.data?.item?.summary === 'Driver confirmed side gate access for flashing drop-off' &&
            mcpWaitingProposal.data?.item?.target?.taskId === 't5' &&
            Array.isArray(mcpWaitingProposal.data?.item?.target?.links) &&
            !mcpDecisionProposal.isError &&
            mcpDecisionProposal.data?.item?.bucket === 'decision' &&
            mcpDecisionProposal.data?.item?.summary === 'Updated bathroom tile quote ready for 2243 Lincoln Way review' &&
            JSON.stringify(store.db) === cloudSnapshotBeforeLocalTools,
          'upgraded propose_triage persists bucket, summary, update_waiting_on, taskId, and multi-record links in local.db only',
        );

        // mail_rules_list & mail_rule_add (retroactive ignore + proposal dismissal + validation)
        localDb.upsertThread({
          threadId: 'thr-blast-1',
          accountId: account.id,
          subject: 'Quarterly supplier blast',
          lastDate: '2026-11-30T13:00:00.000Z',
          linkedProjectId: null,
          linkedJobId: null,
          ignored: false,
        });
        localDb.upsertMessage({
          messageId: 'gm-blast-1',
          sourceRef: emailSourceRef('blast-1@bulkpromo.example'),
          threadId: 'thr-blast-1',
          accountId: account.id,
          fromAddr: 'Bulk Promo <marketing@bulkpromo.example>',
          toAddrs: [USER.email],
          ccAddrs: [],
          date: '2026-11-30T13:00:00.000Z',
          direction: 'inbound',
          snippet: 'Huge discounts this quarter',
          bodyText: 'Huge discounts this quarter',
          attachments: [],
          rfcMessageId: '<blast-1@bulkpromo.example>',
          listUnsubscribe: null,
        });
        await callTool(client, 'propose_triage', {
          messageId: 'gm-blast-1',
          kind: 'other',
          bucket: 'unmatched',
          summary: 'Bulk marketing blast',
          payload: { body: 'Bulk marketing blast' },
          rationale: 'Unmatched bulk promo.',
        });

        const addRuleRes = await callTool(client, 'mail_rule_add', {
          matchType: 'sender_domain',
          matchValue: 'bulkpromo.example',
          action: 'ignore',
        });
        const rulesListRes = await callTool(client, 'mail_rules_list', {});
        const badRuleEmpty = await callTool(client, 'mail_rule_add', {
          matchType: 'sender_email',
          matchValue: '   ',
          action: 'ignore',
        });
        const badRuleTarget = await callTool(client, 'mail_rule_add', {
          matchType: 'sender_email',
          matchValue: 'a@b.example',
          action: 'auto_link',
          target: { collection: 'bogus', recordId: '1' },
        });
        check(
          !addRuleRes.isError &&
            addRuleRes.data?.threadsIgnored === 1 &&
            addRuleRes.data?.proposalsDismissed === 1 &&
            localDb.getThread('thr-blast-1')?.ignored === true &&
            localDb.getThread('thr-blast-1')?.triageStatus === 'ignored' &&
            !rulesListRes.isError &&
            rulesListRes.data?.rules?.some((r: { id: string }) => r.id === addRuleRes.data.rule.id) &&
            badRuleEmpty.isError &&
            badRuleTarget.isError &&
            JSON.stringify(store.db) === cloudSnapshotBeforeLocalTools,
          'mail_rule_add validates input, persists rule, retroactively ignores matching threads and dismisses pending proposals, and mail_rules_list returns it',
        );

        // mail_rule_add also accepts action: 'keep' and restores matching muted threads
        const addKeepRes = await callTool(client, 'mail_rule_add', {
          matchType: 'sender_domain',
          matchValue: 'bulkpromo.example',
          action: 'keep',
        });
        check(
          !addKeepRes.isError &&
            addKeepRes.data?.rule?.action === 'keep' &&
            addKeepRes.data?.threadsUnignored === 1 &&
            localDb.getThread('thr-blast-1')?.ignored === false &&
            localDb.getThread('thr-blast-1')?.triageStatus === 'new',
          'mail_rule_add supports action: keep and retroactively un-ignores matching muted threads',
        );

        // mail_rule_add with action: 'auto_link' retroactively links existing inbound + outbound threads and returns threadsLinked
        localDb.upsertThread({
          threadId: 'thr-steiner-out',
          accountId: account.id,
          subject: '2243 Steiner kitchen fixtures',
          lastDate: '2026-11-30T13:30:00.000Z',
          linkedProjectId: null,
          linkedJobId: null,
          ignored: false,
        });
        localDb.upsertMessage({
          messageId: 'gm-steiner-out',
          sourceRef: emailSourceRef('steiner-out-1@example.com'),
          threadId: 'thr-steiner-out',
          accountId: account.id,
          fromAddr: `Dana Cole <${USER.email}>`,
          toAddrs: ['James <james@steiner.example>', 'Casey <casey@steiner.example>'],
          ccAddrs: [],
          date: '2026-11-30T13:30:00.000Z',
          direction: 'outbound',
          snippet: 'Sending fixture specs for 2243 Steiner',
          bodyText: 'Sending fixture specs for 2243 Steiner',
          attachments: [],
          rfcMessageId: '<steiner-out-1@example.com>',
          listUnsubscribe: null,
        });
        const addAutoLinkRes = await callTool(client, 'mail_rule_add', {
          matchType: 'sender_email',
          matchValue: 'casey@steiner.example',
          action: 'auto_link',
          target: { collection: 'projects', recordId: 'p2' },
        });
        check(
          !addAutoLinkRes.isError &&
            addAutoLinkRes.data?.rule?.action === 'auto_link' &&
            addAutoLinkRes.data?.threadsLinked === 1 &&
            localDb.getThread('thr-steiner-out')?.linkedProjectId === 'p2' &&
            localDb.listThreadLinks('thr-steiner-out').some((l) => l.collection === 'projects' && l.recordId === 'p2'),
          'mail_rule_add supports action: auto_link and retroactively links existing outgoing threads returning threadsLinked',
        );
      }

      await transport.terminateSession();
      await client.close();
    } finally {
      await mcpServer.close();
    }
  } finally {
    localDb.close();
    await fakeGmail.close();
  }

  // ── 4. Performance check: 2,000 messages seeded; 50-msg incremental sync <200ms, mail_search <50ms ──
  {
    const perfDb = openLocalDb(join(tempDir, 'perf', 'local.db'));
    const perfGmail = await startFakeGmailServer('perf-token');
    try {
      const accountId = 'acct-perf';
      const threadCount = 200;
      const msgsPerThread = 10; // 2,000 fixture messages
      for (let t = 0; t < threadCount; t++) {
        const threadId = `perf-thr-${t}`;
        perfDb.upsertThread({
          threadId,
          accountId,
          subject: t === 137 ? '2243 Lincoln Way structural steel quote' : `Project thread #${t}`,
          lastDate: `2026-11-${String(1 + (t % 28)).padStart(2, '0')}T12:00:00.000Z`,
          linkedProjectId: t < 100 ? 'p1' : null,
          linkedJobId: null,
          ignored: false,
        });
        for (let m = 0; m < msgsPerThread; m++) {
          const idx = t * msgsPerThread + m;
          const isNeedle = idx === 1375;
          perfDb.upsertMessage({
            messageId: `perf-msg-${idx}`,
            sourceRef: emailSourceRef(`perf-${idx}@example.com`),
            threadId,
            accountId,
            fromAddr: isNeedle ? 'steel@fabricator.example' : `contact-${t % 40}@sub.example`,
            toAddrs: [USER.email],
            ccAddrs: [],
            date: `2026-11-${String(1 + (t % 28)).padStart(2, '0')}T${String(8 + m).padStart(2, '0')}:00:00.000Z`,
            direction: m % 3 === 0 ? 'outbound' : 'inbound',
            snippet: isNeedle ? 'Updated W12x26 beam delivery quote attached.' : `Standard update #${idx}`,
            bodyText: isNeedle
              ? 'Attached is the revised structural steel fabrication quote for W12x26 beams.'
              : `Routine correspondence body for message ${idx} on site coordination.`,
            attachments: [],
          });
        }
      }
      perfDb.upsertAccount({
        id: accountId,
        provider: 'gmail',
        email: USER.email,
        syncCursor: '1000',
        updatedAt: '2026-11-29T00:00:00.000Z',
      });

      // Stage 50 new messages across 10 threads in the fake Gmail history log
      for (let i = 0; i < 50; i++) {
        perfGmail.addMessage(
          makeFakeGmailMessage({
            id: `perf-new-${i}`,
            threadId: `perf-new-thr-${i % 10}`,
            rfcMessageId: `<PERF-NEW-${i}@sub.example>`,
            from: `sub-${i % 10}@vendor.example`,
            to: USER.email,
            subject: `Incremental update thread ${i % 10}`,
            date: `2026-11-30T10:${String(i).padStart(2, '0')}:00.000Z`,
            bodyText: `Incremental sync message payload #${i}.`,
            historyId: String(1001 + i),
          }),
        );
      }

      const perfProvider = createGmailProvider({
        email: USER.email,
        accessToken: async () => 'perf-token',
        baseUrl: perfGmail.baseUrl,
      });

      const tSync0 = performance.now();
      const perfSync = await syncMailAccount(perfDb, perfProvider, { id: accountId, email: USER.email });
      const syncMs = performance.now() - tSync0;
      check(
        perfSync.messagesSynced === 50 && perfSync.cursor === '1050' && syncMs < 200,
        `incremental sync of 50 new messages on 2,000-msg local.db < 200 ms (${syncMs.toFixed(1)}ms)`,
      );

      // Measure mail_search over 2,050 messages
      const tools = localMailTools({ localDb: perfDb });
      const searchTool = tools.find((t) => t.name === 'mail_search')!;
      const ctx = await makeLoadContext(makeSampleStore())();

      const tSearch0 = performance.now();
      const searchOut = (await searchTool.run(ctx, {
        query: 'W12x26',
        sender: 'fabricator',
        direction: 'inbound',
        limit: 25,
      } as never)) as { count: number; messages: Array<{ messageId: string }> };
      const searchMs = performance.now() - tSearch0;
      check(
        searchOut.count === 1 && searchOut.messages[0].messageId === 'perf-msg-1375' && searchMs < 50,
        `mail_search across 2,050 messages < 50 ms (${searchMs.toFixed(1)}ms)`,
      );
    } finally {
      perfDb.close();
      await perfGmail.close();
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} mail-triage check(s) failed` : '\nAll mail-triage checks passed');
process.exit(failures ? 1 : 0);
