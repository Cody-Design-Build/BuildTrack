// Tests BuildTrack Local Companion: company skills sync (~/.agents/skills/), loopback HTTP + SSE
// companion server & browser client bridge, and localOnly MCP isolation (zero CRM write tools).
// Run with `node scripts/agent-test.mjs scripts/desktop-companion.test.ts`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startCompanionServer } from '../desktop/src/companion-server';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import { localMailTools } from '../desktop/src/mail/tools';
import { startLocalMcpServer } from '../desktop/src/mcp';
import {
  defaultSkillFolderPresets,
  expandHomeDir,
  hasExistingManagedSkills,
  normalizeSkillsDirs,
  resolveDefaultSkillsSyncEnabled,
  skillFolderName,
  SKILLS_MANIFEST_FILE,
  syncCompanySkillsToDir,
  syncCompanySkillsToDirs,
} from '../desktop/src/skills-sync';
import type { AgentContext } from '../src/agent/sdk';
import { createSkillGate } from '../src/agent/skill-gate';
import { createHttpCompanionBridge, parseLoopbackCompanionUrl } from '../src/companion';
import type { DesktopUpdateState, MailSyncProgress } from '../src/desktop';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { seed } from '../src/seed';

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
  check(secondSync.written === 0 && secondSync.unchanged === firstSync.written, 'second sync is idempotent (0 written)');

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

  // 1b. Home expansion, presets, normalization, existing-manifest detection, opt-in default, and multi-folder sync
  const fakeHome = join(tmpDir, 'fake-home');
  check(expandHomeDir('~', fakeHome) === fakeHome, 'expandHomeDir expands bare ~');
  check(
    expandHomeDir('~/.claude/skills', fakeHome) === join(fakeHome, '.claude', 'skills'),
    'expandHomeDir expands ~/... paths',
  );
  check(expandHomeDir('/opt/custom-skills', fakeHome) === '/opt/custom-skills', 'expandHomeDir keeps absolute paths');

  const presets = defaultSkillFolderPresets(fakeHome);
  check(
    presets.length === 3 &&
      presets[0].id === 'agents' &&
      presets[0].path === join(fakeHome, '.agents', 'skills') &&
      presets[1].id === 'claude' &&
      presets[1].path === join(fakeHome, '.claude', 'skills') &&
      presets[2].id === 'hermes' &&
      presets[2].path === join(fakeHome, '.hermes', 'skills'),
    'defaultSkillFolderPresets returns agents, claude, and hermes presets',
  );

  const normalizedDirs = normalizeSkillsDirs(
    ['  ~/.agents/skills ', '', '   ', join(fakeHome, '.agents', 'skills'), '~/.claude/skills/'],
    fakeHome,
  );
  check(
    normalizedDirs.length === 2 &&
      normalizedDirs[0] === join(fakeHome, '.agents', 'skills') &&
      normalizedDirs[1] === join(fakeHome, '.claude', 'skills'),
    'normalizeSkillsDirs expands ~, trims, drops empties, and deduplicates preserving order',
  );

  const freshEmptyDir = join(tmpDir, 'fresh-empty-skills');
  mkdirSync(freshEmptyDir, { recursive: true });
  check(!hasExistingManagedSkills(freshEmptyDir), 'hasExistingManagedSkills returns false on empty dir');
  check(hasExistingManagedSkills(skillsDir), 'hasExistingManagedSkills returns true after managed sync');

  check(
    resolveDefaultSkillsSyncEnabled({
      storedEnabled: null,
      storedSkillsDir: null,
      storedSkillsDirs: null,
      defaultDir: freshEmptyDir,
    }) === false,
    'opt-in default is false for brand-new installs with no stored config or manifest',
  );
  check(
    resolveDefaultSkillsSyncEnabled({
      storedEnabled: null,
      storedSkillsDir: null,
      storedSkillsDirs: null,
      defaultDir: skillsDir,
    }) === true,
    'opt-in default stays true when existing managed skills manifest is present on disk',
  );
  check(
    resolveDefaultSkillsSyncEnabled({
      storedEnabled: null,
      storedSkillsDir: freshEmptyDir,
      storedSkillsDirs: null,
      defaultDir: freshEmptyDir,
    }) === true,
    'opt-in default stays true when legacy skillsDir was previously configured',
  );
  check(
    resolveDefaultSkillsSyncEnabled({
      storedEnabled: '0',
      storedSkillsDir: skillsDir,
      storedSkillsDirs: JSON.stringify([skillsDir]),
      defaultDir: skillsDir,
    }) === false,
    'explicit storedEnabled="0" always disables sync',
  );
  check(
    resolveDefaultSkillsSyncEnabled({
      storedEnabled: '1',
      storedSkillsDir: null,
      storedSkillsDirs: null,
      defaultDir: freshEmptyDir,
    }) === true,
    'explicit storedEnabled="1" always enables sync',
  );

  // Multi-folder sync across .agents/skills, .claude/skills, and .hermes/skills
  const multiAgentsDir = join(fakeHome, '.agents', 'skills');
  const multiClaudeDir = join(fakeHome, '.claude', 'skills');
  const multiHermesDir = join(fakeHome, '.hermes', 'skills');
  const multiDirs = [multiAgentsDir, multiClaudeDir, multiHermesDir];
  for (const dir of multiDirs) {
    mkdirSync(join(dir, 'personal-notes'), { recursive: true });
    writeFileSync(join(dir, 'personal-notes', 'SKILL.md'), '---\nname: personal-notes\n---\nKeep me!\n');
  }

  const multiFirst = syncCompanySkillsToDirs(multiDirs, db, activePlugins);
  check(
    multiFirst.skillsDirs.length === 3 &&
      multiFirst.targets.length === 3 &&
      multiFirst.skillsDir === multiAgentsDir &&
      multiFirst.written === multiFirst.targets[0].written * 3 &&
      multiFirst.skills.length > 0,
    `syncCompanySkillsToDirs syncs all 3 folders (${multiFirst.written} total written across 3 folders)`,
  );
  check(
    multiDirs.every((dir) => existsSync(join(dir, SKILLS_MANIFEST_FILE))),
    'syncCompanySkillsToDirs writes manifest in every target folder',
  );
  check(
    multiDirs.every((dir) =>
      readFileSync(join(dir, 'personal-notes', 'SKILL.md'), 'utf8').includes('Keep me!'),
    ),
    'syncCompanySkillsToDirs leaves personal skills untouched in every folder',
  );

  const multiAdd = syncCompanySkillsToDirs(multiDirs, dbWithCustom, activePlugins);
  check(
    multiAdd.written === 3 &&
      multiDirs.every((dir) => existsSync(join(dir, 'buildtrack-company-folder-rules', 'SKILL.md'))),
    'syncCompanySkillsToDirs propagates new custom skill to all 3 folders',
  );

  const multiRemove = syncCompanySkillsToDirs(multiDirs, db, activePlugins);
  check(
    multiRemove.removed === 3 &&
      multiDirs.every((dir) => !existsSync(join(dir, 'buildtrack-company-folder-rules', 'SKILL.md'))) &&
      multiDirs.every((dir) => existsSync(join(dir, 'personal-notes', 'SKILL.md'))),
    'syncCompanySkillsToDirs removes deleted skill from all 3 folders while preserving personal skills',
  );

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
  let skillsSyncEnabled = false;
  let crmAutoLinkEnabled = true;
  let configuredSkillsDirs = [skillsDir];
  const testPresets = defaultSkillFolderPresets(fakeHome);

  const handlers = createIpcHandlers(
    localDb,
    { version: '1.4.1', dbPath: localDbPath },
    {
      onGetLocalSettings: () => ({
        mirrorEnabled,
        skillsSyncEnabled,
        crmAutoLinkEnabled,
        skillsDir: configuredSkillsDirs[0] ?? skillsDir,
        skillsDirs: configuredSkillsDirs,
        skillPresets: testPresets,
        lastSkillsSync: null,
        companionUrl: 'http://127.0.0.1:0',
        runtimeMode: 'companion',
      }),
      onSetLocalSettings: (patch) => {
        if (patch.mirrorEnabled !== undefined) mirrorEnabled = patch.mirrorEnabled;
        if (patch.skillsSyncEnabled !== undefined) skillsSyncEnabled = patch.skillsSyncEnabled;
        if (patch.crmAutoLinkEnabled !== undefined) crmAutoLinkEnabled = patch.crmAutoLinkEnabled;
        if (patch.skillsDirs !== undefined) configuredSkillsDirs = patch.skillsDirs;
        else if (patch.skillsDir !== undefined) configuredSkillsDirs = [patch.skillsDir];
        return {
          mirrorEnabled,
          skillsSyncEnabled,
          crmAutoLinkEnabled,
          skillsDir: configuredSkillsDirs[0] ?? skillsDir,
          skillsDirs: configuredSkillsDirs,
          skillPresets: testPresets,
          lastSkillsSync: null,
          companionUrl: 'http://127.0.0.1:0',
          runtimeMode: 'companion',
        };
      },
      onSyncSkillsNow: (snap) => ({
        ...syncCompanySkillsToDirs(configuredSkillsDirs, snap.db, activePlugins),
        syncedAt: new Date().toISOString(),
      }),
    },
  );

  // IPC validation for skillsDirs + default fallback
  const fallbackHandlers = createIpcHandlers(localDb, { version: '1.4.1', dbPath: localDbPath });
  const fallbackSettings = await fallbackHandlers.getLocalSettings();
  check(
    fallbackSettings.skillsSyncEnabled === false &&
      Array.isArray(fallbackSettings.skillsDirs) &&
      fallbackSettings.skillPresets.length === 3,
    'IPC fallback getLocalSettings defaults to skillsSyncEnabled=false with presets',
  );

  const validDirsPatch = await handlers.setLocalSettings({
    skillsDirs: ['~/.agents/skills', multiClaudeDir],
  });
  check(
    validDirsPatch.skillsDirs.length === 2 && validDirsPatch.skillsDirs.includes(multiClaudeDir),
    'IPC setLocalSettings accepts valid skillsDirs array with ~/ expansion',
  );
  // Restore test configuredSkillsDirs
  await handlers.setLocalSettings({ skillsDirs: [skillsDir] });

  const expectValidationError = async (fn: () => Promise<unknown>, label: string) => {
    try {
      await fn();
      check(false, label, 'expected IpcValidationError');
    } catch (err) {
      check(err instanceof IpcValidationError, label, String(err));
    }
  };
  await expectValidationError(
    () => handlers.setLocalSettings({ skillsDirs: 'not-an-array' }),
    'IPC setLocalSettings rejects non-array skillsDirs',
  );
  await expectValidationError(
    () =>
      handlers.setLocalSettings({
        skillsDirs: Array.from({ length: 11 }, (_, i) => `/tmp/skills-${i}`),
      }),
    'IPC setLocalSettings rejects skillsDirs with > 10 entries',
  );
  await expectValidationError(
    () => handlers.setLocalSettings({ skillsDirs: ['relative/path'] }),
    'IPC setLocalSettings rejects relative path in skillsDirs',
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

    const removedWindowRpc = await fetch(`${companion.url}/rpc/openDesktopWindow`, {
      method: 'POST',
      headers: {
        Origin: 'https://app.buildtrack.run',
        Authorization: `Bearer ${companionToken}`,
        'Content-Type': 'application/json',
      },
      body: '{"args":["/email"]}',
    });
    check(removedWindowRpc.status === 404, 'companion server rejects removed openDesktopWindow RPC with 404');

    const initialSettings = await bridge.getLocalSettings!();
    check(
      initialSettings.mirrorEnabled === false &&
        initialSettings.skillsSyncEnabled === false &&
        initialSettings.skillsDirs.length === 1 &&
        initialSettings.skillPresets.length === 3 &&
        initialSettings.runtimeMode === 'companion',
      'local settings default to mirrorEnabled=false, skillsSyncEnabled=false, skillsDirs+presets, runtimeMode=companion',
    );

    const updatedSettings = await bridge.setLocalSettings!({
      mirrorEnabled: true,
      skillsSyncEnabled: true,
      skillsDirs: [multiAgentsDir, multiClaudeDir],
    });
    check(
      updatedSettings.mirrorEnabled === true &&
        updatedSettings.skillsSyncEnabled === true &&
        updatedSettings.skillsDirs.length === 2,
      'setLocalSettings persists toggle and skillsDirs over HTTP RPC',
    );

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
