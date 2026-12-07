// Tests the once-per-session content-hash SkillGate (src/agent/skill-gate.ts),
// server integration (src/agent/server.ts), local loopback HTTP MCP server (desktop/src/mcp.ts),
// and local stdio MCP server (desktop/src/stdio.ts) end to end with a real MCP client.
// Run with `node scripts/agent-test.mjs scripts/skill-gate.test.ts`.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { defineTool, FilesRefused, type AgentContext } from '../src/agent/sdk';
import { createSkillGate, DEFAULT_GATED_TOOLS, skillContentHash } from '../src/agent/skill-gate';
import type { Db } from '../src/data';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { allBases } from '../src/plugins/installed';
import type { TasksDb } from '../src/plugins/tasks/types';
import { seed } from '../src/seed';
import { agentSkills, saveSkill, skillMarkdown } from '../src/skills';
import { ensureLocalToken, startLocalMcpServer } from '../desktop/src/mcp';
import { createStdioMcpServer } from '../desktop/src/stdio';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

const USER = { email: 'dana@example.com', name: 'Dana Cole' };
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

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
    files: async () => {
      throw new FilesRefused('not_configured', 'No Files service in this test.');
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

async function connectHttp(url: string, token: string): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: 'skill-gate-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

function liveHashOf(db: Db, skillName: string): string {
  const plugins = activeOf(allBases(PLUGIN_BASES, db), normalizeChoices(db.plugins));
  const skill = agentSkills(db, plugins).find((s) => s.name === skillName);
  if (!skill) throw new Error(`Expected active skill "${skillName}" in sample db`);
  return skillContentHash(skillMarkdown(skill));
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

const tempDir = mkdtempSync(join(tmpdir(), 'buildtrack-local-mcp-test-'));

try {
  // ── 1. Unit tests for SkillGate & skillContentHash ─────────────────────────────────────────
  {
    const h1 = skillContentHash('# Managing projects\n\nHello');
    const h2 = skillContentHash('# Managing projects\n\nHello');
    const h3 = skillContentHash('# Managing projects\n\nHello!');
    check(/^[0-9a-f]{16}$/.test(h1) && h1 === h2 && h1 !== h3, 'skillContentHash returns deterministic 16-char lowercase SHA-256 hex');

    check(
      DEFAULT_GATED_TOOLS.create_project === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.update_project === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.link_to_project === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.unlink_from_project === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.create_task === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.update_task === 'managing-projects' &&
        DEFAULT_GATED_TOOLS.add_note === 'keeping-context' &&
        DEFAULT_GATED_TOOLS.update_about === 'keeping-context' &&
        DEFAULT_GATED_TOOLS.create_budget === 'proposals-and-change-orders' &&
        DEFAULT_GATED_TOOLS.create_invoice === 'progress-billing' &&
        DEFAULT_GATED_TOOLS.create_bill === 'vendor-bills' &&
        DEFAULT_GATED_TOOLS.propose_triage === 'triaging-email',
      'DEFAULT_GATED_TOOLS maps projects, tasks, notes, budgets, invoices, bills, and triage write tools to their required skills',
    );

    const gate = createSkillGate();
    let currentHash = h1;
    const live = (name: string) => (name === 'managing-projects' ? currentHash : undefined);

    check(gate.requiredSkill('create_project') === 'managing-projects' && gate.requiredSkill('company_overview') === undefined, 'requiredSkill returns skill for gated tool and undefined for ungated tool');
    const denied = gate.whyNotCall('s1', 'create_project', live);
    check(
      denied.includes('managing-projects') && denied.includes('skill://managing-projects/SKILL.md') && denied.includes('read_skill'),
      'whyNotCall refuses unread gated tool with actionable skill URI and read_skill guidance',
    );
    check(gate.whyNotCall('s1', 'add_note', live) === '', 'whyNotCall does not block when the required skill is inactive/uninstalled');

    gate.markRead('s1', 'managing-projects', h1);
    check(gate.whyNotCall('s1', 'create_project', live) === '' && gate.whyNotCall('s1', 'update_project', live) === '', 'markRead unlocks all tools sharing that skill for the session');
    check(gate.whyNotCall('s2', 'create_project', live) !== '', 'skill unlock is scoped per sessionId');

    currentHash = h3;
    const stale = gate.whyNotCall('s1', 'update_project', live);
    check(stale.includes('managing-projects') && stale.includes('read_skill'), 'changing live hash re-gates the session until re-read');

    check(gate.acknowledge('s1', 'managing-projects', h1, h3) !== '', 'acknowledge refuses stale hash');
    check(gate.acknowledge('s1', 'managing-projects', h3, h3) === '' && gate.whyNotCall('s1', 'update_project', live) === '', 'acknowledge with matching hash unlocks the session');

    gate.clearSession('s1');
    check(gate.whyNotCall('s1', 'create_project', live) !== '', 'clearSession forgets recorded skill reads');
  }

  // ── 2. ensureLocalToken & host binding guard ───────────────────────────────────────────────
  {
    const tokenDir = join(tempDir, 'secrets');
    const tokenPath = join(tokenDir, 'mcp.token');
    const token1 = ensureLocalToken(tokenPath);
    const token2 = ensureLocalToken(tokenPath);
    check(/^[0-9a-f]{64}$/.test(token1) && token1 === token2 && existsSync(tokenPath), 'ensureLocalToken generates a 32-byte hex token and reloads it stably');
    if (process.platform !== 'win32') {
      check(mode(tokenDir) === '700' && mode(tokenPath) === '600', `ensureLocalToken enforces 0700 dir and 0600 file permissions (got ${mode(tokenDir)}/${mode(tokenPath)})`);
    }

    let rejectedNonLoopback = false;
    try {
      await startLocalMcpServer({
        host: '0.0.0.0' as '127.0.0.1',
        token: token1,
        loadContext: makeLoadContext(makeSampleStore()),
      });
    } catch {
      rejectedNonLoopback = true;
    }
    check(rejectedNonLoopback, 'startLocalMcpServer refuses non-loopback host 0.0.0.0');
  }

  // ── 3. Live 127.0.0.1 HTTP MCP server + real MCP client ────────────────────────────────────
  const store = makeSampleStore();
  const token = ensureLocalToken(join(tempDir, 'live-mcp', 'token'));
  let triageCalls = 0;
  const extraTriageTool = defineTool({
    name: 'propose_triage',
    title: 'Propose a triage item',
    description: 'Test stub for local private mail triage proposal.',
    input: z.object({ messageId: z.string(), summary: z.string() }),
    writes: true,
    run: (_ctx, args) => {
      triageCalls++;
      return { proposed: true, ...args };
    },
  });

  const localServer = await startLocalMcpServer({
    host: '127.0.0.1',
    port: 0,
    token,
    loadContext: makeLoadContext(store),
    extraTools: () => [extraTriageTool],
  });

  try {
    check(localServer.url === `http://127.0.0.1:${localServer.port}/mcp`, `local MCP server listens on 127.0.0.1 (${localServer.url})`);

    // Health endpoint
    const health = await fetch(`http://127.0.0.1:${localServer.port}/health`);
    const healthBody = (await health.json()) as { ok?: boolean };
    check(health.status === 200 && healthBody.ok === true, 'GET /health returns 200 { ok: true }');

    // Auth checks: missing token and wrong token both return 401
    const noAuth = await fetch(localServer.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const badAuth = await fetch(localServer.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${'0'.repeat(token.length)}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const wrongLenAuth = await fetch(localServer.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer short-wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    check(noAuth.status === 401 && badAuth.status === 401 && wrongLenAuth.status === 401, 'unauthenticated and wrong-token requests to /mcp return 401');

    // Connect real MCP client #1
    const conn1 = await connectHttp(localServer.url, token);
    const client1 = conn1.client;
    check(typeof conn1.transport.sessionId === 'string' && conn1.transport.sessionId.length > 0, 'MCP handshake assigns an mcp-session-id persisted across requests');

    // Read-only tools succeed immediately without reading any skill
    const overview = await callTool(client1, 'company_overview');
    const projectsList = await callTool(client1, 'list_records', { collection: 'projects' });
    const projOverview = await callTool(client1, 'project_overview', { projectId: 'p1' });
    check(
      !overview.isError &&
        overview.data?.company === 'Acme Design Build Co.' &&
        !projectsList.isError &&
        Array.isArray(projectsList.data?.records) &&
        projectsList.data.records.length >= 2 &&
        !projOverview.isError &&
        projOverview.data?.project?.id === 'p1',
      'read-only tools (company_overview, list_records, project_overview) succeed immediately without reading any skill',
    );

    // Gated write refused before reading managing-projects
    const beforeCount = store.db.projects.length;
    const refusedCreate = await callTool(client1, 'create_project', { name: 'Blocked Permit Run' });
    check(
      refusedCreate.isError &&
        refusedCreate.error.includes('managing-projects') &&
        refusedCreate.error.includes('read_skill') &&
        store.db.projects.length === beforeCount,
      'create_project before reading managing-projects is hard-refused naming managing-projects and read_skill',
    );

    // read_skill({ name: 'managing-projects' }) unlocks consecutive writes without re-reading
    const readProjSkill = await callTool(client1, 'read_skill', { name: 'managing-projects' });
    check(!readProjSkill.isError && typeof readProjSkill.data?.markdown === 'string', 'read_skill({ name: "managing-projects" }) succeeds');

    const created = await callTool(client1, 'create_project', { name: 'Permit Closeout', jobId: 'j6', status: 'Active' });
    check(!created.isError && typeof created.data?.id === 'string', 'create_project succeeds after reading managing-projects');

    const updated = await callTool(client1, 'update_project', { projectId: created.data.id, status: 'Waiting' });
    check(!updated.isError && updated.data?.status === 'Waiting', 'second consecutive write (update_project) succeeds without re-reading');

    // Session isolation: client #2 has not read managing-projects yet
    const conn2 = await connectHttp(localServer.url, token);
    const client2 = conn2.client;
    check(conn2.transport.sessionId !== conn1.transport.sessionId, 'second MCP client gets a distinct mcp-session-id');
    const c2Refused = await callTool(client2, 'create_project', { name: 'Client 2 Unread' });
    check(c2Refused.isError && c2Refused.error.includes('managing-projects'), 'client #2 is still refused until its own session reads managing-projects');

    // Unlocking via MCP resource read (client.readResource on skill://managing-projects/SKILL.md)
    const resourceRes = await client2.readResource({ uri: 'skill://managing-projects/SKILL.md' });
    check(
      Array.isArray(resourceRes.contents) &&
        resourceRes.contents.length === 1 &&
        'text' in resourceRes.contents[0] &&
        resourceRes.contents[0].text.includes('Managing projects'),
      'client.readResource("skill://managing-projects/SKILL.md") returns the skill markdown',
    );
    const c2Created = await callTool(client2, 'create_project', { name: 'Unlocked Via Resource' });
    check(!c2Created.isError && typeof c2Created.data?.id === 'string', 'MCP skill:// resource read unlocks create_project for that session');

    // Editing managing-projects in db.skills changes its content hash and re-gates client #1 once
    const activePlugins = activeOf(allBases(PLUGIN_BASES, store.db), normalizeChoices(store.db.plugins));
    store.db = saveSkill(
      store.db,
      activePlugins,
      {
        name: 'managing-projects',
        description: 'Updated company project workflow.',
        body: '# Managing projects\n\nAlways set ownerId when creating a project.',
      },
      'Dana Cole',
    ) as TasksDb;

    const refusedAfterEdit = await callTool(client1, 'update_project', { projectId: created.data.id, status: 'Active' });
    check(
      refusedAfterEdit.isError &&
        refusedAfterEdit.error.includes('managing-projects') &&
        refusedAfterEdit.error.includes('read_skill'),
      'editing managing-projects in db.skills invalidates its hash and refuses the next update_project once',
    );

    const reRead = await callTool(client1, 'read_skill', { name: 'managing-projects' });
    const updatedAfterReRead = await callTool(client1, 'update_project', { projectId: created.data.id, status: 'Done' });
    check(!reRead.isError && !updatedAfterReRead.isError && updatedAfterReRead.data?.status === 'Done', 're-reading managing-projects unlocks update_project again');

    // Unlocking keeping-context via ack_skill: refuses wrong/stale hash, accepts matching hash
    const liveKeepingHash = liveHashOf(store.db, 'keeping-context');
    const badAck = await callTool(client1, 'ack_skill', { name: 'keeping-context', hash: 'deadbeef00000000' });
    check(badAck.isError && badAck.error.includes('keeping-context'), 'ack_skill refuses a wrong/stale hash');

    const refusedNote = await callTool(client1, 'add_note', {
      about: [{ collection: 'projects', id: 'p1' }],
      kind: 'note',
      body: 'Should still be blocked after bad ack.',
      toldBy: 'Dana Cole',
    });
    check(refusedNote.isError && refusedNote.error.includes('keeping-context'), 'add_note remains refused after a failed ack_skill');

    const goodAck = await callTool(client1, 'ack_skill', { name: 'keeping-context', hash: liveKeepingHash });
    check(!goodAck.isError && goodAck.data?.acknowledged === 'keeping-context' && goodAck.data?.hash === liveKeepingHash, 'ack_skill accepts the matching live content hash');

    const loggedNote = await callTool(client1, 'add_note', {
      about: [{ collection: 'projects', id: 'p1' }],
      kind: 'note',
      body: 'Flashing delivery confirmed for Tuesday.',
      toldBy: 'Dana Cole',
    });
    check(!loggedNote.isError && typeof loggedNote.data?.note?.id === 'string', 'add_note succeeds after ack_skill unlocks keeping-context');

    // extraTools gating: propose_triage requires triaging-email (and triaging-email documents v2 loop)
    const refusedTriage = await callTool(client1, 'propose_triage', { messageId: 'm1', summary: 'Check invoice' });
    check(refusedTriage.isError && refusedTriage.error.includes('triaging-email') && triageCalls === 0, 'extraTool propose_triage is gated on triaging-email');
    const liveTriageHash = liveHashOf(store.db, 'triaging-email');
    const triageSkillRead = await callTool(client1, 'read_skill', { name: 'triaging-email' });
    const triageMd = String(triageSkillRead.data?.markdown ?? '');
    check(
      !triageSkillRead.isError &&
        triageMd.includes('mail_unfiled') &&
        triageMd.includes('mail_for_record') &&
        triageMd.includes('mail_mark_triaged') &&
        triageMd.includes('mail_rule_add') &&
        triageMd.includes('/email') &&
        triageMd.includes('bucket') &&
        triageMd.includes('summary'),
      'triaging-email skill documents the visual two-pane triage loop, candidate hints, buckets, and /email',
    );
    await callTool(client1, 'ack_skill', { name: 'triaging-email', hash: liveTriageHash });
    const okTriage = await callTool(client1, 'propose_triage', { messageId: 'm1', summary: 'Check invoice' });
    check(!okTriage.isError && okTriage.data?.proposed === true && triageCalls === 1, 'extraTool propose_triage succeeds once triaging-email is read/acknowledged');

    // Expanded SkillGate coverage: create_task, update_task, create_budget, create_invoice, create_bill
    {
      const conn3 = await connectHttp(localServer.url, token);
      const client3 = conn3.client;
      const jobWithApprovedBudget = store.db.jobs.find((j) =>
        store.db.budgets.some((b) => b.jobId === j.id && b.status === 'Approved'),
      )!;
      const sampleCode = store.db.costCodes[0].id;
      const sampleVendor = store.db.accounts.find((a) => a.types.some((t) => t.toLowerCase() === 'vendor'))!.id;

      // 1) create_task & update_task gated on managing-projects
      const refusedTask = await callTool(client3, 'create_task', { name: 'Blocked task', jobId: jobWithApprovedBudget.id });
      const refusedUpdateTask = await callTool(client3, 'update_task', { taskId: store.db.tasks[0].id, done: true });
      check(
        refusedTask.isError &&
          refusedTask.error.includes('managing-projects') &&
          refusedUpdateTask.isError &&
          refusedUpdateTask.error.includes('managing-projects'),
        'create_task and update_task are refused before reading managing-projects',
      );
      await callTool(client3, 'read_skill', { name: 'managing-projects' });
      const createdTask = await callTool(client3, 'create_task', { name: 'Verify framing inspect', jobId: jobWithApprovedBudget.id });
      const updatedTask = await callTool(client3, 'update_task', { taskId: createdTask.data?.id, done: true });
      check(
        !createdTask.isError && typeof createdTask.data?.id === 'string' && !updatedTask.isError && updatedTask.data?.done === true,
        'create_task and update_task succeed after reading managing-projects',
      );

      // 2) create_budget gated on proposals-and-change-orders
      const refusedBudget = await callTool(client3, 'create_budget', {
        jobId: jobWithApprovedBudget.id,
        kind: 'Change Order',
        title: 'Blocked CO',
        lines: [{ group: 'Framing', name: 'Extra blocking', costCodeId: sampleCode, quantity: 2, unit: 'hr', unitCost: 100, markup: 20 }],
      });
      check(
        refusedBudget.isError && refusedBudget.error.includes('proposals-and-change-orders'),
        'create_budget is refused before reading proposals-and-change-orders',
      );
      await callTool(client3, 'read_skill', { name: 'proposals-and-change-orders' });
      const createdBudget = await callTool(client3, 'create_budget', {
        jobId: jobWithApprovedBudget.id,
        kind: 'Change Order',
        title: 'Unlocked CO',
        lines: [{ group: 'Framing', name: 'Extra blocking', costCodeId: sampleCode, quantity: 2, unit: 'hr', unitCost: 100, markup: 20 }],
      });
      check(!createdBudget.isError && typeof createdBudget.data?.id === 'string', 'create_budget succeeds after reading proposals-and-change-orders');

      // 3) create_invoice gated on progress-billing
      const refusedInvoice = await callTool(client3, 'create_invoice', { jobId: jobWithApprovedBudget.id });
      check(
        refusedInvoice.isError && refusedInvoice.error.includes('progress-billing'),
        'create_invoice is refused before reading progress-billing',
      );
      await callTool(client3, 'read_skill', { name: 'progress-billing' });
      const createdInvoice = await callTool(client3, 'create_invoice', { jobId: jobWithApprovedBudget.id });
      check(!createdInvoice.isError && typeof createdInvoice.data?.id === 'string', 'create_invoice succeeds after reading progress-billing');

      // 4) create_bill gated on vendor-bills
      const refusedBill = await callTool(client3, 'create_bill', {
        jobId: jobWithApprovedBudget.id,
        vendorId: sampleVendor,
        lines: [{ description: 'Lumber drop', costCodeId: sampleCode, amount: 500 }],
      });
      check(
        refusedBill.isError && refusedBill.error.includes('vendor-bills'),
        'create_bill is refused before reading vendor-bills',
      );
      await callTool(client3, 'read_skill', { name: 'vendor-bills' });
      const createdBill = await callTool(client3, 'create_bill', {
        jobId: jobWithApprovedBudget.id,
        vendorId: sampleVendor,
        lines: [{ description: 'Lumber drop', costCodeId: sampleCode, amount: 500 }],
      });
      check(!createdBill.isError && typeof createdBill.data?.id === 'string', 'create_bill succeeds after reading vendor-bills');

      await conn3.transport.terminateSession();
      await client3.close();
    }

    // ── 4. Performance check: 20 warm calls each to company_overview, read_skill, brief over 127.0.0.1 ──
    const benchTools: Array<{ label: string; name: string; args: Record<string, unknown> }> = [
      { label: 'company_overview', name: 'company_overview', args: {} },
      { label: 'read_skill', name: 'read_skill', args: { name: 'keeping-context' } },
      { label: 'brief', name: 'brief', args: { about: { collection: 'projects', id: 'p1' } } },
    ];

    // Warm up connection pool, V8 JIT, and tool schemas
    for (const t of benchTools) {
      for (let i = 0; i < 3; i++) {
        const w = await callTool(client1, t.name, t.args);
        if (w.isError) throw new Error(`Warmup failed for ${t.label}: ${w.error}`);
      }
    }

    const allSamples: number[] = [];
    for (const t of benchTools) {
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        const res = await callTool(client1, t.name, t.args);
        const dt = performance.now() - t0;
        if (res.isError) throw new Error(`Perf call failed for ${t.label}: ${res.error}`);
        times.push(dt);
        allSamples.push(dt);
      }
      times.sort((a, b) => a - b);
      const p50 = percentile(times, 50);
      const p95 = percentile(times, 95);
      const max = times[times.length - 1];
      check(
        p95 < 50,
        `127.0.0.1 MCP ${t.label} (20 warm calls) p95 < 50 ms (p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms)`,
      );
    }
    allSamples.sort((a, b) => a - b);
    check(
      percentile(allSamples, 95) < 50,
      `127.0.0.1 MCP combined (60 warm calls) p95=${percentile(allSamples, 95).toFixed(2)}ms < 50 ms`,
    );

    await conn2.transport.terminateSession();
    await client2.close();
    await conn1.transport.terminateSession();
    await client1.close();
  } finally {
    await localServer.close();
  }

  // ── 5. Stdio MCP server end-to-end test over PassThrough streams ───────────────────────────
  {
    const stdioStore = makeSampleStore();
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const stdioHandle = await createStdioMcpServer({
      loadContext: makeLoadContext(stdioStore),
      stdin: clientToServer,
      stdout: serverToClient,
    });

    const responses = new Map<number, { resolve: (msg: Record<string, unknown>) => void }>();
    let buf = '';
    serverToClient.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.id === 'number') {
          const waiter = responses.get(parsed.id);
          if (waiter) {
            responses.delete(parsed.id);
            waiter.resolve(parsed);
          }
        }
      }
    });

    let nextId = 1;
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = nextId++;
        responses.set(id, { resolve });
        clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    try {
      const init = await rpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'stdio-test', version: '1.0.0' },
      });
      check(Boolean((init.result as { serverInfo?: { name?: string } })?.serverInfo?.name === 'buildtrack'), 'stdio MCP server completes initialize handshake');
      clientToServer.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

      const stdioRefused = (await rpc('tools/call', { name: 'create_project', arguments: { name: 'Stdio Blocked' } })).result as { isError?: boolean; content?: { text: string }[] };
      check(
        stdioRefused?.isError === true && stdioRefused.content?.[0]?.text.includes('managing-projects'),
        'stdio MCP server refuses create_project before managing-projects is read',
      );

      const stdioRead = (await rpc('tools/call', { name: 'read_skill', arguments: { name: 'managing-projects' } })).result as { isError?: boolean };
      const stdioCreated = (await rpc('tools/call', { name: 'create_project', arguments: { name: 'Stdio Unlocked' } })).result as { isError?: boolean };
      check(!stdioRead?.isError && !stdioCreated?.isError, 'stdio MCP server unlocks create_project after read_skill');

      // Mutate skill externally and confirm stdio server picks up the new hash on the next call
      const plugins = activeOf(allBases(PLUGIN_BASES, stdioStore.db), normalizeChoices(stdioStore.db.plugins));
      stdioStore.db = saveSkill(
        stdioStore.db,
        plugins,
        { name: 'managing-projects', description: 'Edited during stdio session.', body: '# Updated' },
        'Dana Cole',
      ) as TasksDb;
      const stdioReGated = (await rpc('tools/call', { name: 'create_project', arguments: { name: 'Stdio Re-gated' } })).result as { isError?: boolean; content?: { text: string }[] };
      check(
        stdioReGated?.isError === true && stdioReGated.content?.[0]?.text.includes('managing-projects'),
        'stdio MCP server detects mid-session skill edits and re-gates until re-read',
      );
    } finally {
      await stdioHandle.close();
      clientToServer.end();
      serverToClient.end();
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} skill-gate check(s) failed` : '\nAll skill-gate checks passed');
process.exit(failures ? 1 : 0);
