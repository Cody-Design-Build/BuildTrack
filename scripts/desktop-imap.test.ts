// Tests BuildTrack Local Companion's IMAP + SMTP provider (desktop/src/mail/imap.ts), encrypted IMAP
// credential store (desktop/src/mail/imap-secrets.ts), MIME parser, header-first rule filtering,
// and IMAP RPC handlers (desktop/src/ipc.ts).
// Part of `npm run test:agent`.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPANION_RPC_METHODS } from '../desktop/src/companion-server';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import {
  computeFallbackThreadId,
  createImapProvider,
  normalizeImapThreadId,
  parseRawEmail,
  testImapAndSmtpConnection,
  type ImapClientLike,
  type ImapFetchedMessage,
  type ImapFetchQuery,
  type ImapMailboxListItem,
  type SmtpSendMailOptions,
  type SmtpTransportLike,
} from '../desktop/src/mail/imap';
import { createImapSecretStore, type ImapCredentials } from '../desktop/src/mail/imap-secrets';
import type { SecretCryptoAdapter } from '../desktop/src/mail/oauth';
import { emailSourceRef, type MailSyncProgressEvent } from '../desktop/src/mail/provider';
import { classifyMailCandidate } from '../desktop/src/mail/rules';
import { syncMailAccount } from '../desktop/src/mail/sync';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

interface FakeMailbox {
  path: string;
  specialUse?: string;
  uidValidity: bigint;
  messages: Array<{
    uid: number;
    headerMsg: ImapFetchedMessage;
    source: Buffer;
  }>;
}

interface FetchCallRecord {
  mailbox: string;
  range: string | number[];
  query: ImapFetchQuery;
  uids: number[];
}

function createFakeImapClient(opts: {
  mailboxes: FakeMailbox[];
  failConnect?: Error;
  appended?: Array<{ path: string; content: Buffer; flags: string[] }>;
  fetchCalls?: FetchCallRecord[];
  searchCalls?: Array<{ mailbox: string; since?: Date }>;
}): ImapClientLike {
  const mailboxMap = new Map(opts.mailboxes.map((m) => [m.path, m] as const));
  let currentMailbox: FakeMailbox | null = null;
  const fetchCalls = opts.fetchCalls ?? [];
  const searchCalls = opts.searchCalls ?? [];
  const appended = opts.appended ?? [];

  function selectUids(box: FakeMailbox, range: string | number[]): number[] {
    const all = box.messages.map((m) => m.uid).sort((a, b) => a - b);
    if (Array.isArray(range)) {
      return all.filter((uid) => range.includes(uid));
    }
    const str = String(range).trim();
    if (str.includes(':')) {
      const [startStr, endStr] = str.split(':');
      const start = Number(startStr);
      const end = endStr === '*' ? Number.POSITIVE_INFINITY : Number(endStr);
      const matched = all.filter((uid) => uid >= start && uid <= end);
      // Emulate RFC 3501 UID FETCH N:* returning the highest UID even when N > maxUid
      if (matched.length === 0 && endStr === '*' && all.length > 0) {
        return [all[all.length - 1]];
      }
      return matched;
    }
    const wanted = new Set(
      str
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n)),
    );
    return all.filter((uid) => wanted.has(uid));
  }

  return {
    get mailbox() {
      if (!currentMailbox) return false as const;
      return {
        path: currentMailbox.path,
        uidValidity: currentMailbox.uidValidity,
        exists: currentMailbox.messages.length,
      };
    },

    async connect() {
      if (opts.failConnect) throw opts.failConnect;
    },

    async logout() {
      currentMailbox = null;
    },

    async list(): Promise<ImapMailboxListItem[]> {
      return opts.mailboxes.map((m) => ({
        path: m.path,
        ...(m.specialUse ? { specialUse: m.specialUse, flags: new Set([m.specialUse]) } : {}),
      }));
    },

    async getMailboxLock(path: string) {
      const box = mailboxMap.get(path);
      if (!box) throw new Error(`Mailbox "${path}" not found`);
      currentMailbox = box;
      return {
        release() {
          currentMailbox = null;
        },
      };
    },

    async search(query) {
      if (!currentMailbox) throw new Error('No mailbox selected');
      searchCalls.push({ mailbox: currentMailbox.path, since: query.since });
      return currentMailbox.messages.map((m) => m.uid);
    },

    async *fetch(range, query) {
      if (!currentMailbox) throw new Error('No mailbox selected');
      const matchedUids = selectUids(currentMailbox, range);
      fetchCalls.push({
        mailbox: currentMailbox.path,
        range,
        query: { ...query },
        uids: matchedUids,
      });
      for (const uid of matchedUids) {
        const record = currentMailbox.messages.find((m) => m.uid === uid);
        if (!record) continue;
        if (query.source) {
          yield { uid: record.uid, source: record.source };
        } else {
          yield { ...record.headerMsg };
        }
      }
    },

    async append(path, content, flags = []) {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
      appended.push({ path, content: buf, flags });
      return { uid: 900 + appended.length, destination: path };
    },
  };
}

