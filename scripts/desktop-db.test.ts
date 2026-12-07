// Tests BuildTrack Local Companion's private SQLite store (desktop/src/db.ts), typed RPC handlers
// (desktop/src/ipc.ts), and browser feature-detection helper (src/desktop.ts).
// Part of `npm run test:agent`.
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { desktop, isDesktop, setCompanionBridge } from '../src/desktop';
import { COMPANION_RPC_METHODS } from '../desktop/src/companion-server';
import { LocalDbError, openLocalDb, SCHEMA_VERSION } from '../desktop/src/db';
import { MAX_STORED_BODY_HTML_CHARS } from '../desktop/src/mail/provider';
import {
  createIpcHandlers,
  IpcValidationError,
  isAllowedExternalUrl,
} from '../desktop/src/ipc';
import {
  applyRuleRetroactively,
  classifyMailCandidate,
  evaluateMailRules,
  extractSenderDomain,
  extractSenderEmail,
  matchesMailRule,
  resolveBulkUnsubscribeMarker,
} from '../desktop/src/mail/rules';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

async function rejectsWith<E extends Error>(
  fn: () => Promise<unknown>,
  predicate: (err: unknown) => err is E,
): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return predicate(err);
  }
}

function throwsWith<E extends Error>(
  fn: () => unknown,
  predicate: (err: unknown) => err is E,
): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return predicate(err);
  }
}

const isValidationError = (err: unknown): err is IpcValidationError =>
  err instanceof IpcValidationError && err.code === 'IPC_VALIDATION_ERROR';

const isDbError =
  (code: LocalDbError['code']) =>
  (err: unknown): err is LocalDbError =>
    err instanceof LocalDbError && err.code === code;

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

const root = mkdtempSync(join(tmpdir(), 'buildtrack-desktop-test-'));

