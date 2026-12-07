// Tests Companion mail attachment extraction, caching, confinement, Gmail/IMAP fetching,
// IPC validation, and real create_bill / attach_file triage execution.
// Run with `node scripts/agent-test.mjs scripts/desktop-mail-attachments.test.ts`.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPANION_RPC_METHODS } from '../desktop/src/companion-server';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import { LocalFilesError } from '../desktop/src/local-files';
import {
  createGmailProvider,
  fetchAccountGmailAttachmentBytes,
  fetchGmailAttachmentBytes,
} from '../desktop/src/mail/gmail';
import {
  createImapProvider,
  extractRawEmailAttachments,
  fetchImapAttachmentBytes,
  parseRawEmail,
  readCachedMailAttachment,
  type ImapClientLike,
} from '../desktop/src/mail/imap';
import type { ImapCredentials } from '../desktop/src/mail/imap-secrets';
import type { StoredFile } from '../src/data';
import type { LocalMailMessage, LocalTriageItem } from '../src/desktop';
import {
  collectProposalAttachments,
  defaultCheckedAttachmentKeys,
  isPdfOrImageAttachment,
} from '../src/plugins/tasks/mail-attachments';
import { applyTriageItem } from '../src/plugins/tasks/triage-exec';
import type { TasksDb } from '../src/plugins/tasks/types';
import { NOTABLE, seed } from '../src/seed';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

async function rejectsWith(fn: () => Promise<unknown>, pred: (err: unknown) => boolean): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return pred(err);
  }
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'bt-mail-attachments-'));

