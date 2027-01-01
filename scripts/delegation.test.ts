import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { handleAgentRequest } from '../src/agent/http';
import { buildJob, contractTotal } from '../src/jobs';
import { browserSnapshot } from '../src/record-access';
import { diffRecords, RecordAccessDenied, writePartialChanges } from '../src/records';
import { ALL_LISTS } from '../src/seed';
import { FakeSupabase } from './fake-supabase';

const sb = new FakeSupabase();
sb.companies.push({ id: 'company', name: 'Example', created_at: '2026-01-01' });
const env = { supabaseUrl: 'https://db.example', supabaseKey: 'example', workspaceUrl: 'https://pi.example' };
const signIn = async () => ({
  sb: sb as never,
  claims: { sub: 'member', client_id: 'test', email: 'test@example.org' },
});
const endpoint = new URL('https://app.example/mcp');
async function connect(mode?: string) {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(endpoint, {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        request.headers.set('authorization', 'Bearer sample');
        request.headers.set('x-buildtrack-label', 'Shop');
        if (mode) request.headers.set('x-buildtrack-mode', mode);
        return handleAgentRequest(request, env, signIn);
      },
    }),
  );
  return client;
}
const original = globalThis.fetch;
const calls: unknown[] = [];
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://pi.example/api/delegate');
  assert.equal(init?.redirect, 'error');
  const headers = new Headers(init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer sample');
  assert.equal(headers.get('x-buildtrack-company'), 'company');
  calls.push(JSON.parse(String(init?.body)));
  return Response.json({ taskId: crypto.randomUUID(), state: 'submitted' });
};
try {
  const client = await connect();
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    'ask_agent',
    'cancel_task',
    'delegate_task',
    'get_task_status',
    'reply_to_task',
  ]);
  const result = await client.callTool({ name: 'ask_agent', arguments: { message: 'Find jobs' } });
  assert.equal(result.structuredContent?.state, 'submitted');
  assert.deepEqual(calls, [{ tool: 'ask_agent', message: 'Find jobs', label: 'Shop' }]);
  await client.close();
  const direct = await connect('direct');
  const names = (await direct.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('company_overview') && !names.includes('delegate_task'));
  await direct.close();
  assert.equal((await handleAgentRequest(new Request(endpoint), env, signIn)).status, 401);
  sb.restricted = true;
  const before = sb.calls.select;
  for (const mode of ['direct', 'agent']) {
    const request = new Request(endpoint, { headers: { authorization: 'Bearer sample', 'x-buildtrack-mode': mode } });
    assert.equal((await handleAgentRequest(request, env, signIn)).status, 403);
  }
  assert.equal(sb.calls.select, before + 2, 'each request only selects the caller’s companies');
  const sorts = new Map<string, number>();
  const empty = await browserSnapshot(sb.client, 'company', sorts);
  assert.equal(empty.kind, 'partial');
  for (const list of ALL_LISTS) assert.deepEqual(Reflect.get(empty.db, list), []);
  sb.rows.set('job', { company_id: 'company', collection: 'jobs', id: 'one', data: { id: 'one', name: 'Job' }, sort: 0, origin: null });
  sb.scopedJobs = [{ id:'two', sort:2, data:{id:'two', name:'Assigned', address:'', status:'Lead'} }];
  sb.scopedAccounts = [{ id:'a', sort:1, data:{id:'a', name:'Supplier'} }];
  const partial = await browserSnapshot(sb.client, 'company', sorts);
  assert.equal(partial.kind, 'partial');
  assert.equal(partial.financials, 'hidden');
  assert.deepEqual(partial.db.jobs.map(job => job.id), ['two']);
  assert.equal(partial.db.accounts[0].id, 'a');
  const renamed = buildJob({name:'Renamed'}, partial.db.jobs[0]);
  assert.equal('total' in renamed, false);
  assert.equal('projectedCost' in renamed, false);
  assert.equal(contractTotal([renamed]), undefined);
  const next = { ...partial.db, jobs: [renamed] };
  const changes = diffRecords({ ...partial.db }, next, sorts, 'browser');
  assert.deepEqual(changes.deletes, []);
  assert.deepEqual(changes.upserts.map(r => r.collection), ['jobs']);
  await assert.rejects(writePartialChanges(sb.client, 'company', {
    upserts: Array.from({ length: 501 }, () => changes.upserts[0]), deletes: [],
  }, { id: 'batch', description: 'Restricted save' }), RecordAccessDenied);
  sb.scopedJobs = null;
  await assert.rejects(browserSnapshot(sb.client, 'company', sorts));
  sb.restricted = null;
  await assert.rejects(browserSnapshot(sb.client, 'company', sorts), /verify record access/);
  console.log('Delegation and direct MCP routing passed');
} finally {
  globalThis.fetch = original;
}
