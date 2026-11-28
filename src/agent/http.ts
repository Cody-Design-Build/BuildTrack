// The agent server's HTTP side: sign-in, loading the company's data, and handing the request to
// the MCP server (server.ts). Runs as a Vercel function (api/mcp.ts) at /mcp.
//
// Every request carries the person's own Supabase access token (from BuildTrack's OAuth sign-in,
// see docs/agents.md), and every read and write uses that token, so the database's access rules
// apply exactly as in the app: one company's data only, and team changes only for owners and
// admins. The server never holds a secret key.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createMcpHandler, type ServerEvent, type ServerEventBus } from '@modelcontextprotocol/server';
import { readyDb } from '../seed';
import { diffRecords, loadRecords, META, writeChanges, type AnyDb, type Sorts } from '../records';
import { describeChange } from '../core/history/describe';
import { readHistory } from '../core/history/query';
import { activeOf, normalizeChoices } from '../plugins/activation';
import { PLUGIN_BASES } from '../plugins/bases';
import { allBases } from '../plugins/installed';
import { buildServer, toolCall, type ClientSays } from './server';
import type { AgentContext } from './sdk';

export interface AgentEnv {
  supabaseUrl?: string;
  supabaseKey?: string; // the publishable key: safe anywhere, the access rules protect the data
}

const ORIGIN = 'agent';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

/** Where this server lives, e.g. https://app.buildtrack.run/mcp. */
const resourceUrl = (request: Request) => `${new URL(request.url).origin}/mcp`;
const metadataUrl = (request: Request) => `${new URL(request.url).origin}/.well-known/oauth-protected-resource/mcp`;

/** RFC 9728: tells MCP clients to sign in through BuildTrack's Supabase OAuth server. */
export function protectedResourceMetadata(request: Request, env: AgentEnv) {
  return {
    resource: resourceUrl(request),
    authorization_servers: [`${env.supabaseUrl}/auth/v1`],
    bearer_methods_supported: ['header'],
    resource_name: 'BuildTrack',
    resource_documentation: 'https://github.com/Cody-Design-Build/BuildTrack/blob/main/docs/agents.md',
  };
}

const unauthorized = (request: Request, error: string, description: string) =>
  json(401, { error, error_description: description }, {
    'www-authenticate': `Bearer resource_metadata="${metadataUrl(request)}", error="${error}", error_description="${description}"`,
  });

/**
 * Loads the company's data and builds the tools' context: every read and write goes through `sb`,
 * as the signed-in person. Saving uses the same record sync as the app (src/records.ts), so lists,
 * single values ($meta: plugins, company details, theme) and cleared values all reach the database.
 */
export async function agentContext(sb: SupabaseClient, company: { id: string; name: string }, user: AgentContext['user']): Promise<AgentContext> {
  const sorts: Sorts = new Map();
  let stored = await loadRecords(sb, company.id, sorts); // what the database holds
  const db = readyDb(stored); // the same as the app: every list, and samples for a list the company has never had
  return {
    db,
    plugins: activeOf(allBases(PLUGIN_BASES, db), normalizeChoices(db.plugins)),
    company,
    user,
    save: async (db, opts) => {
      const next = db as unknown as AnyDb;
      const changes = diffRecords(stored, next, sorts, ORIGIN);
      const description = opts?.description || describeChange(stored, next, changes);
      await writeChanges(sb, company.id, changes, { id: crypto.randomUUID(), description, ...toolCall() });
      stored = next;
    },
    rpc: async <T,>(fn: string, args?: Record<string, unknown>) => {
      const { data, error } = await sb.rpc(fn, { company: company.id, ...args });
      if (error) throw new Error(error.message);
      return data as T;
    },
    history: (filter) => readHistory(sb, company.id, db.team, filter),
  };
}

/** The MCP side of one request for a signed-in person's company. `bus` carries change notifications to agents listening for them. */
export const mcpHandlerFor = (ctx: AgentContext, bus?: ServerEventBus, says?: ClientSays) =>
  createMcpHandler(() => buildServer(ctx, says), { onerror: (e) => console.error('[mcp]', e.message), ...(bus ? { bus } : {}) });

/**
 * What the client says about this request's calls, kept in history: `X-BuildTrack-Label` (the
 * CLI's name for a run, percent-encoded UTF-8, cut to 80 characters) and `X-BuildTrack-Confirm:
 * flag` (the CLI's --yes answered any confirmation).
 */
export function clientSays(headers: Headers): ClientSays {
  const raw = headers.get('x-buildtrack-label') ?? '';
  let label = raw;
  try {
    label = decodeURIComponent(raw);
  } catch {
    // not percent-encoded: keep it as sent
  }
  label = label.trim().slice(0, 80);
  return { ...(label ? { label } : {}), ...(headers.get('x-buildtrack-confirm') === 'flag' ? { yesByFlag: true } : {}) };
}