try {
  // ── 1. MIME attachment extraction (extractRawEmailAttachments + partIndex) ───────────────
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea73581840000000049454e44ae426082',
    'hex',
  );
  const rawMultipart = [
    'From: Stoneworks Tile Co. <sales@example.com>',
    'To: office@codydesignbuild.com',
    'Subject: Invoice #1042 and site photo',
    'Message-ID: <inv-1042@stoneworks.example>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="BTBOUNDARY"',
    '',
    '--BTBOUNDARY',
    'Content-Type: text/plain; charset="utf-8"',
    '',
    'Attached is invoice #1042 and the completed shower photo.',
    '--BTBOUNDARY',
    'Content-Type: application/pdf; name="Invoice-1042.pdf"',
    'Content-Disposition: attachment; filename="Invoice-1042.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    pdfBytes.toString('base64'),
    '--BTBOUNDARY',
    'Content-Type: image/png; name="shower-photo.png"',
    'Content-Disposition: attachment; filename="shower-photo.png"',
    'Content-Transfer-Encoding: base64',
    '',
    pngBytes.toString('base64'),
    '--BTBOUNDARY--',
    '',
  ].join('\r\n');

  const extracted = extractRawEmailAttachments(rawMultipart);
  check(
    extracted.length === 2 &&
      extracted[0].meta.name === 'Invoice-1042.pdf' &&
      extracted[0].meta.contentType === 'application/pdf' &&
      extracted[0].meta.partIndex === 0 &&
      extracted[0].bytes.equals(pdfBytes) &&
      extracted[1].meta.name === 'shower-photo.png' &&
      extracted[1].meta.contentType === 'image/png' &&
      extracted[1].meta.partIndex === 1 &&
      extracted[1].bytes.equals(pngBytes),
    'extractRawEmailAttachments decodes PDF and PNG bytes and assigns 0-based partIndex',
  );

  const parsedRaw = parseRawEmail(rawMultipart);
  check(
    parsedRaw.attachments.length === 2 &&
      parsedRaw.attachments[0].partIndex === 0 &&
      parsedRaw.attachments[1].partIndex === 1,
    'parseRawEmail preserves 0-based partIndex on LocalMailAttachment metadata',
  );

  // ── 2. readCachedMailAttachment confinement & maxBytes enforcement ───────────────────────
  const cacheDir = join(tmpRoot, 'mail-attachments');
  const outsideDir = join(tmpRoot, 'outside');
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const cachedFile = join(cacheDir, 'abc123');
  writeFileSync(cachedFile, pdfBytes);
  const outsideFile = join(outsideDir, 'secret.pdf');
  writeFileSync(outsideFile, Buffer.from('SECRET DATA'));
  const escapeLink = join(cacheDir, 'escape-link');
  symlinkSync(outsideFile, escapeLink);

  const okRead = await readCachedMailAttachment(cacheDir, cachedFile, 'Invoice-1042.pdf', 'application/pdf');
  check(
    okRead.name === 'Invoice-1042.pdf' &&
      okRead.mimeType === 'application/pdf' &&
      okRead.size === pdfBytes.length &&
      Buffer.from(okRead.base64, 'base64').equals(pdfBytes),
    'readCachedMailAttachment reads confined cached file cleanly',
  );

  check(
    await rejectsWith(
      () => readCachedMailAttachment(cacheDir, join(cacheDir, '..', 'outside', 'secret.pdf'), 'secret.pdf'),
      (e) => e instanceof LocalFilesError && e.code === 'OUTSIDE_ROOTS',
    ),
    'readCachedMailAttachment refuses .. path traversal outside cacheDir',
  );

  check(
    await rejectsWith(
      () => readCachedMailAttachment(cacheDir, escapeLink, 'escape.pdf'),
      (e) => e instanceof LocalFilesError && e.code === 'OUTSIDE_ROOTS',
    ),
    'readCachedMailAttachment refuses symlink escaping outside cacheDir',
  );

  check(
    await rejectsWith(
      () => readCachedMailAttachment(cacheDir, `${cachedFile}\0.pdf`, 'bad.pdf'),
      (e) => e instanceof LocalFilesError && e.code === 'INVALID_PATH',
    ),
    'readCachedMailAttachment refuses NUL bytes in localPath',
  );

  const oversizedFile = join(cacheDir, 'too-big');
  writeFileSync(oversizedFile, Buffer.alloc(1024, 0x41));
  check(
    await rejectsWith(
      () => readCachedMailAttachment(cacheDir, oversizedFile, 'huge.pdf', 'application/pdf', 512),
      (e) => e instanceof LocalFilesError && e.code === 'TOO_LARGE',
    ),
    'readCachedMailAttachment enforces maxBytes cap',
  );

  // ── 3. IMAP sync caches attachments + fetchImapAttachmentBytes fallback ──────────────────
  const imapCacheDir = join(tmpRoot, 'imap-cache');
  const fakeCreds: ImapCredentials = {
    email: 'office@codydesignbuild.com',
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.example.com',
    smtpPort: 465,
    smtpSecure: true,
    username: 'office@codydesignbuild.com',
    password: 'secret',
    preset: 'custom',
  };

  const makeSingleMsgClient = (): ImapClientLike => ({
    mailbox: { uidValidity: 77n, exists: 1, path: 'INBOX' },
    async connect() {},
    async logout() {},
    async list() {
      return [{ path: 'INBOX' }];
    },
    async getMailboxLock() {
      return { release() {} };
    },
    async search() {
      return [10];
    },
    async *fetch(_range, query) {
      if (query.source) {
        yield { uid: 10, source: Buffer.from(rawMultipart, 'latin1') };
      } else {
        yield {
          uid: 10,
          envelope: {
            date: new Date('2026-12-01T10:00:00Z'),
            subject: 'Invoice #1042 and site photo',
            messageId: '<inv-1042@stoneworks.example>',
            from: [{ name: 'Stoneworks Tile Co.', address: 'sales@example.com' }],
            to: [{ address: 'office@codydesignbuild.com' }],
          },
        };
      }
    },
  });

  const imapProvider = createImapProvider({
    credentials: fakeCreds,
    attachmentCacheDir: imapCacheDir,
    createImapClient: makeSingleMsgClient,
  });
  const synced = await imapProvider.syncChanges(null);
  const syncedAtts = synced.messages[0]?.attachments ?? [];
  check(
    syncedAtts.length === 2 &&
      Boolean(syncedAtts[0].sha256) &&
      Boolean(syncedAtts[0].localPath) &&
      existsSync(syncedAtts[0].localPath!) &&
      syncedAtts[0].partIndex === 0 &&
      syncedAtts[1].partIndex === 1,
    'IMAP sync caches PDF and image attachments under cacheDir with sha256 and localPath',
  );

  const fallbackRes = await fetchImapAttachmentBytes({
    credentials: fakeCreds,
    messageId: '77:10',
    rfcMessageId: '<inv-1042@stoneworks.example>',
    attachmentIndex: 1,
    partIndex: 1,
    attachmentName: 'shower-photo.png',
    createImapClient: makeSingleMsgClient,
  });
  check(
    fallbackRes.name === 'shower-photo.png' &&
      fallbackRes.mimeType === 'image/png' &&
      Buffer.from(fallbackRes.base64, 'base64').equals(pngBytes),
    'fetchImapAttachmentBytes retrieves uncached attachment by UID/Message-ID fallback',
  );

  // ── 4. Gmail attachmentId extraction, fetchGmailAttachmentBytes & token refresh ──────────
  const mockGmailFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/oauth2/token')) {
      return new Response(
        JSON.stringify({ access_token: 'refreshed-tok', expires_in: 3600, token_type: 'Bearer' }),
        { status: 200 },
      );
    }
    if (url.includes('/profile')) {
      return new Response(JSON.stringify({ historyId: '500' }), { status: 200 });
    }
    if (url.endsWith('/messages')) {
      return new Response(JSON.stringify({ messages: [{ id: 'gm-msg-1' }] }), { status: 200 });
    }
    if (url.includes('/messages/gm-msg-1?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'gm-msg-1',
          threadId: 'gm-thr-1',
          historyId: '500',
          payload: {
            mimeType: 'multipart/mixed',
            headers: [
              { name: 'From', value: 'sales@example.com' },
              { name: 'To', value: 'office@codydesignbuild.com' },
              { name: 'Subject', value: 'Signed CO' },
              { name: 'Message-ID', value: '<gm-1@example.com>' },
            ],
            parts: [
              {
                mimeType: 'text/plain',
                body: { data: Buffer.from('See attached PDF.').toString('base64url') },
              },
              {
                mimeType: 'application/pdf',
                filename: 'Signed-CO.pdf',
                body: { attachmentId: 'ANGjdJ_att_1', size: pdfBytes.length },
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes('/messages/gm-msg-1/attachments/ANGjdJ_att_1')) {
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== 'Bearer tok-valid' && auth !== 'Bearer refreshed-tok') {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response(
        JSON.stringify({ size: pdfBytes.length, data: pdfBytes.toString('base64url') }),
        { status: 200 },
      );
    }
    if (url.includes('/messages/gm-msg-big/attachments/att-big')) {
      const big = Buffer.alloc(1024, 0x42);
      return new Response(
        JSON.stringify({ size: big.length, data: big.toString('base64url') }),
        { status: 200 },
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const gmailProvider = createGmailProvider({
    email: 'office@codydesignbuild.com',
    accessToken: async () => 'tok-valid',
    fetchImpl: mockGmailFetch,
  });
  const gmSynced = await gmailProvider.syncChanges(null);
  check(
    gmSynced.messages.length === 1 &&
      gmSynced.messages[0].attachments[0]?.attachmentId === 'ANGjdJ_att_1' &&
      gmSynced.messages[0].attachments[0]?.name === 'Signed-CO.pdf',
    'Gmail sync records attachmentId on LocalMailAttachment entries',
  );

  const gmDownloaded = await fetchGmailAttachmentBytes({
    accessToken: 'tok-valid',
    gmailMessageId: 'gm-msg-1',
    attachmentId: 'ANGjdJ_att_1',
    name: 'Signed-CO.pdf',
    contentType: 'application/pdf',
    fetchImpl: mockGmailFetch,
  });
  check(
    gmDownloaded.name === 'Signed-CO.pdf' &&
      gmDownloaded.mimeType === 'application/pdf' &&
      gmDownloaded.size === pdfBytes.length &&
      Buffer.from(gmDownloaded.base64, 'base64').equals(pdfBytes),
    'fetchGmailAttachmentBytes decodes base64url payload accurately',
  );

  check(
    await rejectsWith(
      () =>
        fetchGmailAttachmentBytes({
          accessToken: 'tok-valid',
          gmailMessageId: 'gm-msg-big',
          attachmentId: 'att-big',
          name: 'huge.pdf',
          maxBytes: 512,
          fetchImpl: mockGmailFetch,
        }),
      (e) => e instanceof Error && e.message.includes('exceeds'),
    ),
    'fetchGmailAttachmentBytes enforces maxBytes cap',
  );

  let refreshedTokenSaved = '';
  const gmRefreshedDownload = await fetchAccountGmailAttachmentBytes({
    token: {
      accessToken: 'expired-tok',
      refreshToken: 'refresh-1',
      expiresAt: '2020-01-01T00:00:00.000Z',
      clientId: 'client-1',
      tokenUrl: 'https://oauth2.googleapis.com/oauth2/token',
      onTokenRefreshed: (next) => {
        refreshedTokenSaved = next.accessToken;
      },
    },
    gmailMessageId: 'gm-msg-1',
    attachmentIndex: 0,
    name: 'Signed-CO.pdf',
    fetchImpl: mockGmailFetch,
  });
  check(
    refreshedTokenSaved === 'refreshed-tok' &&
      Buffer.from(gmRefreshedDownload.base64, 'base64').equals(pdfBytes),
    'fetchAccountGmailAttachmentBytes refreshes expired OAuth token and recovers missing attachmentId',
  );

  // ── 5. IPC validation + allowlist + dispatch ─────────────────────────────────────────────
  check(
    COMPANION_RPC_METHODS.has('fetchMailAttachmentBytes'),
    'COMPANION_RPC_METHODS allowlists fetchMailAttachmentBytes',
  );

  const localDb = openLocalDb(join(tmpRoot, 'local.db'));
  try {
    localDb.upsertAccount({
      id: 'imap:office@codydesignbuild.com',
      provider: 'imap',
      email: 'office@codydesignbuild.com',
      syncCursor: null,
      updatedAt: '2026-12-01T10:00:00Z',
    });
    localDb.upsertThread({
      threadId: 'thr-1',
      accountId: 'imap:office@codydesignbuild.com',
      subject: 'Invoice #1042',
      lastDate: '2026-12-01T10:00:00Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    localDb.upsertMessage({
      messageId: 'msg-att-1',
      sourceRef: 'email:inv-1042@stoneworks.example',
      threadId: 'thr-1',
      accountId: 'imap:office@codydesignbuild.com',
      fromAddr: 'sales@example.com',
      toAddrs: ['office@codydesignbuild.com'],
      ccAddrs: [],
      date: '2026-12-01T10:00:00Z',
      direction: 'inbound',
      snippet: 'Attached invoice',
      bodyText: 'Attached invoice',
      bodyHtml: null,
      attachments: [
        { name: 'Invoice-1042.pdf', contentType: 'application/pdf', size: pdfBytes.length, localPath: cachedFile },
        { name: 'remote-only.png', contentType: 'image/png', size: pngBytes.length },
      ],
      rfcMessageId: '<inv-1042@stoneworks.example>',
      listUnsubscribe: null,
    });

    let remoteHookCalled = false;
    const ipc = createIpcHandlers(
      localDb,
      { version: '1.0.0', dbPath: localDb.path },
      {
        mailAttachmentCacheDir: cacheDir,
        async onFetchMailAttachmentBytes({ attachment }) {
          remoteHookCalled = true;
          return {
            name: attachment.name,
            mimeType: attachment.contentType ?? 'image/png',
            size: pngBytes.length,
            base64: pngBytes.toString('base64'),
          };
        },
      },
    );

    const fromCache = await ipc.fetchMailAttachmentBytes('msg-att-1', 0);
    check(
      !remoteHookCalled && Buffer.from(fromCache.base64, 'base64').equals(pdfBytes),
      'IPC fetchMailAttachmentBytes serves confined cached attachment without hitting remote hook',
    );

    const fromHook = await ipc.fetchMailAttachmentBytes('msg-att-1', 1);
    check(
      remoteHookCalled && Buffer.from(fromHook.base64, 'base64').equals(pngBytes),
      'IPC fetchMailAttachmentBytes dispatches uncached attachment to remote hook',
    );

    check(
      await rejectsWith(
        () => ipc.fetchMailAttachmentBytes('msg-att-1', -1),
        (e) => e instanceof IpcValidationError,
      ) &&
        await rejectsWith(
          () => ipc.fetchMailAttachmentBytes('msg-att-1', 1.5),
          (e) => e instanceof IpcValidationError,
        ) &&
        await rejectsWith(
          () => ipc.fetchMailAttachmentBytes('msg-att-1', 2),
          (e) => e instanceof IpcValidationError,
        ) &&
        await rejectsWith(
          () => ipc.fetchMailAttachmentBytes('missing-msg', 0),
          (e) => e instanceof IpcValidationError,
        ),
      'IPC fetchMailAttachmentBytes rejects invalid messageId and out-of-range or non-integer attachmentIndex',
    );
  } finally {
    localDb.close();
  }

  // ── 6. applyTriageItem: create_bill + attach_file + optional uploadedFiles ───────────────
  const samplePdf: StoredFile = {
    fileId: 'file_inv_1042',
    name: 'Invoice-1042.pdf',
    type: 'application/pdf',
    size: pdfBytes.length,
    uploaded: '2026-12-01T10:05:00.000Z',
  };
  const samplePhoto: StoredFile = {
    fileId: 'file_photo_1',
    name: 'shower-photo.png',
    type: 'image/png',
    size: pngBytes.length,
    uploaded: '2026-12-01T10:05:00.000Z',
  };

  function makeItem(overrides: Partial<LocalTriageItem> & Pick<LocalTriageItem, 'kind'>): LocalTriageItem {
    return {
      id: 'tri-att-1',
      status: 'pending',
      proposedBy: 'mail-triage-agent',
      messageId: 'msg-att-1',
      sourceRef: 'email:inv-1042@stoneworks.example',
      target: {},
      payload: {},
      rationale: 'Vendor sent invoice PDF',
      bucket: 'action',
      summary: 'Stoneworks Tile invoice #1042',
      createdAt: '2026-12-01T10:00:00.000Z',
      resolvedAt: null,
      ...overrides,
    };
  }

  // 6a. create_bill creates a Draft bill with uploadedFiles attached & resolves vendor by sender email
  {
    const db = seed() as TasksDb;
    const billsBefore = db.bills.length;
    const res = applyTriageItem(
      db,
      NOTABLE,
      makeItem({
        kind: 'create_bill',
        target: { jobId: 'j12' },
        payload: {
          fromAddr: 'Ana Mendes <sales@example.com>',
          vendorRef: 'INV-1042',
          title: 'Master bath tile install',
          date: '2026-12-01',
          due: '2026-12-31',
          amount: '$4,850.25',
          notes: 'Net 30 per email',
        },
      }),
      { authorId: 'u1', uploadedFiles: [samplePdf] },
    );
    const created = res.db.bills.find((b) => b.id === res.createdId);
    check(
      res.applied === true &&
        res.db.bills.length === billsBefore + 1 &&
        db.bills.length === billsBefore &&
        created !== undefined &&
        created.status === 'Draft' &&
        created.jobId === 'j12' &&
        created.vendorId === 'v1' &&
        created.vendorRef === 'INV-1042' &&
        created.title === 'Master bath tile install' &&
        created.date === '2026-12-01' &&
        created.due === '2026-12-31' &&
        created.lines.length === 1 &&
        created.lines[0].amount === 4850.25 &&
        created.attachments.length === 1 &&
        created.attachments[0].fileId === samplePdf.fileId,
      'applyTriageItem(create_bill) creates Draft bill with resolved vendor, line amount, and uploadedFiles immutably',
    );
  }

  // 6b. attach_file -> Bill
  {
    const db = seed() as TasksDb;
    const targetBill = db.bills[0];
    const beforeCount = targetBill.attachments.length;
    const res = applyTriageItem(
      db,
      NOTABLE,
      makeItem({
        kind: 'attach_file',
        target: { billId: targetBill.id },
      }),
      { authorId: 'u1', uploadedFiles: [samplePdf] },
    );
    const updatedBill = res.db.bills.find((b) => b.id === targetBill.id)!;
    check(
      res.applied === true &&
        updatedBill.attachments.length === beforeCount + 1 &&
        updatedBill.attachments.some((f) => f.fileId === samplePdf.fileId) &&
        targetBill.attachments.length === beforeCount,
      'applyTriageItem(attach_file) attaches uploadedFiles to Bill immutably',
    );
  }

  // 6c. attach_file -> Proposal signedCopy (and rejects Draft budget)
  {
    const db = seed() as TasksDb;
    const sentOrApproved = db.budgets.find((b) => b.status === 'Sent' || b.status === 'Approved')!;
    const res = applyTriageItem(
      db,
      NOTABLE,
      makeItem({
        kind: 'attach_file',
        target: { budgetId: sentOrApproved.id },
      }),
      { authorId: 'u1', uploadedFiles: [samplePdf] },
    );
    const updatedBudget = res.db.budgets.find((b) => b.id === sentOrApproved.id)!;
    check(
      res.applied === true &&
        updatedBudget.signedCopy?.fileId === samplePdf.fileId &&
        sentOrApproved.signedCopy?.fileId !== samplePdf.fileId,
      'applyTriageItem(attach_file) attaches uploadedFiles to Proposal/CO signedCopy immutably',
    );

    const draftBudget = db.budgets.find((b) => b.status === 'Draft');
    if (draftBudget) {
      const bad = applyTriageItem(
        db,
        NOTABLE,
        makeItem({ kind: 'attach_file', target: { budgetId: draftBudget.id } }),
        { authorId: 'u1', uploadedFiles: [samplePdf] },
      );
      check(
        bad.applied === false && Boolean(bad.reason),
        'applyTriageItem(attach_file) refuses signedCopy on Draft proposal/CO',
      );
    }
  }

  // 6d. attach_file -> Draft Packet (packageParts) and rejects Sent packet
  {
    const db = seed() as TasksDb & {
      packages: Array<{ id: string; jobId: string; name: string; status: string }>;
      packageParts: Array<{ id: string; packageId: string; part: Record<string, unknown> }>;
    };
    const draftPkg = db.packages.find((p) => p.status === 'Draft') ?? {
      id: 'pkg_draft_test',
      jobId: 'j12',
      name: 'Test Draft Packet',
      status: 'Draft',
    };
    const withPkg = db.packages.some((p) => p.id === draftPkg.id)
      ? db
      : { ...db, packages: [...db.packages, draftPkg] };
    const beforeParts = withPkg.packageParts.length;

    const res = applyTriageItem(
      withPkg,
      NOTABLE,
      makeItem({ kind: 'attach_file', target: { packageId: draftPkg.id } }),
      { authorId: 'u1', uploadedFiles: [samplePdf] },
    );
    const afterParts = (res.db as typeof withPkg).packageParts;
    check(
      res.applied === true &&
        afterParts.length === beforeParts + 1 &&
        withPkg.packageParts.length === beforeParts &&
        afterParts[afterParts.length - 1].packageId === draftPkg.id &&
        (afterParts[afterParts.length - 1].part as { file?: StoredFile }).file?.fileId === samplePdf.fileId,
      'applyTriageItem(attach_file) appends { file } part to Draft Packet immutably',
    );

    const withSentPkg = {
      ...withPkg,
      packages: [
        ...withPkg.packages,
        { id: 'pkg_sent_test', jobId: 'j12', name: 'Sent Packet', status: 'Sent' },
      ],
    };
    const sentRes = applyTriageItem(
      withSentPkg,
      NOTABLE,
      makeItem({ kind: 'attach_file', target: { packageId: 'pkg_sent_test' } }),
      { authorId: 'u1', uploadedFiles: [samplePdf] },
    );
    check(
      sentRes.applied === false && Boolean(sentRes.reason),
      'applyTriageItem(attach_file) refuses adding file to Sent Packet',
    );
  }

  // 6e. attach_file -> Job fallback (fileRefs + fileLinks) and optional uploadedFiles on flag_change_order
  {
    const db = seed() as TasksDb & {
      fileRefs: Array<{ id: string; name: string }>;
      fileLinks: Array<{ id: string; file: string; to: { collection: string; id: string } }>;
    };
    const res = applyTriageItem(
      db,
      NOTABLE,
      makeItem({
        kind: 'flag_change_order',
        sourceRef: 'email:co-with-pdf@example.com',
        target: { jobId: 'j6' },
        payload: { body: 'Owner approved tile upgrade with attached spec PDF.' },
      }),
      { authorId: 'u1', uploadedFiles: [samplePhoto] },
    );
    const after = res.db as typeof db;
    const expectedRef = `stored:${samplePhoto.fileId}`;
    check(
      res.applied === true &&
        after.notes.some((n) => n.source?.ref === 'email:co-with-pdf@example.com') &&
        after.fileRefs.some((r) => r.id === expectedRef) &&
        after.fileLinks.some(
          (l) => l.file === expectedRef && l.to.collection === 'jobs' && l.to.id === 'j6',
        ),
      'applyTriageItem(flag_change_order) supports optional uploadedFiles via standalone fileRefs/fileLinks',
    );
  }

  // ── 7. UI proposal attachment selection helpers ──────────────────────────────────────────
  {
    const msgs: LocalMailMessage[] = [
      {
        messageId: 'm1',
        sourceRef: 'email:m1',
        threadId: 't1',
        accountId: 'a1',
        fromAddr: 'sales@example.com',
        toAddrs: [],
        ccAddrs: [],
        date: '2026-12-01T10:00:00Z',
        direction: 'inbound',
        snippet: '',
        bodyText: '',
        bodyHtml: null,
        attachments: [
          { name: 'Invoice.pdf', contentType: 'application/pdf', size: 12000 },
          { name: 'notes.txt', contentType: 'text/plain', size: 100 },
          { name: 'photo.jpg', contentType: 'image/jpeg', size: 42000 },
        ],
      },
    ];
    check(
      isPdfOrImageAttachment(msgs[0].attachments[0]) &&
        !isPdfOrImageAttachment(msgs[0].attachments[1]) &&
        isPdfOrImageAttachment(msgs[0].attachments[2]),
      'isPdfOrImageAttachment filters strictly to PDF and image attachments',
    );

    const choices = collectProposalAttachments(msgs, { messageId: 'm1' });
    const billChecked = defaultCheckedAttachmentKeys(
      { kind: 'create_bill', payload: {} },
      choices,
    );
    const attachChecked = defaultCheckedAttachmentKeys(
      { kind: 'attach_file', payload: { attachmentName: 'Invoice.pdf' } },
      choices,
    );
    const noteChecked = defaultCheckedAttachmentKeys(
      { kind: 'log_note', payload: {} },
      choices,
    );
    check(
      choices.length === 2 &&
        billChecked.size === 2 &&
        attachChecked.size === 1 &&
        attachChecked.has('m1:0') &&
        noteChecked.size === 0,
      'defaultCheckedAttachmentKeys auto-checks create_bill/attach_file and leaves log_note unchecked',
    );
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

if (failed > 0) {
  console.error(`\n${failed} mail attachment check(s) failed (${passed} passed).`);
  process.exit(1);
}
console.log(`\nAll ${passed} mail attachment checks passed.`);