const TEST_CREDS: ImapCredentials = {
  email: 'dana@codydesignbuild.example',
  imapHost: 'imap.gmail.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
  smtpSecure: true,
  username: 'dana@codydesignbuild.example',
  password: 'abcd efgh ijkl mnop',
  preset: 'gmail',
};

const root = mkdtempSync(join(tmpdir(), 'buildtrack-imap-test-'));

try {
  // ── 1. MIME parsing (plain, multipart/alternative, multipart/mixed, base64, qp, HTML, attachments) ─
  {
    const simplePlain = [
      'From: vendor@lumber.example',
      'Subject: Delivery confirmation',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Cedar boards arrive Friday at 7am.',
    ].join('\r\n');
    const parsedPlain = parseRawEmail(simplePlain);
    check(
      parsedPlain.bodyText === 'Cedar boards arrive Friday at 7am.' &&
        parsedPlain.bodyHtml === null &&
        parsedPlain.attachments.length === 0,
      'parseRawEmail parses plain text/plain messages with bodyHtml=null',
    );

    const qpText =
      'Deck framing =E2=80=94 revised quote attached.=\r\nTotal is $4,250 for phase 2.';
    const pdfBytes = Buffer.from('%PDF-1.4\nfake-change-order-pdf-payload\n', 'utf8');
    const mixedMime = [
      'From: "Sam Sub" <sam@framing.example>',
      'Subject: Updated framing quote',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="outer-bound"',
      '',
      '--outer-bound',
      'Content-Type: multipart/alternative; boundary="inner-alt"',
      '',
      '--inner-alt',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      qpText,
      '--inner-alt',
      'Content-Type: text/html; charset="utf-8"',
      '',
      '<p>HTML version should not win over plain text</p>',
      '--inner-alt--',
      '--outer-bound',
      'Content-Type: application/pdf; name="change-order-4.pdf"',
      'Content-Disposition: attachment; filename="change-order-4.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdfBytes.toString('base64'),
      '--outer-bound--',
    ].join('\r\n');
    const parsedMixed = parseRawEmail(mixedMime);
    check(
      parsedMixed.bodyText === 'Deck framing — revised quote attached.Total is $4,250 for phase 2.' &&
        parsedMixed.bodyHtml === '<p>HTML version should not win over plain text</p>' &&
        parsedMixed.attachments.length === 1 &&
        parsedMixed.attachments[0].name === 'change-order-4.pdf' &&
        parsedMixed.attachments[0].contentType === 'application/pdf' &&
        parsedMixed.attachments[0].size === pdfBytes.length,
      'parseRawEmail decodes quoted-printable UTF-8, prefers text/plain while preserving bodyHtml, and extracts attachment metadata + decoded size',
    );

    const base64HtmlOnly = [
      'From: inspector@city.example',
      'Subject: Inspection result',
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(
        '<html><head><style>p{color:red}</style></head><body><p>Footing inspection <b>PASSED</b>.</p><br/><div>Next: stem walls &amp; anchor bolts.</div></body></html>',
        'utf8',
      ).toString('base64'),
    ].join('\r\n');
    const parsedHtml = parseRawEmail(base64HtmlOnly);
    check(
      parsedHtml.bodyText.includes('Footing inspection') &&
        parsedHtml.bodyText.includes('PASSED') &&
        parsedHtml.bodyText.includes('stem walls & anchor bolts.') &&
        !parsedHtml.bodyText.includes('color:red') &&
        Boolean(parsedHtml.bodyHtml?.includes('<b>PASSED</b>')),
      'parseRawEmail decodes base64 HTML-only messages, strips styles/tags for bodyText, and preserves bodyHtml',
    );
  }

  // ── 2. Header-first mail_rules filtering: NEVER fetches body/source for ignored messages ───
  {
    const db = openLocalDb(join(root, 'rules-sync.db'));
    try {
      db.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'spam-promo.example',
        action: 'ignore',
      });
      db.addMailRule({
        matchType: 'list_unsubscribe',
        matchValue: '*',
        action: 'ignore',
      });

      const fetchCalls: FetchCallRecord[] = [];
      const inboxBox: FakeMailbox = {
        path: 'INBOX',
        uidValidity: 42n,
        messages: [
          {
            uid: 10,
            headerMsg: {
              uid: 10,
              threadId: '1798765432109876543',
              emailId: 'gm-msg-10',
              envelope: {
                subject: 'Kitchen cabinets ship Thursday',
                date: new Date('2026-12-01T09:00:00.000Z'),
                messageId: '<cab-10@millwork.example>',
                from: [{ name: 'Alex Millwork', address: 'alex@millwork.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from('Message-ID: <cab-10@millwork.example>\r\n', 'utf8'),
            },
            source: Buffer.from(
              [
                'From: alex@millwork.example',
                'MIME-Version: 1.0',
                'Content-Type: multipart/alternative; boundary="cab-alt"',
                '',
                '--cab-alt',
                'Content-Type: text/plain; charset="utf-8"',
                '',
                'Cabinets are crated and ship Thursday morning.',
                '--cab-alt',
                'Content-Type: text/html; charset="utf-8"',
                '',
                '<p>Cabinets are <strong>crated</strong> and ship Thursday morning.</p>',
                '--cab-alt--',
              ].join('\r\n'),
              'utf8',
            ),
          },
          {
            uid: 11,
            headerMsg: {
              uid: 11,
              threadId: '1798765432109876544',
              emailId: 'gm-msg-11',
              envelope: {
                subject: '50% OFF POWER TOOLS!!!',
                date: new Date('2026-12-01T09:05:00.000Z'),
                messageId: '<promo-11@spam-promo.example>',
                from: [{ name: 'Promo', address: 'deals@spam-promo.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from('Message-ID: <promo-11@spam-promo.example>\r\n', 'utf8'),
            },
            source: Buffer.from('SHOULD NEVER BE DOWNLOADED', 'utf8'),
          },
          {
            uid: 12,
            headerMsg: {
              uid: 12,
              threadId: '1798765432109876545',
              emailId: 'gm-msg-12',
              envelope: {
                subject: 'Weekly construction digest',
                date: new Date('2026-12-01T09:10:00.000Z'),
                messageId: '<news-12@digest.example>',
                from: [{ address: 'news@digest.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from(
                'Message-ID: <news-12@digest.example>\r\nList-Unsubscribe: <mailto:unsub@digest.example>\r\n',
                'utf8',
              ),
            },
            source: Buffer.from('NEWSLETTER BODY SHOULD NEVER BE DOWNLOADED', 'utf8'),
          },
        ],
      };

      const sentBox: FakeMailbox = {
        path: '[Gmail]/Sent Mail',
        specialUse: '\\Sent',
        uidValidity: 99n,
        messages: [
          {
            uid: 5,
            headerMsg: {
              uid: 5,
              threadId: '1798765432109876543',
              emailId: 'gm-msg-10-reply',
              envelope: {
                subject: 'Re: Kitchen cabinets ship Thursday',
                date: new Date('2026-12-01T10:00:00.000Z'),
                messageId: '<cab-10-reply@codydesignbuild.example>',
                inReplyTo: '<cab-10@millwork.example>',
                from: [{ address: 'dana@codydesignbuild.example' }],
                to: [{ address: 'alex@millwork.example' }],
              },
              headers: Buffer.from(
                'Message-ID: <cab-10-reply@codydesignbuild.example>\r\nIn-Reply-To: <cab-10@millwork.example>\r\n',
                'utf8',
              ),
            },
            source: Buffer.from(
              'From: dana@codydesignbuild.example\r\nContent-Type: text/plain\r\n\r\nThanks Alex, crew will be ready.',
              'utf8',
            ),
          },
        ],
      };

      const provider = createImapProvider({
        credentials: TEST_CREDS,
        shouldIgnoreHeader: (candidate) =>
          classifyMailCandidate(db.listMailRules(), candidate).ignored,
        createImapClient: () => createFakeImapClient({ mailboxes: [inboxBox, sentBox], fetchCalls }),
      });

      const progressEvents: MailSyncProgressEvent[] = [];
      const syncRes = await syncMailAccount(
        db,
        provider,
        {
          id: 'imap:dana@codydesignbuild.example',
          email: TEST_CREDS.email,
        },
        (ev) => progressEvents.push(ev),
      );

      const inboxDownloadEvents = progressEvents.filter(
        (e) => e.phase === 'downloading' && e.folder === 'INBOX',
      );
      const sentDownloadEvents = progressEvents.filter(
        (e) => e.phase === 'downloading' && e.folder === '[Gmail]/Sent Mail',
      );
      const savingEvent = progressEvents[progressEvents.length - 1];
      check(
        progressEvents[0]?.phase === 'connecting' &&
          progressEvents.some((e) => e.phase === 'scanning' && e.folder === 'INBOX') &&
          progressEvents.some((e) => e.phase === 'scanning' && e.folder === '[Gmail]/Sent Mail') &&
          inboxDownloadEvents.length === 2 &&
          inboxDownloadEvents[0].processed === 0 &&
          inboxDownloadEvents[0].total === 1 &&
          inboxDownloadEvents[0].ignoredSkipped === 2 &&
          inboxDownloadEvents[1].processed === 1 &&
          inboxDownloadEvents[1].total === 1 &&
          inboxDownloadEvents[1].ignoredSkipped === 2 &&
          sentDownloadEvents.length === 2 &&
          sentDownloadEvents[1].processed === 1 &&
          sentDownloadEvents[1].total === 1 &&
          savingEvent?.phase === 'saving' &&
          savingEvent.processed === 4 &&
          savingEvent.total === 4,
        'IMAP syncMailAccount emits connecting -> scanning -> downloading (with processed/total/ignoredSkipped) -> saving progress events',
      );

      const inboxSourceFetches = fetchCalls.filter((c) => c.mailbox === 'INBOX' && c.query.source);
      const inboxSourceUids = inboxSourceFetches.flatMap((c) => c.uids);
      const headerFetchesHaveNoSource = fetchCalls
        .filter((c) => !c.query.source)
        .every((c) => !c.query.source && Boolean(c.query.envelope) && Array.isArray(c.query.headers));

      check(
        headerFetchesHaveNoSource &&
          inboxSourceUids.length === 1 &&
          inboxSourceUids[0] === 10 &&
          !inboxSourceUids.includes(11) &&
          !inboxSourceUids.includes(12),
        'Header-first sync NEVER fetches message source for messages matching ignore mail_rules (UIDs 11, 12 skipped)',
      );

      const expectedHexThread = BigInt('1798765432109876543').toString(16);
      const cabThread = db.getThread(expectedHexThread);
      const spamThread = db.getThread(BigInt('1798765432109876544').toString(16));
      const newsThread = db.getThread(BigInt('1798765432109876545').toString(16));
      const cabMsgs = db.listThreadMessages(expectedHexThread);
      const spamMsg = db.getMessage('gm-msg-11');

      check(
        syncRes.messagesSynced === 4 &&
          cabThread !== null &&
          !cabThread.ignored &&
          cabThread.triageStatus === 'new' &&
          cabMsgs.length === 2 &&
          cabMsgs[0].direction === 'inbound' &&
          cabMsgs[0].bodyText === 'Cabinets are crated and ship Thursday morning.' &&
          cabMsgs[0].bodyHtml === '<p>Cabinets are <strong>crated</strong> and ship Thursday morning.</p>' &&
          cabMsgs[0].sourceRef === emailSourceRef('<cab-10@millwork.example>') &&
          cabMsgs[1].direction === 'outbound' &&
          cabMsgs[1].bodyText === 'Thanks Alex, crew will be ready.' &&
          cabMsgs[1].bodyHtml === null,
        'X-GM-THRID/X-GM-MSGID syncs INBOX + \\Sent into one hex thread with Gmail-compatible sourceRef dedupe',
      );

      check(
        spamThread?.ignored === true &&
          spamThread.triageStatus === 'ignored' &&
          newsThread?.ignored === true &&
          newsThread.triageStatus === 'ignored' &&
          spamMsg?.bodyText === '' &&
          spamMsg.bodyHtml === null,
        'Ignored messages immediately create ignored threads (ignored=1, triage_status=ignored) with empty bodyText',
      );
    } finally {
      db.close();
    }
  }

  // ── 2b. Header-first Precedence/Auto-Submitted bulk detection + keep allowlist override ────
  {
    const db = openLocalDb(join(root, 'keep-bulk-sync.db'));
    try {
      db.addMailRule({
        matchType: 'list_unsubscribe',
        matchValue: '*',
        action: 'ignore',
      });
      db.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'procore.example',
        action: 'keep',
      });
      db.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'procore.example',
        action: 'auto_link',
        target: { collection: 'projects', recordId: 'p1' },
      });

      const fetchCalls: FetchCallRecord[] = [];
      const inboxBox: FakeMailbox = {
        path: 'INBOX',
        uidValidity: 77n,
        messages: [
          {
            uid: 20,
            headerMsg: {
              uid: 20,
              threadId: '1798765432109876600',
              emailId: 'imap-bulk-20',
              envelope: {
                subject: 'Monthly lumber promo',
                date: new Date('2026-12-02T09:00:00.000Z'),
                messageId: '<bulk-20@lumberads.example>',
                from: [{ address: 'sales@lumberads.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from(
                'Message-ID: <bulk-20@lumberads.example>\r\nPrecedence: bulk\r\n',
                'utf8',
              ),
            },
            source: Buffer.from('BULK BODY SHOULD NOT BE FETCHED', 'utf8'),
          },
          {
            uid: 21,
            headerMsg: {
              uid: 21,
              threadId: '1798765432109876601',
              emailId: 'imap-auto-21',
              envelope: {
                subject: 'Automated delivery digest',
                date: new Date('2026-12-02T09:05:00.000Z'),
                messageId: '<auto-21@noreply-digest.example>',
                from: [{ address: 'noreply@noreply-digest.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from(
                'Message-ID: <auto-21@noreply-digest.example>\r\nAuto-Submitted: auto-generated\r\n',
                'utf8',
              ),
            },
            source: Buffer.from('AUTO BODY SHOULD NOT BE FETCHED', 'utf8'),
          },
          {
            uid: 22,
            headerMsg: {
              uid: 22,
              threadId: '1798765432109876602',
              emailId: 'imap-keep-22',
              envelope: {
                subject: 'Procore Submittal #14 approved',
                date: new Date('2026-12-02T09:10:00.000Z'),
                messageId: '<sub-22@procore.example>',
                from: [{ name: 'Procore', address: 'alerts@procore.example' }],
                to: [{ address: 'dana@codydesignbuild.example' }],
              },
              headers: Buffer.from(
                'Message-ID: <sub-22@procore.example>\r\nList-Unsubscribe: <https://procore.example/unsub>\r\nPrecedence: bulk\r\n',
                'utf8',
              ),
            },
            source: Buffer.from(
              'From: alerts@procore.example\r\nContent-Type: text/plain\r\n\r\nSubmittal #14 is approved for fabrication.',
              'utf8',
            ),
          },
        ],
      };

      const provider = createImapProvider({
        credentials: TEST_CREDS,
        shouldIgnoreHeader: (candidate) =>
          classifyMailCandidate(db.listMailRules(), candidate).ignored,
        createImapClient: () => createFakeImapClient({ mailboxes: [inboxBox], fetchCalls }),
      });

      await syncMailAccount(db, provider, {
        id: 'imap:dana@codydesignbuild.example',
        email: TEST_CREDS.email,
      });

      const sourceUids = fetchCalls
        .filter((c) => c.mailbox === 'INBOX' && c.query.source)
        .flatMap((c) => c.uids);
      const bulkThread = db.getThread(BigInt('1798765432109876600').toString(16));
      const autoThread = db.getThread(BigInt('1798765432109876601').toString(16));
      const keptThread = db.getThread(BigInt('1798765432109876602').toString(16));
      const keptMsg = db.getMessage('imap-keep-22');
      const keptLinks = keptThread ? db.listThreadLinks(keptThread.threadId) : [];

      check(
        sourceUids.length === 1 &&
          sourceUids[0] === 22 &&
          bulkThread?.ignored === true &&
          db.getMessage('imap-bulk-20')?.listUnsubscribe === 'bulk:precedence' &&
          autoThread?.ignored === true &&
          db.getMessage('imap-auto-21')?.listUnsubscribe === 'bulk:auto-submitted' &&
          keptThread?.ignored === false &&
          keptThread?.triageStatus === 'new' &&
          keptMsg?.bodyText === 'Submittal #14 is approved for fabrication.' &&
          keptLinks.some((l) => l.collection === 'projects' && l.recordId === 'p1'),
        'IMAP header-first sync skips Precedence:bulk & Auto-Submitted bodies, while keep rule downloads body & still runs auto_link',
      );
    } finally {
      db.close();
    }
  }

  // ── 3. Fallback threading when X-GM-THRID is absent ────────────────────────────────────────
  {
    const tRoot = computeFallbackThreadId({
      rfcMessageId: '<root-1@vendor.example>',
      subject: 'Permit drawings',
      uidFallback: '1:1',
    });
    const tReply = computeFallbackThreadId({
      rfcMessageId: '<reply-2@us.example>',
      inReplyTo: '<root-1@vendor.example>',
      subject: 'Re: Permit drawings',
      uidFallback: '1:2',
    });
    const tThird = computeFallbackThreadId({
      rfcMessageId: '<reply-3@vendor.example>',
      references: '<root-1@vendor.example> <reply-2@us.example>',
      inReplyTo: '<reply-2@us.example>',
      subject: 'Re: Revised subject line',
      uidFallback: '1:3',
    });
    check(
      tRoot === tReply && tReply === tThird && tRoot.startsWith('thr:'),
      'Fallback threading groups root, In-Reply-To, and References messages into the exact same threadId',
    );

    const s1 = computeFallbackThreadId({ subject: 'Deck framing', uidFallback: '1:10' });
    const s2 = computeFallbackThreadId({ subject: 'Re: Fwd: Deck framing', uidFallback: '1:11' });
    check(
      s1 === s2 && s1.startsWith('subj:'),
      'Fallback threading groups messages without Message-IDs by normalized Re:/Fwd:-stripped subject',
    );

    check(
      normalizeImapThreadId('1798765432109876543') === BigInt('1798765432109876543').toString(16) &&
        normalizeImapThreadId('T-fastmail-abc') === 'T-fastmail-abc',
      'normalizeImapThreadId formats 64-bit numeric X-GM-THRID to hex and preserves opaque provider thread IDs',
    );
  }

  // ── 4. Bounded initial sync, incremental cursor advancement, and UIDVALIDITY reset ─────────
  {
    const fixedNow = Date.parse('2026-12-01T12:00:00.000Z');
    const makeMsg = (uid: number, body: string) => ({
      uid,
      headerMsg: {
        uid,
        envelope: {
          subject: `Msg ${uid}`,
          date: new Date(fixedNow - (10 - uid) * 60_000),
          messageId: `<m-${uid}@example.com>`,
          from: [{ address: 'sub@example.com' }],
          to: [{ address: TEST_CREDS.email }],
        },
        headers: Buffer.from(`Message-ID: <m-${uid}@example.com>\r\n`, 'utf8'),
      },
      source: Buffer.from(`Content-Type: text/plain\r\n\r\n${body}`, 'utf8'),
    });

    const box: FakeMailbox = {
      path: 'INBOX',
      uidValidity: 100n,
      messages: [makeMsg(1, 'one'), makeMsg(2, 'two'), makeMsg(3, 'three'), makeMsg(4, 'four')],
    };
    const searchCalls: Array<{ mailbox: string; since?: Date }> = [];
    const fetchCalls: FetchCallRecord[] = [];

    const provider = createImapProvider({
      credentials: TEST_CREDS,
      maxInitialMessagesPerFolder: 2,
      initialLookbackDays: 30,
      now: () => fixedNow,
      createImapClient: () => createFakeImapClient({ mailboxes: [box], searchCalls, fetchCalls }),
    });

    // Initial sync: bounded to 30 days & newest 2 UIDs (3, 4)
    const first = await provider.syncChanges(null);
    const parsedFirstCursor = JSON.parse(first.nextCursor) as {
      folders: Record<string, { uidValidity: string; lastUid: number }>;
    };
    const expectedSinceMs = fixedNow - 30 * 86_400_000;
    check(
      searchCalls.length === 1 &&
        searchCalls[0].since?.getTime() === expectedSinceMs &&
        first.messages.length === 2 &&
        first.messages.map((m) => m.messageId).join(',') === '100:3,100:4' &&
        parsedFirstCursor.folders.INBOX.uidValidity === '100' &&
        parsedFirstCursor.folders.INBOX.lastUid === 4,
      'Initial IMAP sync searches 30-day lookback, caps to newest maxInitialMessagesPerFolder UIDs, and persists uidValidity:lastUid cursor',
    );

    // Incremental sync with no new messages: server echoes UID 4 on 5:*, provider ignores uid <= 4
    const second = await provider.syncChanges(first.nextCursor);
    check(
      second.messages.length === 0 &&
        JSON.parse(second.nextCursor).folders.INBOX.lastUid === 4 &&
        fetchCalls.some((c) => c.range === '5:*'),
      'Incremental IMAP sync requests (lastUid+1):* and ignores RFC-3501 echoed max UID when mailbox has no new mail',
    );

    // Add UID 5 and run incremental sync -> fetches ONLY UID 5 and advances cursor to 5
    box.messages.push(makeMsg(5, 'five'));
    const third = await provider.syncChanges(second.nextCursor);
    check(
      third.messages.length === 1 &&
        third.messages[0].messageId === '100:5' &&
        third.messages[0].bodyText === 'five' &&
        JSON.parse(third.nextCursor).folders.INBOX.lastUid === 5,
      'Incremental IMAP sync fetches only new UID 5 and advances cursor lastUid to 5',
    );

    // UIDVALIDITY changes (100 -> 200) -> resets to fresh bounded search!
    box.uidValidity = 200n;
    box.messages = [makeMsg(1, 'reset-one'), makeMsg(2, 'reset-two')];
    const searchCountBefore = searchCalls.length;
    const fourth = await provider.syncChanges(third.nextCursor);
    check(
      searchCalls.length === searchCountBefore + 1 &&
        fourth.messages.length === 2 &&
        fourth.messages[0].messageId === '200:1' &&
        JSON.parse(fourth.nextCursor).folders.INBOX.uidValidity === '200' &&
        JSON.parse(fourth.nextCursor).folders.INBOX.lastUid === 2,
      'UIDVALIDITY change resets incremental cursor to fresh bounded search and records new uidValidity',
    );
  }

  // ── 5. testImapAndSmtpConnection ───────────────────────────────────────────────────────────
  {
    let smtpVerified = false;
    const okRes = await testImapAndSmtpConnection(TEST_CREDS, {
      createImapClient: () =>
        createFakeImapClient({
          mailboxes: [
            { path: 'INBOX', uidValidity: 1n, messages: [] },
            { path: '[Gmail]/Sent Mail', specialUse: '\\Sent', uidValidity: 2n, messages: [] },
          ],
        }),
      createSmtpTransport: () => ({
        async verify() {
          smtpVerified = true;
          return true;
        },
        async sendMail() {
          return { messageId: '<unused@example.com>' };
        },
      }),
    });
    check(
      okRes.ok === true && okRes.sentFolder === '[Gmail]/Sent Mail' && smtpVerified,
      'testImapAndSmtpConnection verifies both IMAP and SMTP and returns detected Sent folder',
    );

    let imapErrMsg = '';
    try {
      await testImapAndSmtpConnection(TEST_CREDS, {
        createImapClient: () =>
          createFakeImapClient({ mailboxes: [], failConnect: new Error('Invalid credentials') }),
        createSmtpTransport: () => {
          throw new Error('Should not reach SMTP when IMAP fails');
        },
      });
    } catch (err) {
      imapErrMsg = err instanceof Error ? err.message : String(err);
    }
    check(
      /IMAP connection failed/i.test(imapErrMsg) && /Invalid credentials/i.test(imapErrMsg),
      'testImapAndSmtpConnection names IMAP clearly when IMAP login fails',
    );

    let smtpErrMsg = '';
    try {
      await testImapAndSmtpConnection(TEST_CREDS, {
        createImapClient: () =>
          createFakeImapClient({ mailboxes: [{ path: 'INBOX', uidValidity: 1n, messages: [] }] }),
        createSmtpTransport: () => ({
          async verify() {
            throw new Error('535 Authentication failed');
          },
          async sendMail() {
            return {};
          },
        }),
      });
    } catch (err) {
      smtpErrMsg = err instanceof Error ? err.message : String(err);
    }
    check(
      /SMTP connection failed/i.test(smtpErrMsg) && /535 Authentication failed/i.test(smtpErrMsg),
      'testImapAndSmtpConnection names SMTP clearly when SMTP verification fails',
    );
  }

  // ── 6. sendReply (SMTP) and createDraft (IMAP \Drafts append + fallback) ───────────────────
  {
    const sentMails: SmtpSendMailOptions[] = [];
    const appended: Array<{ path: string; content: Buffer; flags: string[] }> = [];

    const smtpMock: SmtpTransportLike = {
      async verify() {
        return true;
      },
      async sendMail(mail) {
        sentMails.push(mail);
        return { messageId: '<sent-reply-77@codydesignbuild.example>' };
      },
    };

    const providerWithDrafts = createImapProvider({
      credentials: TEST_CREDS,
      createImapClient: () =>
        createFakeImapClient({
          mailboxes: [
            { path: 'INBOX', uidValidity: 1n, messages: [] },
            { path: '[Gmail]/Drafts', specialUse: '\\Drafts', uidValidity: 3n, messages: [] },
          ],
          appended,
        }),
      createSmtpTransport: () => smtpMock,
    });

    const sent = await providerWithDrafts.sendReply({
      threadId: 'thr-123',
      to: ['alex@millwork.example'],
      cc: ['pm@codydesignbuild.example'],
      subject: 'Re: Kitchen cabinets',
      inReplyTo: 'cab-10@millwork.example',
      bodyText: 'Confirmed for Thursday morning.',
    });
    check(
      sent.messageId === '<sent-reply-77@codydesignbuild.example>' &&
        sent.threadId === 'thr-123' &&
        sentMails.length === 1 &&
        sentMails[0].from === TEST_CREDS.email &&
        Array.isArray(sentMails[0].to) &&
        sentMails[0].to[0] === 'alex@millwork.example' &&
        Array.isArray(sentMails[0].cc) &&
        sentMails[0].cc[0] === 'pm@codydesignbuild.example' &&
        sentMails[0].inReplyTo === '<cab-10@millwork.example>' &&
        sentMails[0].references === '<cab-10@millwork.example>',
      'sendReply sends proper RFC In-Reply-To, References, To, Cc, Subject headers via SMTP transport',
    );

    const draft = await providerWithDrafts.createDraft({
      threadId: 'thr-123',
      to: ['alex@millwork.example'],
      cc: ['pm@codydesignbuild.example'],
      subject: 'Re: Kitchen cabinets',
      inReplyTo: '<cab-10@millwork.example>',
      bodyText: 'Draft reply text for review.',
    });
    const rawDraftStr = appended[0]?.content.toString('utf8') ?? '';
    check(
      appended.length === 1 &&
        appended[0].path === '[Gmail]/Drafts' &&
        appended[0].flags.includes('\\Draft') &&
        draft.draftId === '[Gmail]/Drafts:901' &&
        draft.threadId === 'thr-123' &&
        rawDraftStr.includes('In-Reply-To: <cab-10@millwork.example>') &&
        rawDraftStr.includes('References: <cab-10@millwork.example>') &&
        rawDraftStr.includes('Draft reply text for review.'),
      'createDraft compiles RFC 2822 message and appends to \\Drafts with \\Draft flag',
    );

    // Fallback when server has no \Drafts mailbox
    const providerNoDrafts = createImapProvider({
      credentials: TEST_CREDS,
      createImapClient: () =>
        createFakeImapClient({
          mailboxes: [{ path: 'INBOX', uidValidity: 1n, messages: [] }],
        }),
      createSmtpTransport: () => smtpMock,
    });
    const fallbackDraft = await providerNoDrafts.createDraft({
      threadId: 'thr-123',
      to: ['alex@millwork.example'],
      subject: 'Re: No drafts folder',
      bodyText: 'Fallback body.',
    });
    check(
      fallbackDraft.draftId.startsWith('local-draft:') && fallbackDraft.threadId === 'thr-123',
      'createDraft falls back cleanly when server exposes no \\Drafts mailbox',
    );
  }

  // ── 7. createImapSecretStore: 0600 permissions + safeStorage round-trip ────────────────────
  {
    const encDir = join(root, 'imap-secrets');
    const encFile = join(encDir, 'imap-credentials.json');
    const xorAdapter: SecretCryptoAdapter = {
      encrypt(plaintext: string): Buffer {
        const buf = Buffer.from(plaintext, 'utf8');
        return Buffer.from(buf.map((b) => b ^ 0x3c));
      },
      decrypt(ciphertext: Buffer | string): string {
        const buf = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext, 'base64');
        return Buffer.from(buf.map((b) => b ^ 0x3c)).toString('utf8');
      },
    };

    const store = createImapSecretStore(encFile, xorAdapter);
    check(store.load() === null, 'createImapSecretStore.load() returns null before saving');

    store.save(TEST_CREDS);
    const rawDisk = readFileSync(encFile, 'utf8');
    const loaded = store.load();
    check(
      existsSync(encFile) &&
        !rawDisk.includes(TEST_CREDS.password) &&
        !rawDisk.includes(TEST_CREDS.email) &&
        loaded?.email === TEST_CREDS.email &&
        loaded.password === TEST_CREDS.password &&
        loaded.imapHost === TEST_CREDS.imapHost &&
        loaded.smtpPort === TEST_CREDS.smtpPort &&
        loaded.preset === 'gmail',
      'createImapSecretStore encrypts IMAP/SMTP credentials at rest and round-trips through safeStorage adapter',
    );

    if (process.platform !== 'win32') {
      check(
        mode(encDir) === '700' && mode(encFile) === '600',
        `createImapSecretStore enforces 0700 dir and 0600 file permissions (got ${mode(encDir)}/${mode(encFile)})`,
      );
    }

    const unadapted = createImapSecretStore(encFile);
    let refusedEncrypted = false;
    try {
      unadapted.load();
    } catch (err) {
      refusedEncrypted = err instanceof Error && /encrypted/i.test(err.message);
    }
    check(
      refusedEncrypted,
      'createImapSecretStore refuses to read encrypted store when decrypt adapter is missing',
    );

    store.delete();
    check(!existsSync(encFile) && store.load() === null, 'createImapSecretStore.delete() removes credentials file');
  }

  // ── 8. IMAP IPC handlers & validation ──────────────────────────────────────────────────────
  {
    const db = openLocalDb(join(root, 'ipc-imap.db'));
    try {
      let connectedEmail: string | null = null;
      let savedCreds: ImapCredentials | null = null;
      let syncedCount = 0;

      const handlers = createIpcHandlers(
        db,
        { version: '1.0.0', dbPath: db.path },
        {
          onGetImapConfig() {
            return {
              connectedEmail,
              imapHost: savedCreds?.imapHost ?? 'imap.gmail.com',
              imapPort: savedCreds?.imapPort ?? 993,
              imapSecure: savedCreds?.imapSecure ?? true,
              smtpHost: savedCreds?.smtpHost ?? 'smtp.gmail.com',
              smtpPort: savedCreds?.smtpPort ?? 465,
              smtpSecure: savedCreds?.smtpSecure ?? true,
              username: savedCreds?.username ?? '',
              preset: savedCreds?.preset ?? 'gmail',
              hasPassword: Boolean(savedCreds?.password),
              lastSyncedAt: connectedEmail ? '2026-12-01T12:00:00.000Z' : null,
              syncing: false,
            };
          },
          async onTestAndConnectImap(input) {
            savedCreds = {
              email: input.email,
              imapHost: input.imapHost,
              imapPort: input.imapPort,
              imapSecure: input.imapSecure,
              smtpHost: input.smtpHost,
              smtpPort: input.smtpPort,
              smtpSecure: input.smtpSecure,
              username: input.username ?? input.email,
              password: input.password,
              preset: input.preset ?? 'custom',
            };
            connectedEmail = input.email;
            return { email: input.email, sentFolder: '[Gmail]/Sent Mail' };
          },
          async onDisconnectImap() {
            connectedEmail = null;
            savedCreds = null;
            return { ok: true };
          },
          async onSyncMailNow() {
            syncedCount++;
            return { messagesSynced: 3, threadsSynced: 2, cursor: '{"folders":{}}' };
          },
        },
      );

      check(
        COMPANION_RPC_METHODS.has('getImapConfig') &&
          COMPANION_RPC_METHODS.has('testAndConnectImap') &&
          COMPANION_RPC_METHODS.has('disconnectImap') &&
          COMPANION_RPC_METHODS.has('syncMailNow'),
        'COMPANION_RPC_METHODS exposes IMAP and generic mail sync handlers',
      );

      // Rejects invalid inputs
      let invalidEmailRejected = false;
      try {
        await handlers.testAndConnectImap({ ...TEST_CREDS, email: 'not-an-email' });
      } catch (err) {
        invalidEmailRejected = err instanceof IpcValidationError;
      }
      let invalidPortRejected = false;
      try {
        await handlers.testAndConnectImap({ ...TEST_CREDS, imapPort: 70000 });
      } catch (err) {
        invalidPortRejected = err instanceof IpcValidationError;
      }
      let emptyPassRejected = false;
      try {
        await handlers.testAndConnectImap({ ...TEST_CREDS, password: '   ' });
      } catch (err) {
        emptyPassRejected = err instanceof IpcValidationError;
      }
      check(
        invalidEmailRejected && invalidPortRejected && emptyPassRejected,
        'testAndConnectImap IPC validates email, port bounds, and non-empty password',
      );

      const connectRes = await handlers.testAndConnectImap({
        email: TEST_CREDS.email,
        imapHost: TEST_CREDS.imapHost,
        imapPort: TEST_CREDS.imapPort,
        imapSecure: TEST_CREDS.imapSecure,
        smtpHost: TEST_CREDS.smtpHost,
        smtpPort: TEST_CREDS.smtpPort,
        smtpSecure: TEST_CREDS.smtpSecure,
        password: TEST_CREDS.password,
        preset: 'gmail',
      });
      const cfg = await handlers.getImapConfig();
      const syncNow = await handlers.syncMailNow();
      const disc = await handlers.disconnectImap();
      const cfgAfter = await handlers.getImapConfig();

      check(
        connectRes.email === TEST_CREDS.email &&
          connectRes.sentFolder === '[Gmail]/Sent Mail' &&
          cfg.connectedEmail === TEST_CREDS.email &&
          cfg.hasPassword === true &&
          !('password' in cfg) &&
          syncNow.messagesSynced === 3 &&
          syncedCount === 1 &&
          disc.ok === true &&
          cfgAfter.connectedEmail === null &&
          cfgAfter.hasPassword === false,
        'IMAP IPC handlers connect, expose config without raw password, sync mail, and disconnect cleanly',
      );
    } finally {
      db.close();
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} desktop IMAP check(s) failed` : '\nAll desktop IMAP checks passed');
process.exit(failures ? 1 : 0);
