import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { handleAgentRequest } from '../src/agent/http';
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
  console.log('Delegation and direct MCP routing passed');
} finally {
  globalThis.fetch = original;
}