/** Who a bearer token signs in (its claims, or none when it isn't valid), and a database client acting as them. */
export type SignIn = (token: string, env: Required<AgentEnv>) => Promise<{ sb: SupabaseClient; claims?: Record<string, unknown> }>;

/** Production sign-in: Supabase checks the token, and every read and write carries it. */
const supabaseSignIn: SignIn = async (token, env) => {
  const sb = createClient(env.supabaseUrl, env.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await sb.auth.getClaims(token);
  return { sb, claims: error ? undefined : (data?.claims as Record<string, unknown> | undefined) };
};

/** What a change to one record means for agents: their tools, or their skills, changed. */
export function eventsFor(row: { collection?: string; id?: string }): ServerEvent[] {
  // plugins switched on or off change the tools, the records and the skills on offer
  // (and so does installing, updating or removing one)
  if ((row.collection === META && row.id === 'plugins') || row.collection === 'installedPlugins') return [{ kind: 'tools_list_changed' }, { kind: 'resources_list_changed' }];
  if (row.collection === 'skills' && row.id) return [{ kind: 'resources_list_changed' }, { kind: 'resource_updated', uri: `skill://${row.id}/SKILL.md` }];
  return [];
}

/**
 * Change notifications for agents that keep a `subscriptions/listen` stream open: while one is
 * open, this watches the company's records over Supabase Realtime (as the signed-in person, so
 * the access rules apply) and tells the agent when plugins or skills change. Each Vercel instance
 * watches for its own streams, so no shared message bus is needed.
 */
function realtimeBus(sb: SupabaseClient, companyId: string, token: string): ServerEventBus {
  const listeners = new Set<(e: ServerEvent) => void>();
  let channel: ReturnType<SupabaseClient['channel']> | null = null;
  const publish = (e: ServerEvent) => listeners.forEach((l) => l(e));
  return {
    publish,
    subscribe(listener) {
      listeners.add(listener);
      if (!channel) {
        void sb.realtime.setAuth(token);
        channel = sb
          .channel(`agent:${companyId}:${crypto.randomUUID()}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: `company_id=eq.${companyId}` }, (payload) => {
            const row = (payload.eventType === 'DELETE' ? payload.old : payload.new) as { collection?: string; id?: string; company_id?: string };
            // deletes aren't filtered by Realtime: check the company ourselves (as useCloudSync in src/cloud.ts does)
            if (row.company_id && row.company_id !== companyId) return;
            eventsFor(row).forEach(publish);
          })
          .subscribe();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size && channel) {
          void sb.removeChannel(channel);
          channel = null;
        }
      };
    },
  };
}

/** Serves /mcp and its sign-in metadata. `signIn` is replaced only by tests and scripts/agent-dev.mjs. */
export async function handleAgentRequest(request: Request, env: AgentEnv, signIn: SignIn = supabaseSignIn): Promise<Response> {
  const url = new URL(request.url);
  if (!env.supabaseUrl || !env.supabaseKey) return json(503, { error: 'not_configured', error_description: 'This BuildTrack has no Supabase project, so there is no shared data for agents to use.' });

  if (url.searchParams.get('meta') === 'resource' || url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
    return json(200, protectedResourceMetadata(request, env), { 'access-control-allow-origin': '*' });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        'access-control-allow-headers': '*',
        'access-control-expose-headers': 'www-authenticate, mcp-session-id',
      },
    });
  }

  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return unauthorized(request, 'invalid_request', 'Sign in to BuildTrack to use it from an agent.');

  const { sb, claims } = await signIn(token, { supabaseUrl: env.supabaseUrl, supabaseKey: env.supabaseKey });
  if (!claims?.sub) return unauthorized(request, 'invalid_token', 'The sign-in has expired or is not valid. Sign in again.');
  const email = String(claims.email ?? '').toLowerCase();
  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const user = { email, name: String(meta.full_name || meta.name || email.split('@')[0] || 'Someone') };

  const { data: companies, error: companyError } = await sb.from('companies').select('id,name').order('created_at');
  if (companyError) return json(500, { error: 'server_error', error_description: companyError.message });
  if (!companies?.length) return json(403, { error: 'insufficient_scope', error_description: 'This account is not a member of any company in BuildTrack.' });
  // with several companies, a client can pick one; otherwise the oldest
  const wanted = request.headers.get('x-buildtrack-company');
  const company = (companies.find((c) => c.id === wanted) ?? companies[0]) as { id: string; name: string };

  let ctx: AgentContext;
  try {
    ctx = await agentContext(sb, company, user);
  } catch (e) {
    return json(500, { error: 'server_error', error_description: e instanceof Error ? e.message : String(e) });
  }

  return mcpHandlerFor(ctx, realtimeBus(sb, company.id, token), clientSays(request.headers)).fetch(request, { authInfo: { token, clientId: String(claims.client_id ?? 'buildtrack'), scopes: [], expiresAt: Number(claims.exp) || undefined } });
}
