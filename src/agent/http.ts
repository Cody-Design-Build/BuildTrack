// The agent server's HTTP side: the tools' context on the company's data, and handing the request
// to the MCP server (server.ts). Runs as a Vercel function (api/mcp.js) at /mcp.
//
// Every request carries the person's own Supabase access token (from BuildTrack's OAuth sign-in,
// see docs/agents.md), checked in ./signin.ts, and every read and write uses that token, so the
// database's access rules apply exactly as in the app: one company's data only, and team changes
// only for owners and admins. The server never holds a secret key.
import type { SupabaseClient } from '@supabase/supabase-js';
import { createMcpHandler, type ServerEvent, type ServerEventBus } from '@modelcontextprotocol/server';
import { diffRecords, META, writeChanges, type AnyDb } from '../records';
import { describeChange } from '../core/history/describe';
import { readHistory } from '../core/history/query';
import { buildServer, toolCall, type ClientSays } from './server';
import { parseSkillHashHeader } from './skill-gate';
import { json, loadCompany, signInRequest, supabaseSignIn, type AgentEnv, type SignIn, type SignedIn } from './signin';
import { AGENT_FILES_OPS, FilesRefused, type AgentContext, type PdfReply } from './sdk';
import { filesAs, type FilesDeps, type FilesEnv } from '../files-server/http';

export type { AgentEnv, SignIn } from './signin';

const ORIGIN = 'agent';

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
export async function agentContext(sb: SupabaseClient, company: { id: string; name: string }, user: AgentContext['user'], ask?: AskPdf, files: AgentContext['files'] = noFiles): Promise<AgentContext> {
  const loaded = await loadCompany(sb, company.id);
  const { db, plugins, sorts } = loaded;
  let stored = loaded.stored; // what the database holds
  const callPdf = ask ?? noPdf;
  return {
    db,
    plugins,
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
    hasPdf: !!ask,
    pdf: async (req, opts) => (await callPdf('document' in req ? { ...req } : { document: req, ...(opts?.layout ? { layout: opts.layout } : {}) })) as unknown as PdfReply,
    templates: callPdf,
    files,
  };
}

const noFiles: AgentContext['files'] = async () => {
  throw new FilesRefused('not_configured', 'This BuildTrack has no Files service, so agents can\'t reach Dropbox here.');
};

/**
 * The Files service for agents' tools, as the person `signedIn` signs in: in this process, through
 * the same function /api/files runs after its sign-in (filesAs), so the person's own database
 * client reads the connection, their company and user id key the allowances, and every Dropbox id
 * is confined to the chosen folders. No token is sent anywhere and nothing is privileged. Only the
 * operations in AGENT_FILES_OPS.
 */
export const filesFor = (signedIn: SignedIn, env: FilesEnv, deps: FilesDeps = {}): AgentContext['files'] => async (req) => {
  const { op } = req as { op: string };
  if (!(AGENT_FILES_OPS as readonly string[]).includes(op)) throw new FilesRefused('invalid_request', `Agents can't ask the Files service for ${JSON.stringify(op)}.`);
  const res = await filesAs(signedIn, req, '', env, deps);
  const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
  if (!res.ok) throw new FilesRefused(body.error ?? 'server_error', body.error_description || `The Files service answered ${res.status}.`, Number(res.headers.get('retry-after')) || undefined);
  return body as never;
};

/** Asks this BuildTrack's PDF function (/api/pdf) as the signed-in person: a document's PDF, or work on the templates. */
export type AskPdf = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

const noPdf: AskPdf = async () => {
  throw new Error("This BuildTrack doesn't know its own address, so it won't send your sign-in to make a PDF. Its operator sets APP_URL (docs/self-hosting.md).");
};

/**
 * This deployment's own address, where the agent server may send the person's token (to /api/pdf).
 * It comes from settings, never from the request: a request's URL is built from its Host or
 * X-Forwarded-Host, which whoever sends it chooses. APP_URL when set (a self-host names its
 * address there); else, on Vercel's production, the project's production domain, which Vercel
 * sets. Anywhere else there's none, and download_pdf refuses rather than guess.
 */
