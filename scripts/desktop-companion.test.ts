// Tests BuildTrack Local Companion: company skills sync (~/.agents/skills/), loopback HTTP + SSE
// companion server & browser client bridge, and localOnly MCP isolation (zero CRM write tools).
// Run with `node scripts/agent-test.mjs scripts/desktop-companion.test.ts`.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startCompanionServer } from '../desktop/src/companion-server';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers } from '../desktop/src/ipc';
import { localMailTools } from '../desktop/src/mail/tools';
import { startLocalMcpServer } from '../desktop/src/mcp';
import { skillFolderName, SKILLS_MANIFEST_FILE, syncCompanySkillsToDir } from '../desktop/src/skills-sync';
import type { AgentContext } from '../src/agent/sdk';
import { createSkillGate } from '../src/agent/skill-gate';
import { createHttpCompanionBridge, parseLoopbackCompanionUrl } from '../src/companion';
import type { DesktopUpdateState, MailSyncProgress } from '../src/desktop';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { seed } from '../src/seed';
import { companySkills, saveSkill } from '../src/skills';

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

const tmpDir = mkdtempSync(join(tmpdir(), 'bt-companion-test-'));

try {
  // 1. Company skills sync into ~/.agents/skills/ without touching personal skills
  const skillsDir = join(tmpDir, 'agents-skills');
  mkdirSync(join(skillsDir, 'my-personal-skill'), { recursive: true });
  writeFileSync(join(skillsDir, 'my-personal-skill', 'SKILL.md'), '---\nname: my-personal-skill\n---\nPersonal!\n');

  // Pre-existing conflicting folder NOT managed by BuildTrack
  const conflictDir = join(skillsDir, 'buildtrack-basics');
  mkdirSync(conflictDir, { recursive: true });
  writeFileSync(join(conflictDir, 'SKILL.md'), '---\nname: buildtrack-basics\n---\nHand-written override!\n');

  const db = seed();
  const activePlugins = activeOf(PLUGIN_BASES, normalizeChoices(db.plugins));

  check(skillFolderName('buildtrack-basics') === 'buildtrack-basics', 'does not double-prefix buildtrack-* skill');
  check(skillFolderName('triaging-email') === 'buildtrack-triaging-email', 'prefixes company skill with buildtrack-');

  const firstSync = syncCompanySkillsToDir(skillsDir, db, activePlugins);
  check(firstSync.written > 0, `syncs active company skills (${firstSync.written} written)`);
  check(firstSync.skippedConflicts.includes('buildtrack-basics'), 'skips non-managed conflicting skill folder');
  check(
    readFileSync(join(conflictDir, 'SKILL.md'), 'utf8').includes('Hand-written override!'),
    'never overwrites hand-written conflicting skill',
  );
  check(
    readFileSync(join(skillsDir, 'my-personal-skill', 'SKILL.md'), 'utf8').includes('Personal!'),
    'leaves unrelated personal skills completely untouched',
  );
  check(existsSync(join(skillsDir, SKILLS_MANIFEST_FILE)), 'writes .buildtrack-managed.json manifest');

  // Idempotent second sync
  const secondSync = syncCompanySkillsToDir(skillsDir, db, activePlugins);
  check(
    secondSync.written === 0 && secondSync.healed === 0 && secondSync.unchanged === firstSync.written,
    'second sync is idempotent (0 written, 0 healed)',
  );

  const personalSkillPath = join(skillsDir, 'my-personal-skill', 'SKILL.md');
  const conflictSkillPath = join(conflictDir, 'SKILL.md');
  if (process.platform !== 'win32') {
    const allManagedReadOnly = firstSync.skills.every((s) => (statSync(s.path).mode & 0o222) === 0);
    const personalStillWritable = (statSync(personalSkillPath).mode & 0o200) !== 0;
    const conflictStillWritable = (statSync(conflictSkillPath).mode & 0o200) !== 0;
    check(allManagedReadOnly, `all ${firstSync.skills.length} managed skills in skillsDir are OS read-only (0o444)`);
    check(
      personalStillWritable && conflictStillWritable,
      'personal and unmanaged conflicting skills remain writable and untouched',
    );
  }

  const targetManaged = firstSync.skills.find((s) => s.name === 'triaging-email') ?? firstSync.skills[0];
  const originalManagedContent = readFileSync(targetManaged.path, 'utf8');
  chmodSync(targetManaged.path, 0o644);
  writeFileSync(targetManaged.path, '---\nname: tampered\n---\nRogue agent edit!\n', 'utf8');

  const healedSync = syncCompanySkillsToDir(skillsDir, db, activePlugins);
  const managedModeRestored =
    process.platform === 'win32' || (statSync(targetManaged.path).mode & 0o222) === 0;
  check(
    healedSync.healed === 1 &&
      healedSync.healedSkills.includes(targetManaged.name) &&
      healedSync.written === 0 &&
      readFileSync(targetManaged.path, 'utf8') === originalManagedContent &&
      managedModeRestored &&
      readFileSync(personalSkillPath, 'utf8').includes('Personal!'),
    `modifying a managed SKILL.md (${targetManaged.name}) is auto-healed back to live bytes and 0o444 without touching personal skills`,
  );

  // Adding & removing a custom company skill manages ONLY that skill folder
  const dbWithCustom = {
    ...db,
    skills: [
      ...db.skills,
      {
        id: 'company-folder-rules',
        name: 'company-folder-rules',
        description: 'Company folder structure',
        body: 'Keep Active and Completed folders tidy.',
        updated: '2026-12-02T06:00:00',
        updatedBy: 'David Cody',
      },
    ],
  };
  const thirdSync = syncCompanySkillsToDir(skillsDir, dbWithCustom, activePlugins);
  const customMd = join(skillsDir, 'buildtrack-company-folder-rules', 'SKILL.md');
  check(thirdSync.written === 1 && existsSync(customMd), 'writes new company-governed skill to disk');
  check(readFileSync(customMd, 'utf8').includes('managed-by: buildtrack-companion'), 'marks synced skill with managed header');

  const fourthSync = syncCompanySkillsToDir(skillsDir, db, activePlugins);
  check(fourthSync.removed === 1 && !existsSync(customMd), 'removes deleted company skill from disk');
  check(existsSync(join(skillsDir, 'my-personal-skill', 'SKILL.md')), 'still preserves personal skills after removal');

  {
    const longDescDir = join(tmpDir, 'agents-skills-long');
    const longDesc = 'Long company SOP description '.repeat(25).trim();
    const dbLong = {
      ...db,
      skills: [
        ...db.skills,
        {
          id: 'long-description-sop',
          name: 'long-description-sop',
          description: longDesc,
          body: '# Long SOP\nFollow every step.',
          updated: '2026-12-05T10:00:00',
          updatedBy: 'David Cody',
        },
      ],
    };
    syncCompanySkillsToDir(longDescDir, dbLong, activePlugins);
    const longPath = join(longDescDir, 'buildtrack-long-description-sop', 'SKILL.md');
    const triagePath = join(longDescDir, 'buildtrack-triaging-email', 'SKILL.md');
    check(
      readFileSync(longPath, 'utf8').indexOf('managed-by: buildtrack-companion') > 512,
      'long-description skill places managed marker past byte 512',
    );
    const triageDef = companySkills(dbLong, activePlugins).find((s) => s.name === 'triaging-email')!;
    const dbTriageOff = saveSkill(
      db,
      activePlugins,
      { name: 'triaging-email', description: triageDef.description, body: triageDef.body, off: true },
      'David Cody',
    );
    const removeLong = syncCompanySkillsToDir(longDescDir, dbTriageOff, activePlugins);
    check(
      removeLong.removed === 2 && !existsSync(longPath) && !existsSync(triagePath),
      'long-description skills (including triaging-email) are recognized as BuildTrack-owned and cleanly removed',
    );

    syncCompanySkillsToDir(longDescDir, dbLong, activePlugins);
    rmSync(join(longDescDir, SKILLS_MANIFEST_FILE));
    const recoverSync = syncCompanySkillsToDir(longDescDir, dbLong, activePlugins);
    check(
      !recoverSync.skippedConflicts.includes('buildtrack-long-description-sop') &&
        !recoverSync.skippedConflicts.includes('buildtrack-triaging-email'),
      'missing manifest does not falsely flag long-description BuildTrack skills as conflicts',
    );

    const outsideSecret = join(tmpDir, 'external-skill-secret.txt');
    writeFileSync(outsideSecret, 'TOP_SECRET', { mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(outsideSecret, 0o600);
    const symlinkSkillDir = join(longDescDir, 'buildtrack-long-description-sop');
    chmodSync(longPath, 0o644);
    rmSync(symlinkSkillDir, { recursive: true, force: true });
    mkdirSync(symlinkSkillDir, { recursive: true });
    symlinkSync(outsideSecret, longPath);
    const symSync = syncCompanySkillsToDir(longDescDir, dbLong, activePlugins);
    const secretModeUnchanged = process.platform === 'win32' || (statSync(outsideSecret).mode & 0o777) === 0o600;
    check(
      symSync.skippedConflicts.includes('buildtrack-long-description-sop') &&
        secretModeUnchanged &&
        readFileSync(outsideSecret, 'utf8') === 'TOP_SECRET',
      'skills sync never follows or chmods a symlinked SKILL.md',
    );
  }

  // 2. Companion URL validator
  check(parseLoopbackCompanionUrl('http://127.0.0.1:41871') === 'http://127.0.0.1:41871', 'accepts valid loopback companion URL');
  check(parseLoopbackCompanionUrl('http://localhost:41871/') === 'http://127.0.0.1:41871', 'normalizes localhost to 127.0.0.1');
  check(parseLoopbackCompanionUrl('https://evil.example.com:41871') === null, 'rejects non-loopback companion URL');
  check(parseLoopbackCompanionUrl('http://127.0.0.1:80') === null, 'rejects privileged port < 1024');

  // 3. Companion HTTP + SSE loopback server + browser bridge round-trip
  const localDbPath = join(tmpDir, 'local.db');
  const localDb = openLocalDb(localDbPath);
  const companionToken = 'test-companion-secret-token-123456';
  let mirrorEnabled = false;
  let skillsSyncEnabled = true;
  let openedInBrowserPath: string | undefined;
  let openedDesktopPath: string | undefined;

  const handlers = createIpcHandlers(
    localDb,
    { version: '1.4.1', dbPath: localDbPath },
    {
      onGetLocalSettings: () => ({
        mirrorEnabled,
        skillsSyncEnabled,
        skillsDir,
        lastSkillsSync: null,
        companionUrl: 'http://127.0.0.1:0',
        runtimeMode: 'companion',
      }),
      onSetLocalSettings: (patch) => {
        if (patch.mirrorEnabled !== undefined) mirrorEnabled = patch.mirrorEnabled;
        if (patch.skillsSyncEnabled !== undefined) skillsSyncEnabled = patch.skillsSyncEnabled;
        return {
          mirrorEnabled,
          skillsSyncEnabled,
          skillsDir,
          lastSkillsSync: null,
          companionUrl: 'http://127.0.0.1:0',
          runtimeMode: 'companion',
        };
      },
      onSyncSkillsNow: (snap) => ({
        ...syncCompanySkillsToDir(skillsDir, snap.db, activePlugins),
        syncedAt: new Date().toISOString(),
      }),
      onOpenInBrowser: (p) => { openedInBrowserPath = p; },
      onOpenDesktopWindow: (p) => { openedDesktopPath = p; },
    },
  );

  const companion = await startCompanionServer({
    port: 0,
    token: companionToken,
    version: '1.4.0',
    invoke: async (method, args) => {
      const fn = (handlers as Record<string, unknown>)[method];
      if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`);
      return await (fn as (...a: unknown[]) => unknown)(...args);
    },
  });

  try {
    // CORS preflight checks
    const okPreflight = await fetch(`${companion.url}/rpc/ping`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.buildtrack.run',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    check(
      okPreflight.status === 204 &&
        okPreflight.headers.get('access-control-allow-origin') === 'https://app.buildtrack.run' &&
        okPreflight.headers.get('access-control-allow-private-network') === 'true',
      'OPTIONS preflight allows app.buildtrack.run with Private-Network header',
    );

    const badOrigin = await fetch(`${companion.url}/rpc/ping`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        Authorization: `Bearer ${companionToken}`,
        'Content-Type': 'application/json',
      },
      body: '{"args":[]}',
    });
    check(badOrigin.status === 403, 'rejects disallowed Origin with 403');

    const badAuth = await fetch(`${companion.url}/rpc/ping`, {
      method: 'POST',
      headers: {
        Origin: 'https://app.buildtrack.run',
        Authorization: 'Bearer wrong-token',
        'Content-Type': 'application/json',
      },
      body: '{"args":[]}',
    });
    check(badAuth.status === 401, 'rejects invalid bearer token with 401');

    // Full browser HTTP bridge round-trip + SSE broadcast
    const { bridge, dispose } = createHttpCompanionBridge({ url: companion.url, token: companionToken });
    const pong = await bridge.ping();
    check(pong.ok && pong.version === '1.4.1', 'browser HTTP bridge ping round-trips');

    await bridge.openInBrowser!('/jobs/123');
    await bridge.openDesktopWindow!('/email');
    check(
      openedInBrowserPath === '/jobs/123' && openedDesktopPath === '/email',
      'openInBrowser and openDesktopWindow delegate relative paths over HTTP RPC',
    );

    const initialSettings = await bridge.getLocalSettings!();
    check(
      initialSettings.mirrorEnabled === false && initialSettings.skillsSyncEnabled === true,
      'local settings default to mirrorEnabled=false and skillsSyncEnabled=true',
    );

    const updatedSettings = await bridge.setLocalSettings!({ mirrorEnabled: true });
    check(updatedSettings.mirrorEnabled === true, 'setLocalSettings persists toggle over HTTP RPC');

    const receivedUpdates: DesktopUpdateState[] = [];
    const receivedMail: MailSyncProgress[] = [];
    const unsubUpdate = bridge.onDesktopUpdateState!((s) => receivedUpdates.push(s));
    const unsubMail = bridge.onMailSyncProgress!((p) => receivedMail.push(p));

    // Give SSE connection a moment to subscribe, then broadcast
    await new Promise((r) => setTimeout(r, 150));
    companion.broadcast('updateState', {
      phase: 'available',
      currentVersion: '1.4.0',
      latestVersion: '1.5.0',
      releaseTag: 'desktop-v1.5.0',
      releaseUrl: null,
      assetName: 'BuildTrack-linux.AppImage',
      installMode: 'self-replace',
      downloadedBytes: 0,
      totalBytes: 100,
      percent: null,
      downloadedPath: null,
      checkedAt: new Date().toISOString(),
      error: null,
    });
    companion.broadcast('mailSyncProgress', {
      active: true,
      provider: 'imap',
      phase: 'downloading',
      folder: 'INBOX',
      processed: 5,
      total: 10,
      messagesSynced: 5,
      threadsSynced: 2,
      ignoredSkipped: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    });
    await new Promise((r) => setTimeout(r, 150));
    check(receivedUpdates.some((u) => u.latestVersion === '1.5.0'), 'SSE delivers live updateState to browser');
    check(receivedMail.some((m) => m.processed === 5 && m.total === 10), 'SSE delivers live mailSyncProgress to browser');

    unsubUpdate();
    unsubMail();
    dispose();
  } finally {
    await companion.close();
  }

  // 4. Local-only MCP server exposes ONLY local mail + skill tools (ZERO stale CRM tools)
  const mcpToken = 'test-local-mcp-token-999';
  const loadContext = async (): Promise<AgentContext> => ({
    db,
    plugins: activePlugins,
    company: { id: 'local', name: db.companyName },
    user: { email: 'david@codydesignbuild.com', name: 'David' },
    save: async () => {
      throw new Error('CRM writes must go to hosted MCP');
    },
    rpc: async () => null as never,
    history: async () => [],
    hasPdf: false,
    pdf: async () => { throw new Error('not available'); },
    templates: async () => { throw new Error('not available'); },
    files: async () => { throw new Error('not available'); },
  });

  const mcp = await startLocalMcpServer({
    host: '127.0.0.1',
    port: 0,
    token: mcpToken,
    gate: createSkillGate(),
    loadContext,
    localOnly: true,
    extraTools: () => localMailTools({ localDb, ownEmail: 'david@codydesignbuild.com' }),
  });

  try {
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(mcp.url), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    check(names.has('mail_search') && names.has('propose_triage'), 'localOnly MCP exposes local mail & triage tools');
    check(names.has('list_skills') && names.has('read_skill') && names.has('ack_skill'), 'localOnly MCP exposes skill lookup & ack_skill');
    check(
      !names.has('create_job') && !names.has('update_job') && !names.has('create_task') && !names.has('create_invoice'),
      'localOnly MCP exposes zero CRM write tools against local snapshots',
    );
    await client.close();
  } finally {
    await mcp.close();
    localDb.close();
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
