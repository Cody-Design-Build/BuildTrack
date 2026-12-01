// Tests BuildTrack Desktop's private SQLite store (desktop/src/db.ts), typed IPC handlers
// (desktop/src/ipc.ts), and browser feature-detection helper (src/desktop.ts).
// Part of `npm run test:agent`.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { desktop, isDesktop, type DesktopBridge } from '../src/desktop';
import { LocalDbError, openLocalDb } from '../desktop/src/db';
import {
  createIpcHandlers,
  DESKTOP_CHANNELS,
  IpcValidationError,
  isAllowedExternalUrl,
} from '../desktop/src/ipc';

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
  // ---------- Feature detection in browser / non-Electron ----------
  const g = globalThis as { buildtrackDesktop?: DesktopBridge };
  const originalBridge = g.buildtrackDesktop;
  delete g.buildtrackDesktop;
  check(isDesktop() === false && desktop() === undefined, 'src/desktop.ts returns isDesktop() === false and desktop() === undefined when bridge is absent');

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
  check(Object.keys(DESKTOP_CHANNELS).length === 18, 'DESKTOP_CHANNELS exposes all 18 desktop IPC channels');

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
  check(ipcResolved.status === 'approved' && (await handlers.getStatus()).pendingTriageCount === 0, 'IPC resolveTriage resolves pending item');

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
  const connectedRes = await hookedHandlers.connectGmail();
  const syncedRes = await hookedHandlers.syncGmailNow();
  const mirroredRes = await hookedHandlers.syncMirrorNow({ db: { jobs: [] } });
  const pushedRes = await hookedHandlers.pushDbSnapshot({ db: { jobs: [] } });
  check(
    liveMcp.running === true &&
      liveMcp.port === 43120 &&
      connectedRes.email === 'dana@example.com' &&
      syncedRes.messagesSynced === 4 &&
      syncedRes.cursor === 'hist-200' &&
      mirroredRes.written === 3 &&
      mirroredRes.workspacePath === validWorkspace &&
      pushedRes.ok === true &&
      pushedSnapshots === 1,
    'IPC hooks delegate getMcpInfo, connectGmail, syncGmailNow, syncMirrorNow, and pushDbSnapshot',
  );

  // Default disconnectGmail removes gmail accounts from LocalDb
  const discRes = await handlers.disconnectGmail();
  check(
    discRes.ok === true && reopened.listAccounts().filter((a) => a.provider === 'gmail').length === 0,
    'IPC disconnectGmail removes gmail accounts from LocalDb when unhooked',
  );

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

  // ---------- Feature detection when bridge is exposed ----------
  g.buildtrackDesktop = handlers;
  check(isDesktop() === true && desktop() === handlers && (await desktop()!.ping()).ok === true, 'src/desktop.ts detects and returns globalThis.buildtrackDesktop when present');
  if (originalBridge === undefined) {
    delete g.buildtrackDesktop;
  } else {
    g.buildtrackDesktop = originalBridge;
  }
  check(isDesktop() === false, 'src/desktop.ts returns false again after bridge is removed');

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