export function ownOrigin(env: Record<string, string | undefined>): string | undefined {
  const named = env.APP_URL || (env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
  try {
    const url = new URL(named);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This BuildTrack's own PDF function (/api/pdf), asked with the person's token, so it signs in as
 * them: the same PDF a person or the CLI gets, and the same checks on the templates as Settings.
 */
export const pdfFrom = (origin: string, token: string, companyId: string): AskPdf => async (request) => {
  const res = await fetch(`${origin}/api/pdf`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-buildtrack-company': companyId, 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error_description?: string };
  if (!res.ok) throw new Error(body.error_description || `The PDF function answered ${res.status}.`);
  return body;
};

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
  const skillHashes = parseSkillHashHeader(headers.get('x-buildtrack-skill-hashes'));
  return {
    ...(label ? { label } : {}),
    ...(headers.get('x-buildtrack-confirm') === 'flag' ? { yesByFlag: true } : {}),
    ...(Object.keys(skillHashes).length > 0 ? { skillHashes } : {}),
  };
}

/** Collections reflected in `renderMirror()` whose mutations invalidate `buildtrack://workspace/...` MCP resources. */
export const MIRROR_COLLECTIONS = new Set([
  'jobs',
  'projects',
  'projectLinks',
  'tasks',
  'people',
  'accounts',
  'memberships',
  'jobLinks',
  'notes',
  'abouts',
  'budgets',
  'budgetLines',
  'invoices',
  'payments',
  'bills',
  'expenses',
  'bids',
  'bidPackages',
  'costCodes',
  'team',
  'folderTemplates',
]);

const MIRROR_META_IDS = new Set(['companyName', 'companyLicense']);

/** What a change to one record means for agents: their tools, skills, or workspace resources changed. */
export function eventsFor(row: { collection?: string; id?: string }): ServerEvent[] {
  // plugins switched on or off change the tools, the records and the skills on offer
  // (and so does installing, updating or removing one)
  if ((row.collection === META && row.id === 'plugins') || row.collection === 'installedPlugins') return [{ kind: 'tools_list_changed' }, { kind: 'resources_list_changed' }];
  if (row.collection === 'skills' && row.id) return [{ kind: 'resources_list_changed' }, { kind: 'resource_updated', uri: `skill://${row.id}/SKILL.md` }];
  if (row.collection && MIRROR_COLLECTIONS.has(row.collection)) return [{ kind: 'resources_list_changed' }];
  if (row.collection === META && row.id && MIRROR_META_IDS.has(row.id)) return [{ kind: 'resources_list_changed' }];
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

/**
 * Serves /mcp and its sign-in metadata. `signIn` and `filesDeps` (a fake Dropbox, the clock) are
 * replaced only by tests and scripts/agent-dev.mjs. `env` carries the Files service's settings
 * (FilesEnv), which its tools use in this process.
 */
export async function handleAgentRequest(request: Request, env: FilesEnv, signIn: SignIn = supabaseSignIn, filesDeps: FilesDeps = {}): Promise<Response> {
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

  const signedIn = await signInRequest(request, env, signIn, (error, description) => unauthorized(request, error, description));
  if (signedIn instanceof Response) return signedIn;
  const { sb, token, claims, user, company } = signedIn;

  let ctx: AgentContext;
  try {
    ctx = await agentContext(sb, company, user, env.appUrl ? pdfFrom(env.appUrl, token, company.id) : undefined, filesFor(signedIn, env, filesDeps));
  } catch (e) {
    return json(500, { error: 'server_error', error_description: e instanceof Error ? e.message : String(e) });
  }

  return mcpHandlerFor(ctx, realtimeBus(sb, company.id, token), clientSays(request.headers)).fetch(request, { authInfo: { token, clientId: String(claims.client_id ?? 'buildtrack'), scopes: [], expiresAt: Number(claims.exp) || undefined } });
}