try {
  // ---------- Feature detection in browser before companion connects ----------
  setCompanionBridge(undefined);
  check(isDesktop() === false && desktop() === undefined, 'src/desktop.ts returns isDesktop() === false and desktop() === undefined when companion bridge is absent');

  // ---------- Fresh DB creation & POSIX permissions ----------
  const dataDir = join(root, 'private-store');
  const dbPath = join(dataDir, 'local.db');
  const db = openLocalDb(dbPath);
  check(existsSync(dbPath), 'openLocalDb creates local.db in a new parent directory');

  if (process.platform !== 'win32') {
    check(mode(dataDir) === '700', `data directory has 0700 permissions (got ${mode(dataDir)})`);
    check(mode(dbPath) === '600', `local.db has 0600 permissions (got ${mode(dbPath)})`);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`;
      if (existsSync(sidecar)) {
        check(mode(sidecar) === '600', `SQLite sidecar ${suffix} has 0600 permissions (got ${mode(sidecar)})`);
      }
    }
  }

  // ---------- KV settings ----------
  check(db.getSetting('workspacePath') === null, 'getSetting returns null for unset key');
  db.setSetting('localMcpPort', '43120');
  check(db.getSetting('localMcpPort') === '43120', 'setSetting stores and getSetting retrieves a value');
  db.setSetting('localMcpPort', '43121');
  check(db.getSetting('localMcpPort') === '43121', 'setSetting overwrites an existing key');
  db.setSetting('localMcpPort', null);
  check(db.getSetting('localMcpPort') === null, 'setSetting(key, null) deletes the key');

  // ---------- Accounts, threads, messages ----------
  db.upsertAccount({
    id: 'acct-1',
    provider: 'gmail',
    email: 'dana@example.com',
    syncCursor: 'hist-100',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  db.upsertAccount({
    id: 'acct-1',
    provider: 'gmail',
    email: 'dana@example.com',
    syncCursor: 'hist-101',
    updatedAt: '2026-12-01T00:05:00.000Z',
  });
  const accounts = db.listAccounts();
  check(
    accounts.length === 1 && accounts[0].syncCursor === 'hist-101',
    'upsertAccount updates in place without duplicating accounts',
  );

  db.upsertThread({
    threadId: 'thr-1',
    accountId: 'acct-1',
    subject: '2243 Lincoln Way framing schedule',
    lastDate: '2026-12-01T10:00:00.000Z',
    linkedProjectId: 'proj-1',
    linkedJobId: 'job-2243',
    ignored: false,
  });
  db.upsertThread({
    threadId: 'thr-2',
    accountId: 'acct-1',
    subject: 'Weekly newsletter',
    lastDate: '2026-12-01T12:00:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: true,
  });
  check(
    db.listThreads().length === 1 && db.listThreads()[0].threadId === 'thr-1',
    'listThreads excludes ignored threads by default',
  );
  check(
    db.listThreads({ includeIgnored: true }).map((t) => t.threadId).join(',') === 'thr-2,thr-1',
    'listThreads({ includeIgnored: true }) includes ignored threads ordered by lastDate DESC',
  );
  check(
    db.listThreads({ linkedJobId: 'job-2243' }).length === 1 &&
      db.listThreads({ linkedJobId: 'job-9999' }).length === 0,
    'listThreads filters by linkedJobId',
  );

  db.upsertMessage({
    messageId: 'msg-2',
    sourceRef: 'gmail:acct-1:msg-2',
    threadId: 'thr-1',
    accountId: 'acct-1',
    fromAddr: 'dana@example.com',
    toAddrs: ['framer@sub.example'],
    ccAddrs: ['pm@example.com'],
    date: '2026-12-01T10:00:00.000Z',
    direction: 'outbound',
    snippet: 'Confirmed for Thursday morning.',
    bodyText: 'Confirmed for Thursday morning at 7:30am.',
    attachments: [],
  });
  db.upsertMessage({
    messageId: 'msg-1',
    sourceRef: 'gmail:acct-1:msg-1',
    threadId: 'thr-1',
    accountId: 'acct-1',
    fromAddr: 'framer@sub.example',
    toAddrs: ['dana@example.com'],
    ccAddrs: [],
    date: '2026-12-01T09:15:00.000Z',
    direction: 'inbound',
    snippet: 'Can we start Thursday?',
    bodyText: 'Can we start framing Thursday? Lumber drops Wednesday.',
    attachments: [{ name: 'framing-plan.pdf', contentType: 'application/pdf', size: 42100 }],
  });

  const fetched = db.getMessage('msg-1');
  check(
    fetched !== null &&
      fetched.attachments.length === 1 &&
      fetched.attachments[0].name === 'framing-plan.pdf' &&
      fetched.toAddrs[0] === 'dana@example.com',
    'upsertMessage and getMessage round-trip structured fields and attachments',
  );
  check(
    db.listThreadMessages('thr-1').map((m) => m.messageId).join(',') === 'msg-1,msg-2',
    'listThreadMessages returns messages in chronological order',
  );

  // ---------- Triage foreign-key groundedness & lifecycle ----------
  check(
    throwsWith(
      () =>
        db.insertTriageItem({
          id: 'tri-orphan',
          proposedBy: 'mail-sync',
          messageId: 'msg-does-not-exist',
          sourceRef: 'gmail:acct-1:missing',
          kind: 'create_task',
          target: { jobId: 'job-2243' },
          payload: { name: 'Verify lumber drop' },
          rationale: 'Mentioned lumber delivery',
        }),
      isDbError('FOREIGN_KEY_VIOLATION'),
    ),
    'insertTriageItem refuses fabricated messageId via SQLite foreign key constraint',
  );
  check(db.pendingTriageCount() === 0, 'failed triage insert leaves pendingTriageCount at 0');

  const tri1 = db.insertTriageItem({
    id: 'tri-1',
    proposedBy: 'mail-sync',
    messageId: 'msg-1',
    sourceRef: 'gmail:acct-1:msg-1',
    kind: 'create_task',
    target: { jobId: 'job-2243' },
    payload: { name: 'Confirm lumber drop Wednesday' },
    rationale: 'Framer noted lumber drops Wednesday',
    createdAt: '2026-12-01T09:20:00.000Z',
  });
  const tri2 = db.insertTriageItem({
    id: 'tri-2',
    proposedBy: 'mail-sync',
    messageId: 'msg-2',
    sourceRef: 'gmail:acct-1:msg-2',
    kind: 'log_note',
    target: { jobId: 'job-2243' },
    payload: { note: 'Framing starts Thursday 7:30am' },
    rationale: 'Schedule confirmation',
    createdAt: '2026-12-01T10:05:00.000Z',
  });
  check(
    tri1.status === 'pending' && tri1.resolvedAt === null && db.pendingTriageCount() === 2,
    'insertTriageItem inserts grounded items as pending',
  );

  // Re-upserting an existing message must update in place without cascade-deleting triage items
  db.upsertMessage({ ...fetched!, snippet: 'Updated snippet after re-sync' });
  check(
    db.pendingTriageCount() === 2 && db.getMessage('msg-1')?.snippet === 'Updated snippet after re-sync',
    're-upserting a message preserves linked triage_items (ON CONFLICT DO UPDATE, no cascade delete)',
  );

  const approved = db.resolveTriageItem(tri1.id, 'approved', '2026-12-01T11:00:00.000Z');
  check(
    approved.status === 'approved' && approved.resolvedAt === '2026-12-01T11:00:00.000Z' && db.pendingTriageCount() === 1,
    'resolveTriageItem transitions pending -> approved and decrements pendingTriageCount',
  );
  const dismissed = db.resolveTriageItem(tri2.id, 'dismissed', '2026-12-01T11:05:00.000Z');
  check(
    dismissed.status === 'dismissed' && dismissed.resolvedAt === '2026-12-01T11:05:00.000Z' && db.pendingTriageCount() === 0,
    'resolveTriageItem transitions pending -> dismissed and updates resolvedAt',
  );
  check(
    throwsWith(() => db.resolveTriageItem('tri-missing', 'approved'), isDbError('NOT_FOUND')),
    'resolveTriageItem throws LocalDbError(NOT_FOUND) for unknown id',
  );

  // ---------- Idempotent reopen / re-migration ----------
  db.setSetting('workspacePath', resolve(root, 'workspace'));
  db.close();
  db.close(); // idempotent close

  const reopened = openLocalDb(dbPath);
  check(
    reopened.listAccounts().length === 1 &&
      reopened.listThreads({ includeIgnored: true }).length === 2 &&
      reopened.listThreadMessages('thr-1').length === 2 &&
      reopened.listTriageItems().length === 2 &&
      reopened.getSetting('workspacePath') === resolve(root, 'workspace'),
    'reopening local.db re-runs migrations idempotently and preserves all existing rows',
  );
  if (process.platform !== 'win32') {
    check(mode(dbPath) === '600', 'local.db keeps 0600 permissions after reopen');
  }

  // ---------- IPC handlers & boundary validation ----------
  reopened.insertTriageItem({
    id: 'tri-3',
    proposedBy: 'connector',
    messageId: 'msg-1',
    sourceRef: 'gmail:acct-1:msg-1',
    kind: 'link_thread',
    target: { threadId: 'thr-1' },
    payload: { jobId: 'job-2243' },
    rationale: 'Address matches 2243 Lincoln Way',
    createdAt: '2026-12-01T12:00:00.000Z',
  });

  const handlers = createIpcHandlers(reopened, { version: '1.0.0-test', dbPath });
  check(
    COMPANION_RPC_METHODS.size === 50 &&
      Object.keys(handlers).length === COMPANION_RPC_METHODS.size &&
      Object.keys(handlers).every((m) => COMPANION_RPC_METHODS.has(m)),
    'COMPANION_RPC_METHODS matches all 50 companion RPC handlers',
  );

  const defaultProgress = await handlers.getMailSyncProgress();
  check(
    defaultProgress.active === false &&
      defaultProgress.provider === null &&
      defaultProgress.phase === 'idle' &&
      defaultProgress.folder === null &&
      defaultProgress.processed === 0 &&
      defaultProgress.total === 0 &&
      defaultProgress.messagesSynced === 0 &&
      defaultProgress.threadsSynced === 0 &&
      defaultProgress.ignoredSkipped === 0 &&
      defaultProgress.error === null,
    'IPC getMailSyncProgress returns idle default when unhooked',
  );

  const pong = await handlers.ping();
  check(pong.ok === true && pong.version === '1.0.0-test', 'IPC ping returns ok and version');

  const status = await handlers.getStatus();
  check(
    status.desktop === true &&
      status.version === '1.0.0-test' &&
      status.dbPath === dbPath &&
      status.pendingTriageCount === 1 &&
      status.workspacePath === resolve(root, 'workspace'),
    'IPC getStatus returns version, dbPath, workspacePath, and pendingTriageCount',
  );

  const validWorkspace = resolve(root, 'jobs-workspace');
  const setRes = await handlers.setWorkspacePath(validWorkspace);
  check(
    setRes.workspacePath === validWorkspace && (await handlers.getWorkspacePath()) === validWorkspace,
    'IPC setWorkspacePath persists and returns a valid absolute path',
  );

  for (const [label, badPath] of [
    ['empty string', ''],
    ['whitespace only', '   '],
    ['relative path', 'relative/workspace'],
    ['dot-relative path', './workspace'],
    ['NUL byte', '/tmp/bad\0path'],
    ['non-string', 42],
  ] as const) {
    check(
      await rejectsWith(() => handlers.setWorkspacePath(badPath), isValidationError),
      `IPC setWorkspacePath rejects ${label}`,
    );
  }

  check(
    (await handlers.listTriage({ status: 'pending' })).map((t) => t.id).join(',') === 'tri-3',
    'IPC listTriage filters by status',
  );
  check(
    await rejectsWith(() => handlers.listTriage({ status: 'bogus' }), isValidationError) &&
      await rejectsWith(() => handlers.listTriage({ limit: 0 }), isValidationError) &&
      await rejectsWith(() => handlers.listTriage({ limit: 501 }), isValidationError) &&
      await rejectsWith(() => handlers.listTriage('invalid'), isValidationError),
    'IPC listTriage validates status, limit bounds, and options shape',
  );

  check(
    await rejectsWith(() => handlers.resolveTriage('tri-3', 'pending'), isValidationError) &&
      await rejectsWith(() => handlers.resolveTriage('', 'approved'), isValidationError) &&
      await rejectsWith(() => handlers.resolveTriage('tri-3', 'nope'), isValidationError),
    'IPC resolveTriage rejects invalid id or non-terminal resolution',
  );
  const ipcResolved = await handlers.resolveTriage('tri-3', 'approved');
  const thrAfterResolve = reopened.getThread('thr-1')!;
  check(
    ipcResolved.status === 'approved' &&
      (await handlers.getStatus()).pendingTriageCount === 0 &&
      thrAfterResolve.triageStatus === 'triaged' &&
      thrAfterResolve.lastTriagedDate === thrAfterResolve.lastDate,
    'IPC resolveTriage resolves pending item and transitions queued thread to triaged with lastTriagedDate = lastDate',
  );

  check(
    (await handlers.listThreads({ linkedProjectId: 'proj-1' })).length === 1 &&
      (await handlers.listThreads({ includeIgnored: true })).length === 2,
    'IPC listThreads supports filtering and includeIgnored',
  );
  check(
    await rejectsWith(() => handlers.listThreads({ includeIgnored: 'yes' }), isValidationError) &&
      await rejectsWith(() => handlers.listThreads({ accountId: '' }), isValidationError) &&
      await rejectsWith(() => handlers.listThreads({ limit: -5 }), isValidationError),
    'IPC listThreads validates filter arguments',
  );

  check(
    (await handlers.getThreadMessages('thr-1')).length === 2,
    'IPC getThreadMessages returns thread messages',
  );
  check(
    await rejectsWith(() => handlers.getThreadMessages(''), isValidationError) &&
      await rejectsWith(() => handlers.getThreadMessages(null), isValidationError),
    'IPC getThreadMessages rejects empty or non-string threadId',
  );

  // ---------- IPC linkThread & sendReply ----------
  const linked = await handlers.linkThread('thr-1', { projectId: 'proj-2', jobId: 'job-9000' });
  check(
    linked.linkedProjectId === 'proj-2' &&
      linked.linkedJobId === 'job-9000' &&
      linked.ignored === false &&
      reopened.getThread('thr-1')?.linkedProjectId === 'proj-2',
    'IPC linkThread updates thread project/job links and persists them in LocalDb',
  );
  const unlinked = await handlers.linkThread('thr-1', { projectId: null, ignored: true });
  check(
    unlinked.linkedProjectId === null &&
      unlinked.linkedJobId === 'job-9000' &&
      unlinked.ignored === true,
    'IPC linkThread clears nullable links and preserves omitted fields',
  );
  await handlers.linkThread('thr-1', { projectId: 'proj-1', jobId: 'job-2243', ignored: false });
  check(
    await rejectsWith(() => handlers.linkThread('thr-missing', { projectId: 'proj-1' }), isDbError('NOT_FOUND')),
    'IPC linkThread throws LocalDbError(NOT_FOUND) for unknown threadId',
  );
  check(
    await rejectsWith(() => handlers.linkThread('', { projectId: 'proj-1' }), isValidationError) &&
      await rejectsWith(() => handlers.linkThread('thr-1', 'bad'), isValidationError) &&
      await rejectsWith(() => handlers.linkThread('thr-1', { projectId: '' }), isValidationError) &&
      await rejectsWith(() => handlers.linkThread('thr-1', { ignored: 'yes' }), isValidationError),
    'IPC linkThread validates threadId and link fields',
  );

  check(
    await rejectsWith(() => handlers.sendReply({ threadId: '', bodyText: 'Hi' }), isValidationError) &&
      await rejectsWith(() => handlers.sendReply({ threadId: 'thr-1', bodyText: '   ' }), isValidationError) &&
      await rejectsWith(() => handlers.sendReply({ threadId: 'thr-1', bodyText: 'Hi', inReplyTo: '' }), isValidationError),
    'IPC sendReply validates threadId, bodyText, and optional inReplyTo',
  );
  check(
    await rejectsWith(
      () => handlers.sendReply({ threadId: 'thr-1', bodyText: 'Sounds good' }),
      (err): err is Error => err instanceof Error && /not configured/i.test(err.message),
    ),
    'IPC sendReply fails clearly when no onSendReply handler is configured',
  );
  const sentReplies: Array<{ threadId: string; bodyText: string; inReplyTo?: string }> = [];
  const replyHandlers = createIpcHandlers(
    reopened,
    { version: '1.0.0-test', dbPath },
    {
      onSendReply: async (input) => {
        sentReplies.push(input);
        return { messageId: 'msg-sent-1', threadId: input.threadId };
      },
    },
  );
  const sent = await replyHandlers.sendReply({
    threadId: 'thr-1',
    bodyText: 'See you Thursday morning.',
    inReplyTo: 'msg-1',
  });
  check(
    sent.messageId === 'msg-sent-1' &&
      sent.threadId === 'thr-1' &&
      sentReplies.length === 1 &&
      sentReplies[0].inReplyTo === 'msg-1',
    'IPC sendReply delegates validated payload to onSendReply callback',
  );

  // ---------- IPC MCP, Gmail config/sync, Mirror sync & Db snapshot ----------
  const defaultMcp = await handlers.getMcpInfo();
  check(
    defaultMcp.running === false &&
      defaultMcp.url === null &&
      defaultMcp.token === null &&
      defaultMcp.port === null,
    'IPC getMcpInfo returns inactive defaults when no hook is wired',
  );

  const defaultGmail = await handlers.getGmailConfig();
  check(
    defaultGmail.clientId === '' &&
      defaultGmail.hasClientSecret === false &&
      defaultGmail.connectedEmail === 'dana@example.com' &&
      defaultGmail.syncing === false,
    'IPC getGmailConfig reads persisted gmailClientId and connected account from LocalDb',
  );

  const savedCfg = await handlers.setGmailConfig({
    clientId: '  desktop-client-123.apps.googleusercontent.com  ',
    clientSecret: '  secret-xyz  ',
  });
  check(
    savedCfg.clientId === 'desktop-client-123.apps.googleusercontent.com' &&
      savedCfg.hasClientSecret === true &&
      reopened.getSetting('gmailClientId') === 'desktop-client-123.apps.googleusercontent.com',
    'IPC setGmailConfig trims and persists clientId',
  );
  check(
    await rejectsWith(() => handlers.setGmailConfig({ clientId: '' }), isValidationError) &&
      await rejectsWith(() => handlers.setGmailConfig({ clientId: 'ok', clientSecret: 123 }), isValidationError) &&
      await rejectsWith(() => handlers.setGmailConfig({ clientId: 'bad\0id' }), isValidationError) &&
      await rejectsWith(() => handlers.setGmailConfig('not-an-object'), isValidationError),
    'IPC setGmailConfig rejects invalid clientId, clientSecret, or payload shape',
  );

  check(
    await rejectsWith(
      () => handlers.connectGmail(),
      (err): err is Error => err instanceof Error && /not configured/i.test(err.message),
    ) &&
      await rejectsWith(
        () => handlers.syncGmailNow(),
        (err): err is Error => err instanceof Error && /not configured/i.test(err.message),
      ) &&
      await rejectsWith(
        () => handlers.syncMirrorNow({ db: { companyName: 'Test' } }),
        (err): err is Error => err instanceof Error && /not configured/i.test(err.message),
      ),
    'IPC connectGmail, syncGmailNow, and syncMirrorNow fail clearly when hooks are not wired',
  );

  check(
    await rejectsWith(() => handlers.syncMirrorNow('bad'), isValidationError) &&
      await rejectsWith(() => handlers.syncMirrorNow({ db: null }), isValidationError) &&
      await rejectsWith(() => handlers.syncMirrorNow({ db: [] }), isValidationError) &&
      await rejectsWith(() => handlers.pushDbSnapshot({}), isValidationError) &&
      await rejectsWith(() => handlers.pushDbSnapshot({ db: 'nope' }), isValidationError),
    'IPC syncMirrorNow and pushDbSnapshot validate snapshot.db is a plain object',
  );

  const pushedDefault = await handlers.pushDbSnapshot({ db: { companyName: 'Test' } });
  check(pushedDefault.ok === true, 'IPC pushDbSnapshot succeeds with default no-op when unhooked');

  let pushedSnapshots = 0;
  const hookedHandlers = createIpcHandlers(
    reopened,
    { version: '1.0.0-test', dbPath },
    {
      onGetMcpInfo: () => ({
        running: true,
        url: 'http://127.0.0.1:43120/mcp',
        token: 'tok-abc',
        port: 43120,
      }),
      onGetMailSyncProgress: () => ({
        active: true,
        provider: 'imap',
        phase: 'downloading',
        folder: 'INBOX',
        processed: 12,
        total: 40,
        messagesSynced: 0,
        threadsSynced: 0,
        ignoredSkipped: 3,
        startedAt: '2026-12-01T12:00:00.000Z',
        finishedAt: null,
        error: null,
      }),
      onConnectGmail: async () => ({ email: 'dana@example.com' }),
      onDisconnectGmail: async () => ({ ok: true }),
      onSyncGmailNow: async () => ({ messagesSynced: 4, threadsSynced: 2, cursor: 'hist-200' }),
      onSyncMirrorNow: async () => ({
        written: 3,
        removed: 1,
        unchanged: 10,
        workspacePath: validWorkspace,
      }),
      onPushDbSnapshot: async () => {
        pushedSnapshots++;
        return { ok: true };
      },
    },
  );

  const liveMcp = await hookedHandlers.getMcpInfo();
  const liveProgress = await hookedHandlers.getMailSyncProgress();
  const connectedRes = await hookedHandlers.connectGmail();
  const syncedRes = await hookedHandlers.syncGmailNow();
  const mirroredRes = await hookedHandlers.syncMirrorNow({ db: { jobs: [] } });
  const pushedRes = await hookedHandlers.pushDbSnapshot({ db: { jobs: [] } });
  check(
    liveMcp.running === true &&
      liveMcp.port === 43120 &&
      liveProgress.active === true &&
      liveProgress.provider === 'imap' &&
      liveProgress.phase === 'downloading' &&
      liveProgress.folder === 'INBOX' &&
      liveProgress.processed === 12 &&
      liveProgress.total === 40 &&
      liveProgress.ignoredSkipped === 3 &&
      connectedRes.email === 'dana@example.com' &&
      syncedRes.messagesSynced === 4 &&
      syncedRes.cursor === 'hist-200' &&
      mirroredRes.written === 3 &&
      mirroredRes.workspacePath === validWorkspace &&
      pushedRes.ok === true &&
      pushedSnapshots === 1,
    'IPC hooks delegate getMcpInfo, getMailSyncProgress, connectGmail, syncGmailNow, syncMirrorNow, and pushDbSnapshot',
  );

  // Default disconnectGmail removes gmail accounts from LocalDb
  const discRes = await handlers.disconnectGmail();
  check(
    discRes.ok === true && reopened.listAccounts().filter((a) => a.provider === 'gmail').length === 0,
    'IPC disconnectGmail removes gmail accounts from LocalDb when unhooked',
  );

  // ---------- v2: Triage status lifecycle, multi-record links, rules & new IPC handlers ----------
  {
    // After linkThread toggled ignored: true -> false earlier, thr-1 restored from ignored -> new
    const thrState = reopened.getThread('thr-1')!;
    check(
      thrState.triageStatus === 'new' && thrState.ignored === false,
      'linkThread(ignored: false) restores an ignored thread back to triageStatus=new',
    );

    // Multi-record links across all 5 collections + legacy column mirroring
    const linkTask = await handlers.linkThreadRecord({
      threadId: 'thr-1',
      collection: 'tasks',
      recordId: 't-100',
    });
    const linkPerson = await handlers.linkThreadRecord({
      threadId: 'thr-1',
      collection: 'people',
      recordId: 'person-7',
    });
    const linkAccount = await handlers.linkThreadRecord({
      threadId: 'thr-1',
      collection: 'accounts',
      recordId: 'acct-v1',
    });
    const linkProj2 = await handlers.linkThreadRecord({
      threadId: 'thr-1',
      collection: 'projects',
      recordId: 'proj-2',
    });
    // Idempotent duplicate link
    const linkProj2Dup = await handlers.linkThreadRecord({
      threadId: 'thr-1',
      collection: 'projects',
      recordId: 'proj-2',
    });
    const allLinks = await handlers.listThreadLinks('thr-1');
    check(
      linkTask.collection === 'tasks' &&
        linkPerson.collection === 'people' &&
        linkAccount.collection === 'accounts' &&
        linkProj2.linkedAt === linkProj2Dup.linkedAt &&
        allLinks.some((l) => l.collection === 'projects' && l.recordId === 'proj-1') &&
        allLinks.some((l) => l.collection === 'projects' && l.recordId === 'proj-2') &&
        allLinks.some((l) => l.collection === 'jobs' && l.recordId === 'job-2243') &&
        allLinks.some((l) => l.collection === 'tasks' && l.recordId === 't-100') &&
        allLinks.some((l) => l.collection === 'people' && l.recordId === 'person-7') &&
        allLinks.some((l) => l.collection === 'accounts' && l.recordId === 'acct-v1'),
      'IPC linkThreadRecord supports all 5 collections idempotently and listThreadLinks returns all links',
    );

    const linkedByPeople = await handlers.listLinkedThreadsForRecord({ collection: 'people', recordId: 'person-7' });
    const unhookedCandidates = await handlers.listCandidateThreadsForRecord({
      collection: 'jobs',
      recordId: 'job-2243',
    });
    const candidateHookHandlers = createIpcHandlers(
      reopened,
      { version: '1.0.0-test', dbPath },
      {
        onListCandidateThreadsForRecord: (input) => [
          {
            thread: reopened.getThread('thr-1')!,
            matchedEmails: [`matched-${input.collection}@example.com`],
            candidate: true,
          },
        ],
      },
    );
    const hookedCandidates = await candidateHookHandlers.listCandidateThreadsForRecord({
      collection: 'jobs',
      recordId: 'job-2243',
      limit: 5,
    });
    check(
      (await handlers.listThreads({ linkedProjectId: 'proj-2' })).length === 1 &&
        (await handlers.listThreads({ linkedCollection: 'tasks', linkedRecordId: 't-100' })).length === 1 &&
        linkedByPeople.length === 1 &&
        (await handlers.listLinkedThreadsForRecord({ collection: 'accounts', recordId: 'acct-v1', limit: 10 })).length === 1 &&
        unhookedCandidates.length === 0 &&
        hookedCandidates.length === 1 &&
        hookedCandidates[0].candidate === true &&
        hookedCandidates[0].matchedEmails[0] === 'matched-jobs@example.com',
      'listThreads, listLinkedThreadsForRecord, and listCandidateThreadsForRecord work across collections and delegate cleanly',
    );

    // Unlinking primary project falls back linkedProjectId to remaining project link, then null
    await handlers.unlinkThreadRecord({ threadId: 'thr-1', collection: 'projects', recordId: 'proj-1' });
    const afterFirstUnlink = reopened.getThread('thr-1')!;
    await handlers.unlinkThreadRecord({ threadId: 'thr-1', collection: 'projects', recordId: 'proj-2' });
    const afterSecondUnlink = reopened.getThread('thr-1')!;
    check(
      afterFirstUnlink.linkedProjectId === 'proj-2' && afterSecondUnlink.linkedProjectId === null,
      'unlinkThreadRecord mirrors remaining project link onto linked_project_id and clears to null when none remain',
    );

    // markThreadTriaged & triageStatus filter
    reopened.upsertThread({
      threadId: 'thr-new-1',
      accountId: 'acct-1',
      subject: 'Permit update',
      lastDate: '2026-12-01T15:00:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    check(
      (await handlers.listThreads({ triageStatus: 'new' })).some((t) => t.threadId === 'thr-new-1') &&
        (await handlers.listThreads({ triageStatus: 'ignored' })).some((t) => t.threadId === 'thr-2'),
      'listThreads filters by triageStatus including new and ignored',
    );
    const triaged = await handlers.markThreadTriaged('thr-new-1');
    check(
      triaged.triageStatus === 'triaged' && triaged.lastTriagedDate === '2026-12-01T15:00:00.000Z',
      'IPC markThreadTriaged sets triageStatus=triaged and lastTriagedDate=lastDate',
    );
    check(
      await rejectsWith(() => handlers.markThreadTriaged('thr-missing'), isDbError('NOT_FOUND')),
      'IPC markThreadTriaged throws NOT_FOUND for unknown threadId',
    );

    // Mail rules: pure matching + priority + retroactive ignore + IPC CRUD
    check(
      extractSenderEmail('Promo Team <Deals@Promo.Example>') === 'deals@promo.example' &&
        extractSenderDomain('Promo Team <Deals@Promo.Example>') === 'promo.example',
      'extractSenderEmail and extractSenderDomain parse display-name and bare addresses cleanly',
    );
    const rIgnoreDomain = {
      id: 'r-ign',
      matchType: 'sender_domain' as const,
      matchValue: '@promo.example',
      action: 'ignore' as const,
      target: {},
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rAutoLink = {
      id: 'r-link',
      matchType: 'sender_email' as const,
      matchValue: 'deals@promo.example',
      action: 'auto_link' as const,
      target: { collection: 'projects', recordId: 'proj-1' },
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rSubject = {
      id: 'r-sub',
      matchType: 'subject_contains' as const,
      matchValue: 'FLASHING',
      action: 'ignore' as const,
      target: {},
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rUnsub = {
      id: 'r-unsub',
      matchType: 'list_unsubscribe' as const,
      matchValue: '*',
      action: 'ignore' as const,
      target: {},
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rKeepVendor = {
      id: 'r-keep',
      matchType: 'sender_domain' as const,
      matchValue: 'vendorportal.example',
      action: 'keep' as const,
      target: {},
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rLinkVendor = {
      id: 'r-link-vendor',
      matchType: 'sender_domain' as const,
      matchValue: 'vendorportal.example',
      action: 'auto_link' as const,
      target: { collection: 'jobs', recordId: 'j6' },
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    check(
      matchesMailRule(rIgnoreDomain, { fromAddr: 'Deals <deals@promo.example>', subject: 'Hi' }) &&
        matchesMailRule(rSubject, { fromAddr: 'a@b.com', subject: 'Window flashing spec' }) &&
        matchesMailRule(rUnsub, {
          fromAddr: 'news@x.com',
          subject: 'Digest',
          listUnsubscribe: '<mailto:unsub@x.com>',
        }) &&
        !matchesMailRule(rUnsub, { fromAddr: 'news@x.com', subject: 'Digest', listUnsubscribe: null }) &&
        evaluateMailRules([rAutoLink, rIgnoreDomain], {
          fromAddr: 'Deals <deals@promo.example>',
          subject: 'Sale',
        })?.id === 'r-ign' &&
        evaluateMailRules([rUnsub, rLinkVendor, rKeepVendor], {
          fromAddr: 'Portal <notices@vendorportal.example>',
          subject: 'Submittal approved',
          listUnsubscribe: '<https://vendorportal.example/unsub>',
        })?.id === 'r-keep',
      'matchesMailRule covers all 4 match types and evaluateMailRules prioritizes keep > ignore > auto_link',
    );

    // To-and-From participant matching: auto_link checks fromAddr + toAddrs + ccAddrs (including comma-joined),
    // while ignore and keep stay strictly fromAddr-only
    const rAutoLinkRichard = {
      id: 'r-link-richard',
      matchType: 'sender_email' as const,
      matchValue: 'richard@natoma.example',
      action: 'auto_link' as const,
      target: { collection: 'jobs', recordId: 'job-natoma' },
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rAutoLinkSteinerDomain = {
      id: 'r-link-steiner-dom',
      matchType: 'sender_domain' as const,
      matchValue: 'steiner.example',
      action: 'auto_link' as const,
      target: { collection: 'jobs', recordId: 'job-steiner' },
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const rIgnoreMutedEmail = {
      id: 'r-ign-muted-person',
      matchType: 'sender_email' as const,
      matchValue: 'muted@noise.example',
      action: 'ignore' as const,
      target: {},
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    check(
      matchesMailRule(rAutoLinkRichard, {
        fromAddr: 'Dana Cole <dana@example.com>',
        toAddrs: ['Richard Chen <richard@natoma.example>'],
        ccAddrs: [],
        subject: 'Framing update',
      }) &&
        matchesMailRule(rAutoLinkRichard, {
          fromAddr: 'Dana Cole <dana@example.com>',
          toAddrs: ['alex@example.com'],
          ccAddrs: ['"Chen, Richard" <RICHARD@natoma.example>, pm@example.com'],
          subject: 'Schedule note',
        }) &&
        matchesMailRule(rAutoLinkSteinerDomain, {
          fromAddr: 'dana@example.com',
          toAddrs: ['James <james@steiner.example>, Casey <casey@steiner.example>'],
          ccAddrs: [],
          subject: 'Cabinet review',
        }) &&
        !matchesMailRule(rIgnoreMutedEmail, {
          fromAddr: 'Dana Cole <dana@example.com>',
          toAddrs: ['muted@noise.example'],
          ccAddrs: ['muted@noise.example'],
          subject: 'Client thread with muted CC',
        }) &&
        !matchesMailRule(rIgnoreDomain, {
          fromAddr: 'Dana Cole <dana@example.com>',
          toAddrs: ['deals@promo.example'],
          ccAddrs: ['sales@promo.example'],
          subject: 'Outgoing to promo domain',
        }) &&
        !matchesMailRule(rKeepVendor, {
          fromAddr: 'other@example.com',
          toAddrs: ['notices@vendorportal.example'],
          ccAddrs: ['notices@vendorportal.example'],
          subject: 'Keep stays fromAddr-only',
        }),
      'auto_link matches toAddrs/ccAddrs (including comma-joined strings), while ignore and keep remain fromAddr-only',
    );

    const keptClassified = classifyMailCandidate([rUnsub, rLinkVendor, rKeepVendor], {
      fromAddr: 'Portal <notices@vendorportal.example>',
      subject: 'Submittal approved',
      listUnsubscribe: '<https://vendorportal.example/unsub>',
    });
    const ignoredClassified = classifyMailCandidate([rUnsub, rAutoLink, rIgnoreDomain], {
      fromAddr: 'Deals <deals@promo.example>',
      subject: 'Sale',
      listUnsubscribe: 'bulk:promotions',
    });
    check(
      !keptClassified.ignored &&
        keptClassified.keptBy?.id === 'r-keep' &&
        keptClassified.autoLinks.length === 1 &&
        keptClassified.autoLinks[0].collection === 'jobs' &&
        keptClassified.autoLinks[0].recordId === 'j6' &&
        ignoredClassified.ignored &&
        ignoredClassified.ignoredBy?.id === 'r-unsub' &&
        ignoredClassified.autoLinks.length === 0,
      'classifyMailCandidate keeps allowlisted senders (preserving autoLinks) and mutes unprotected bulk mail',
    );

    check(
      resolveBulkUnsubscribeMarker({ listUnsubscribe: '<https://x/unsub>', precedence: 'bulk' }) === '<https://x/unsub>' &&
        resolveBulkUnsubscribeMarker({ precedence: 'bulk' }) === 'bulk:precedence' &&
        resolveBulkUnsubscribeMarker({ precedence: 'List' }) === 'bulk:precedence' &&
        resolveBulkUnsubscribeMarker({ precedence: 'junk' }) === 'bulk:precedence' &&
        resolveBulkUnsubscribeMarker({ autoSubmitted: 'auto-generated' }) === 'bulk:auto-submitted' &&
        resolveBulkUnsubscribeMarker({ autoSubmitted: 'no' }) === null &&
        resolveBulkUnsubscribeMarker({ gmailLabels: ['INBOX', 'CATEGORY_PROMOTIONS'] }) === 'bulk:promotions' &&
        resolveBulkUnsubscribeMarker({ gmailLabels: ['INBOX', 'CATEGORY_SOCIAL'] }) === 'bulk:social' &&
        resolveBulkUnsubscribeMarker({ gmailLabels: ['INBOX', 'CATEGORY_FORUMS'] }) === 'bulk:forums' &&
        resolveBulkUnsubscribeMarker({ gmailLabels: ['INBOX', 'CATEGORY_PERSONAL'] }) === null,
      'resolveBulkUnsubscribeMarker preserves List-Unsubscribe and maps bulk/auto-submitted/Gmail category signals',
    );

    // Retroactive ignore rule via IPC addMailRule ignores matching thread & dismisses its pending proposal
    reopened.upsertThread({
      threadId: 'thr-spam-1',
      accountId: 'acct-1',
      subject: 'Black Friday Tool Blowout',
      lastDate: '2026-12-01T16:00:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    reopened.upsertMessage({
      messageId: 'msg-spam-1',
      sourceRef: 'msg:spam00000000000000000001',
      threadId: 'thr-spam-1',
      accountId: 'acct-1',
      fromAddr: 'Marketing <offers@spamtools.example>',
      toAddrs: ['dana@example.com'],
      ccAddrs: [],
      date: '2026-12-01T16:00:00.000Z',
      direction: 'inbound',
      snippet: 'Save 50% today',
      bodyText: 'Save 50% today',
      attachments: [],
      rfcMessageId: '<spam-1@spamtools.example>',
      listUnsubscribe: '<https://spamtools.example/unsub>',
    });
    reopened.insertTriageItem({
      id: 'tri-spam-1',
      proposedBy: 'agent',
      messageId: 'msg-spam-1',
      sourceRef: 'msg:spam00000000000000000001',
      kind: 'other',
      target: {},
      payload: {},
      rationale: 'Promo email',
      bucket: 'unmatched',
      summary: 'Tool promo',
    });
    check(
      reopened.getThread('thr-spam-1')?.triageStatus === 'queued' &&
        reopened.listTriageItems({ status: 'pending' })[0]?.bucket === 'unmatched' &&
        reopened.listTriageItems({ status: 'pending' })[0]?.summary === 'Tool promo',
      'insertTriageItem stores bucket/summary and transitions thread triageStatus to queued',
    );

    const addedRule = await handlers.addMailRule({
      matchType: 'sender_domain',
      matchValue: 'spamtools.example',
      action: 'ignore',
    });
    check(
      addedRule.threadsIgnored === 1 &&
        addedRule.proposalsDismissed === 1 &&
        reopened.getThread('thr-spam-1')?.ignored === true &&
        reopened.getThread('thr-spam-1')?.triageStatus === 'ignored' &&
        reopened.pendingTriageCount() === 0 &&
        (await handlers.listMailRules()).some((r) => r.id === addedRule.rule.id),
      'IPC addMailRule persists rule and retroactively ignores matching threads + dismisses pending proposals',
    );

    // applyRuleRetroactively is idempotent on already-ignored threads
    const secondRetro = applyRuleRetroactively(reopened, addedRule.rule);
    check(
      secondRetro.threadsIgnored === 0 && secondRetro.proposalsDismissed === 0,
      'applyRuleRetroactively does not re-ignore already ignored threads',
    );

    await handlers.deleteMailRule(addedRule.rule.id);
    check(
      (await handlers.listMailRules()).every((r) => r.id !== addedRule.rule.id),
      'IPC deleteMailRule removes persisted rule',
    );

    // Keep rule protects matching threads from retroactive ignore AND restores already-ignored threads
    reopened.upsertThread({
      threadId: 'thr-portal-keep',
      accountId: 'acct-1',
      subject: 'Procore RFI #42 updated',
      lastDate: '2026-12-01T17:00:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    reopened.upsertMessage({
      messageId: 'msg-portal-keep',
      sourceRef: 'msg:portal0000000000000001',
      threadId: 'thr-portal-keep',
      accountId: 'acct-1',
      fromAddr: 'Procore <notifications@procore.example>',
      toAddrs: ['dana@example.com'],
      ccAddrs: [],
      date: '2026-12-01T17:00:00.000Z',
      direction: 'inbound',
      snippet: 'RFI #42 response posted',
      bodyText: 'RFI #42 response posted',
      attachments: [],
      rfcMessageId: '<rfi-42@procore.example>',
      listUnsubscribe: '<https://procore.example/unsubscribe>',
    });
    reopened.upsertThread({
      threadId: 'thr-newsletter-mute',
      accountId: 'acct-1',
      subject: 'Weekly industry newsletter',
      lastDate: '2026-12-01T17:05:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    reopened.upsertMessage({
      messageId: 'msg-newsletter-mute',
      sourceRef: 'msg:news000000000000000001',
      threadId: 'thr-newsletter-mute',
      accountId: 'acct-1',
      fromAddr: 'Digest <news@industrydigest.example>',
      toAddrs: ['dana@example.com'],
      ccAddrs: [],
      date: '2026-12-01T17:05:00.000Z',
      direction: 'inbound',
      snippet: 'Top 10 trends',
      bodyText: 'Top 10 trends',
      attachments: [],
      rfcMessageId: '<digest-1@industrydigest.example>',
      listUnsubscribe: '<https://industrydigest.example/unsub>',
    });

    const keepPortal = await handlers.addMailRule({
      matchType: 'sender_domain',
      matchValue: 'procore.example',
      action: 'keep',
    });
    const muteNewsletters = await handlers.addMailRule({
      matchType: 'list_unsubscribe',
      matchValue: '*',
      action: 'ignore',
    });
    check(
      keepPortal.rule.action === 'keep' &&
        muteNewsletters.threadsIgnored === 1 &&
        reopened.getThread('thr-portal-keep')?.ignored === false &&
        reopened.getThread('thr-portal-keep')?.triageStatus === 'new' &&
        reopened.getThread('thr-newsletter-mute')?.ignored === true &&
        reopened.getThread('thr-newsletter-mute')?.triageStatus === 'ignored',
      'Existing keep rule protects matching thread from retroactive list_unsubscribe:* ignore rule',
    );

    // Adding a keep rule after a thread was muted restores it retroactively (and is idempotent)
    const keepDigest = await handlers.addMailRule({
      matchType: 'sender_domain',
      matchValue: 'industrydigest.example',
      action: 'keep',
    });
    const keepDigestAgain = applyRuleRetroactively(reopened, keepDigest.rule);
    check(
      keepDigest.threadsUnignored === 1 &&
        reopened.getThread('thr-newsletter-mute')?.ignored === false &&
        reopened.getThread('thr-newsletter-mute')?.triageStatus === 'new' &&
        keepDigestAgain.threadsUnignored === 0,
      'Adding a keep rule retroactively restores matching muted threads and is idempotent',
    );

    await handlers.deleteMailRule(keepPortal.rule.id);
    await handlers.deleteMailRule(muteNewsletters.rule.id);
    await handlers.deleteMailRule(keepDigest.rule.id);

    // Retroactive auto_link links existing inbound + outbound threads to/from a person and returns threadsLinked
    reopened.upsertThread({
      threadId: 'thr-richard-in',
      accountId: 'acct-1',
      subject: '538 Natoma site questions',
      lastDate: '2026-12-01T18:00:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    reopened.upsertMessage({
      messageId: 'msg-richard-in',
      sourceRef: 'msg:richard000000000000001',
      threadId: 'thr-richard-in',
      accountId: 'acct-1',
      fromAddr: 'Richard <richard@natoma.example>',
      toAddrs: ['dana@example.com'],
      ccAddrs: [],
      date: '2026-12-01T18:00:00.000Z',
      direction: 'inbound',
      snippet: 'Quick question about the stair rail',
      bodyText: 'Quick question about the stair rail',
      attachments: [],
    });
    reopened.upsertThread({
      threadId: 'thr-richard-out',
      accountId: 'acct-1',
      subject: '538 Natoma weekly update',
      lastDate: '2026-12-01T18:10:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: false,
    });
    reopened.upsertMessage({
      messageId: 'msg-richard-out',
      sourceRef: 'msg:richard000000000000002',
      threadId: 'thr-richard-out',
      accountId: 'acct-1',
      fromAddr: 'Dana Cole <dana@example.com>',
      toAddrs: ['alex@example.com'],
      ccAddrs: ['Richard <richard@natoma.example>'],
      date: '2026-12-01T18:10:00.000Z',
      direction: 'outbound',
      snippet: 'Sharing weekly photos',
      bodyText: 'Sharing weekly photos',
      attachments: [],
    });
    reopened.upsertThread({
      threadId: 'thr-richard-ignored',
      accountId: 'acct-1',
      subject: 'Ignored thread with Richard',
      lastDate: '2026-12-01T18:15:00.000Z',
      linkedProjectId: null,
      linkedJobId: null,
      ignored: true,
    });
    reopened.upsertMessage({
      messageId: 'msg-richard-ignored',
      sourceRef: 'msg:richard000000000000003',
      threadId: 'thr-richard-ignored',
      accountId: 'acct-1',
      fromAddr: 'Richard <richard@natoma.example>',
      toAddrs: ['dana@example.com'],
      ccAddrs: [],
      date: '2026-12-01T18:15:00.000Z',
      direction: 'inbound',
      snippet: 'Old ignored note',
      bodyText: 'Old ignored note',
      attachments: [],
    });

    const addedAutoLink = await handlers.addMailRule({
      matchType: 'sender_email',
      matchValue: 'richard@natoma.example',
      action: 'auto_link',
      target: { collection: 'jobs', recordId: 'job-538' },
    });
    const autoLinkRetroAgain = applyRuleRetroactively(reopened, addedAutoLink.rule);
    check(
      addedAutoLink.threadsLinked === 2 &&
        reopened.getThread('thr-richard-in')?.linkedJobId === 'job-538' &&
        reopened.getThread('thr-richard-out')?.linkedJobId === 'job-538' &&
        reopened.listThreadLinks('thr-richard-in').some((l) => l.collection === 'jobs' && l.recordId === 'job-538') &&
        reopened.listThreadLinks('thr-richard-out').some((l) => l.collection === 'jobs' && l.recordId === 'job-538') &&
        reopened.getThread('thr-richard-ignored')?.linkedJobId === null &&
        autoLinkRetroAgain.threadsLinked === 0,
      'IPC addMailRule(auto_link) retroactively links existing inbound + outbound threads to/from person, skips ignored threads, and is idempotent',
    );
    await handlers.deleteMailRule(addedAutoLink.rule.id);

    // IPC validation checks for all new handlers
    check(
      await rejectsWith(
        () => handlers.addMailRule({ matchType: 'bogus', matchValue: 'x', action: 'ignore' }),
        isValidationError,
      ) &&
        await rejectsWith(
          () => handlers.addMailRule({ matchType: 'sender_email', matchValue: '', action: 'ignore' }),
          isValidationError,
        ) &&
        await rejectsWith(
          () =>
            handlers.addMailRule({
              matchType: 'sender_email',
              matchValue: 'a@b.com',
              action: 'auto_link',
              target: { collection: 'invalid', recordId: '1' },
            }),
          isValidationError,
        ) &&
        await rejectsWith(() => handlers.deleteMailRule(''), isValidationError) &&
        await rejectsWith(
          () => handlers.linkThreadRecord({ threadId: 'thr-1', collection: 'bogus', recordId: '1' }),
          isValidationError,
        ) &&
        await rejectsWith(
          () => handlers.unlinkThreadRecord({ threadId: '', collection: 'jobs', recordId: 'j1' }),
          isValidationError,
        ) &&
        await rejectsWith(() => handlers.listThreadLinks(''), isValidationError) &&
        await rejectsWith(
          () => handlers.listLinkedThreadsForRecord({ collection: 'jobs', recordId: '', limit: 10 }),
          isValidationError,
        ) &&
        await rejectsWith(
          () => handlers.listCandidateThreadsForRecord({ collection: 'bogus', recordId: 'j1' }),
          isValidationError,
        ) &&
        await rejectsWith(
          () => handlers.listCandidateThreadsForRecord({ collection: 'jobs', recordId: '', limit: 10 }),
          isValidationError,
        ) &&
        await rejectsWith(
          () => handlers.listCandidateThreadsForRecord({ collection: 'jobs', recordId: 'j1', limit: 0 }),
          isValidationError,
        ) &&
        await rejectsWith(() => handlers.markThreadTriaged(''), isValidationError) &&
        await rejectsWith(() => handlers.listThreads({ triageStatus: 'bogus' }), isValidationError) &&
        await rejectsWith(() => handlers.listThreads({ linkedCollection: 'bogus' }), isValidationError) &&
        await rejectsWith(() => handlers.importMailSyncState('not-an-array'), isValidationError) &&
        await rejectsWith(() => handlers.importMailSyncState([{ kind: 'bad' }]), isValidationError),
      'IPC validation rejects malformed inputs across all new mail rules, thread links, triageStatus, and mail sync channels',
    );
  }

  // ---------- v1 -> v2 SQLite migration test on a real v1-schema database ----------
  {
    const v1Dir = join(root, 'v1-upgrade');
    const v1Path = join(v1Dir, 'local.db');
    mkdirSync(v1Dir, { recursive: true, mode: 0o700 });
    const legacy = new DatabaseSync(v1Path);
    legacy.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'initial_schema', '2026-11-01T00:00:00.000Z');
      CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, sync_cursor TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE mail_threads (thread_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, subject TEXT NOT NULL, last_date TEXT NOT NULL, linked_project_id TEXT, linked_job_id TEXT, ignored INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE mail_messages (message_id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, thread_id TEXT NOT NULL, account_id TEXT NOT NULL, from_addr TEXT NOT NULL, to_addrs_json TEXT NOT NULL, cc_addrs_json TEXT NOT NULL, date TEXT NOT NULL, direction TEXT NOT NULL, snippet TEXT NOT NULL, body_text TEXT NOT NULL, attachments_json TEXT NOT NULL);
      CREATE TABLE triage_items (id TEXT PRIMARY KEY, status TEXT NOT NULL, proposed_by TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES mail_messages(message_id) ON DELETE CASCADE, source_ref TEXT NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL, payload_json TEXT NOT NULL, rationale TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      INSERT INTO mail_threads VALUES ('v1-linked', 'acct-1', 'Linked thread', '2026-11-10T10:00:00.000Z', 'p1', 'j6', 0);
      INSERT INTO mail_threads VALUES ('v1-ignored', 'acct-1', 'Spam thread', '2026-11-10T11:00:00.000Z', NULL, NULL, 1);
      INSERT INTO mail_threads VALUES ('v1-queued', 'acct-1', 'Queued thread', '2026-11-10T12:00:00.000Z', NULL, NULL, 0);
      INSERT INTO mail_messages VALUES ('v1-msg-q', 'msg:000000000000000000000001', 'v1-queued', 'acct-1', 'sub@example.com', '["dana@example.com"]', '[]', '2026-11-10T12:00:00.000Z', 'inbound', 'Need review', 'Need review body', '[]');
      INSERT INTO triage_items VALUES ('v1-tri-1', 'pending', 'agent', 'v1-msg-q', 'msg:000000000000000000000001', 'log_note', '{}', '{"body":"Need review"}', 'Pending item', '2026-11-10T12:05:00.000Z', NULL);
    `);
    legacy.close();

    const migrated = openLocalDb(v1Path);
    try {
      const tLinked = migrated.getThread('v1-linked');
      const tIgnored = migrated.getThread('v1-ignored');
      const tQueued = migrated.getThread('v1-queued');
      const links = migrated.listThreadLinks('v1-linked');
      const v1Tri = migrated.listTriageItems({ status: 'pending' })[0];
      const v1Msg = migrated.getMessage('v1-msg-q');
      check(
        tLinked?.triageStatus === 'new' &&
          tLinked.lastTriagedDate === null &&
          tIgnored?.triageStatus === 'ignored' &&
          tIgnored.ignored === true &&
          tQueued?.triageStatus === 'queued' &&
          links.some((l) => l.collection === 'projects' && l.recordId === 'p1') &&
          links.some((l) => l.collection === 'jobs' && l.recordId === 'j6') &&
          v1Tri?.bucket === 'action' &&
          v1Tri?.summary === '' &&
          v1Msg?.rfcMessageId === null &&
          v1Msg?.listUnsubscribe === null,
        'v1 -> v2 migration backfills mail_thread_links, triage_status (ignored/queued/new), bucket, summary, and message headers',
      );
    } finally {
      migrated.close();
    }
  }

  // ---------- v2 -> v3 SQLite migration test on a real v2-schema database with CHECK(action IN ('ignore','auto_link')) ----------
  {
    const v2Dir = join(root, 'v2-upgrade');
    const v2Path = join(v2Dir, 'local.db');
    mkdirSync(v2Dir, { recursive: true, mode: 0o700 });
    const legacyV2 = new DatabaseSync(v2Path);
    legacyV2.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'initial_schema', '2026-11-01T00:00:00.000Z');
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, 'triage_v2_rules_links_watermarks', '2026-11-15T00:00:00.000Z');
      CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, sync_cursor TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE mail_threads (thread_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, subject TEXT NOT NULL, last_date TEXT NOT NULL, linked_project_id TEXT, linked_job_id TEXT, ignored INTEGER NOT NULL DEFAULT 0, triage_status TEXT NOT NULL DEFAULT 'new', last_triaged_date TEXT);
      CREATE TABLE mail_thread_links (thread_id TEXT NOT NULL REFERENCES mail_threads(thread_id) ON DELETE CASCADE, collection TEXT NOT NULL, record_id TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (thread_id, collection, record_id));
      CREATE TABLE mail_messages (message_id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, thread_id TEXT NOT NULL, account_id TEXT NOT NULL, from_addr TEXT NOT NULL, to_addrs_json TEXT NOT NULL, cc_addrs_json TEXT NOT NULL, date TEXT NOT NULL, direction TEXT NOT NULL, snippet TEXT NOT NULL, body_text TEXT NOT NULL, attachments_json TEXT NOT NULL, rfc_message_id TEXT, list_unsubscribe TEXT);
      CREATE TABLE triage_items (id TEXT PRIMARY KEY, status TEXT NOT NULL, proposed_by TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES mail_messages(message_id) ON DELETE CASCADE, source_ref TEXT NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL, payload_json TEXT NOT NULL, rationale TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, bucket TEXT NOT NULL DEFAULT 'action', summary TEXT NOT NULL DEFAULT '');
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE mail_rules (
        id TEXT PRIMARY KEY,
        match_type TEXT NOT NULL CHECK (match_type IN ('sender_email', 'sender_domain', 'subject_contains', 'list_unsubscribe')),
        match_value TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('ignore', 'auto_link')),
        target_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      INSERT INTO mail_rules VALUES ('v2-ign', 'list_unsubscribe', '*', 'ignore', '{}', '2026-11-20T00:00:00.000Z');
      INSERT INTO mail_rules VALUES ('v2-lnk', 'sender_email', 'insp@county.gov', 'auto_link', '{"collection":"projects","recordId":"p1"}', '2026-11-21T00:00:00.000Z');
    `);
    legacyV2.close();

    const upgraded = openLocalDb(v2Path);
    try {
      const keepAdded = upgraded.addMailRule({
        matchType: 'sender_domain',
        matchValue: 'procore.example',
        action: 'keep',
      });
      const rulesAfter = upgraded.listMailRules();
      check(
        rulesAfter.length === 3 &&
          rulesAfter.some((r) => r.id === 'v2-ign' && r.action === 'ignore') &&
          rulesAfter.some((r) => r.id === 'v2-lnk' && r.action === 'auto_link' && r.target.recordId === 'p1') &&
          rulesAfter.some((r) => r.id === keepAdded.id && r.action === 'keep' && r.matchValue === 'procore.example'),
        'v2 -> v3 migration rebuilds mail_rules preserving existing rows and enabling action=keep',
      );
    } finally {
      upgraded.close();
    }
  }

  // ---------- v4 -> v5 SQLite migration test: body_html column + round-trip + COALESCE preserve ----------
  {
    const v4Dir = join(root, 'v4-upgrade');
    const v4Path = join(v4Dir, 'local.db');
    mkdirSync(v4Dir, { recursive: true, mode: 0o700 });
    const legacyV4 = new DatabaseSync(v4Path);
    legacyV4.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'initial_schema', '2026-11-01T00:00:00.000Z');
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, 'triage_v2_rules_links_watermarks', '2026-11-15T00:00:00.000Z');
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (3, 'mail_rules_keep_action', '2026-11-20T00:00:00.000Z');
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (4, 'mail_state_sync_journal', '2026-11-25T00:00:00.000Z');
      CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, sync_cursor TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE mail_threads (thread_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, subject TEXT NOT NULL, last_date TEXT NOT NULL, linked_project_id TEXT, linked_job_id TEXT, ignored INTEGER NOT NULL DEFAULT 0, triage_status TEXT NOT NULL DEFAULT 'new', last_triaged_date TEXT);
      CREATE TABLE mail_thread_links (thread_id TEXT NOT NULL REFERENCES mail_threads(thread_id) ON DELETE CASCADE, collection TEXT NOT NULL, record_id TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (thread_id, collection, record_id));
      CREATE TABLE mail_messages (message_id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, thread_id TEXT NOT NULL, account_id TEXT NOT NULL, from_addr TEXT NOT NULL, to_addrs_json TEXT NOT NULL, cc_addrs_json TEXT NOT NULL, date TEXT NOT NULL, direction TEXT NOT NULL, snippet TEXT NOT NULL, body_text TEXT NOT NULL, attachments_json TEXT NOT NULL, rfc_message_id TEXT, list_unsubscribe TEXT);
      CREATE TABLE triage_items (id TEXT PRIMARY KEY, status TEXT NOT NULL, proposed_by TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES mail_messages(message_id) ON DELETE CASCADE, source_ref TEXT NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL, payload_json TEXT NOT NULL, rationale TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, bucket TEXT NOT NULL DEFAULT 'action', summary TEXT NOT NULL DEFAULT '');
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE mail_rules (id TEXT PRIMARY KEY, match_type TEXT NOT NULL, match_value TEXT NOT NULL, action TEXT NOT NULL, target_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
      CREATE TABLE mail_state_sync (kind TEXT NOT NULL, item_id TEXT NOT NULL, payload_json TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (kind, item_id));

      INSERT INTO mail_threads VALUES ('v4-thr-1', 'acct-1', 'Legacy v4 thread', '2026-12-01T10:00:00.000Z', NULL, NULL, 0, 'new', NULL);
      INSERT INTO mail_messages VALUES ('v4-msg-1', 'msg:000000000000000000000004', 'v4-thr-1', 'acct-1', 'client@example.com', '["dana@example.com"]', '[]', '2026-12-01T10:00:00.000Z', 'inbound', 'Old snippet', 'Old plain text', '[]', '<v4-1@example.com>', NULL);
    `);
    legacyV4.close();

    const v5Db = openLocalDb(v4Path);
    try {
      const preExisting = v5Db.getMessage('v4-msg-1');
      v5Db.upsertMessage({
        messageId: 'v4-msg-1',
        sourceRef: 'msg:000000000000000000000004',
        threadId: 'v4-thr-1',
        accountId: 'acct-1',
        fromAddr: 'client@example.com',
        toAddrs: ['dana@example.com'],
        ccAddrs: [],
        date: '2026-12-01T10:00:00.000Z',
        direction: 'inbound',
        snippet: 'Old snippet',
        bodyText: 'Old plain text',
        bodyHtml: '<p>Formatted <strong>HTML</strong> quote</p>',
        attachments: [],
        rfcMessageId: '<v4-1@example.com>',
        listUnsubscribe: null,
      });
      const withHtml = v5Db.getMessage('v4-msg-1');

      // Re-upserting with bodyHtml: null must preserve existing body_html via COALESCE
      v5Db.upsertMessage({
        ...withHtml!,
        snippet: 'Updated snippet',
        bodyHtml: null,
      });
      const preserved = v5Db.getMessage('v4-msg-1');

      // Oversized bodyHtml is capped cleanly at MAX_STORED_BODY_HTML_CHARS
      const hugeHtml = `<p>${'a'.repeat(MAX_STORED_BODY_HTML_CHARS + 500)}</p>`;
      v5Db.upsertMessage({
        messageId: 'v4-msg-huge',
        sourceRef: 'msg:000000000000000000000005',
        threadId: 'v4-thr-1',
        accountId: 'acct-1',
        fromAddr: 'blast@example.com',
        toAddrs: ['dana@example.com'],
        ccAddrs: [],
        date: '2026-12-01T11:00:00.000Z',
        direction: 'inbound',
        snippet: 'Huge HTML',
        bodyText: 'Huge HTML',
        bodyHtml: hugeHtml,
        attachments: [],
      });
      const hugeStored = v5Db.getMessage('v4-msg-huge');

      check(
        SCHEMA_VERSION === 5 &&
          preExisting?.bodyHtml === null &&
          withHtml?.bodyHtml === '<p>Formatted <strong>HTML</strong> quote</p>' &&
          preserved?.snippet === 'Updated snippet' &&
          preserved.bodyHtml === '<p>Formatted <strong>HTML</strong> quote</p>' &&
          hugeStored?.bodyHtml?.length === MAX_STORED_BODY_HTML_CHARS,
        'v4 -> v5 migration adds body_html safely, round-trips HTML, preserves existing body_html on null upsert, and caps oversized HTML',
      );
    } finally {
      v5Db.close();
    }
  }

  // ---------- External URL protocol guard ----------
  check(isAllowedExternalUrl('https://buildtrack.run/docs'), 'isAllowedExternalUrl allows https:// URLs');
  check(
    !isAllowedExternalUrl('http://buildtrack.run') &&
      !isAllowedExternalUrl('file:///etc/passwd') &&
      !isAllowedExternalUrl('javascript:alert(1)') &&
      !isAllowedExternalUrl('data:text/html,hi') &&
      !isAllowedExternalUrl('not-a-url') &&
      !isAllowedExternalUrl(''),
    'isAllowedExternalUrl blocks non-https and malformed URLs',
  );

  // ---------- Feature detection when companion bridge is connected ----------
  setCompanionBridge(handlers);
  check(isDesktop() === true && desktop() === handlers && (await desktop()!.ping()).ok === true, 'src/desktop.ts detects and returns active companion bridge when connected');
  setCompanionBridge(undefined);
  check(isDesktop() === false, 'src/desktop.ts returns false again after companion bridge disconnects');

  reopened.close();

  // ---------- Performance: cold openLocalDb() under 100 ms ----------
  // Five independent cold runs in fresh directories on disk; each verifies the schema was created.
  const coldTimesMs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const coldPath = join(root, `cold-${i}`, 'local.db');
    const t0 = performance.now();
    const coldDb = openLocalDb(coldPath);
    const elapsed = performance.now() - t0;
    if (coldDb.pendingTriageCount() !== 0 || coldDb.getSetting('workspacePath') !== null) {
      throw new Error('Cold DB did not initialize schema properly');
    }
    coldDb.close();
    coldTimesMs.push(elapsed);
  }
  const sorted = [...coldTimesMs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  check(
    median < 100 && max < 100,
    `openLocalDb() cold init < 100 ms across 5 fresh DBs (min=${min.toFixed(1)}ms median=${median.toFixed(1)}ms max=${max.toFixed(1)}ms)`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} desktop DB check(s) failed` : '\nAll desktop DB checks passed');
process.exit(failures ? 1 : 0);
