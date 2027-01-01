// Sign-in and the company's data, shared by the server's functions: /mcp (./http.ts)
// and /api/pdf (src/documents/server/http.ts).
//
// Every request carries the person's own Supabase access token, and every read and write uses
// that token, so the database's access rules apply exactly as in the app: one company's data
// only. The server never holds a secret key.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { restrictedRecords } from '../record-access';
import { readyDb } from '../seed';
import { loadRecords, type Sorts } from '../records';
import { activeOf, normalizeChoices } from '../plugins/activation';
import { PLUGIN_BASES } from '../plugins/bases';
import type { AgentContext } from './sdk';

export interface AgentEnv {
  supabaseUrl?: string;
  supabaseKey?: string; // the publishable key: safe anywhere, the access rules protect the data
  /** This deployment's own address (ownOrigin() in ./http.ts), where the person's token may be sent. Never taken from a request. */
  workspaceUrl?: string;
  appUrl?: string;
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

/** Who a bearer token signs in (its claims, or none when it isn't valid), and a database client acting as them. */
export type SignIn = (token: string, env: { supabaseUrl: string; supabaseKey: string }) => Promise<{ sb: SupabaseClient; claims?: Record<string, unknown> }>;

/** Production sign-in: Supabase checks the token, and every read and write carries it. */
export const supabaseSignIn: SignIn = async (token, env) => {
  const sb = createClient(env.supabaseUrl, env.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await sb.auth.getClaims(token);
  return { sb, claims: error ? undefined : (data?.claims as Record<string, unknown> | undefined) };
};

/** A signed-in request: the person, the company it acts in, and a database client acting as them. */
export interface SignedIn {
  sb: SupabaseClient;
  token: string;
  claims: Record<string, unknown>;
  user: AgentContext['user'];
  company: { id: string; name: string };
}

/** Why a request isn't signed in, as `unauthorized` turns it into a 401 reply. */
export type Unauthorized = (error: 'invalid_request' | 'invalid_token', description: string) => Response;

/**
 * Checks the request's bearer token and picks its company: the one `X-BuildTrack-Company` names
 * if the person is a member of it, otherwise their oldest. Loads no records. Returns the reply to
 * send instead when the request can't go ahead.
 */
export async function signInRequest(request: Request, env: AgentEnv, signIn: SignIn, unauthorized: Unauthorized): Promise<SignedIn | Response> {
  if (!env.supabaseUrl || !env.supabaseKey) return json(503, { error: 'not_configured', error_description: 'This BuildTrack has no Supabase project, so there is no shared data to use.' });
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return unauthorized('invalid_request', 'Sign in to BuildTrack to use it from an agent.');

  const { sb, claims } = await signIn(token, { supabaseUrl: env.supabaseUrl, supabaseKey: env.supabaseKey });
  if (!claims?.sub) return unauthorized('invalid_token', 'The sign-in has expired or is not valid. Sign in again.');
  const email = String(claims.email ?? '').toLowerCase();
  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const user = { email, name: String(meta.full_name || meta.name || email.split('@')[0] || 'Someone') };

  const { data: companies, error } = await sb.from('companies').select('id,name').order('created_at');
  if (error) return json(500, { error: 'server_error', error_description: error.message });
  if (!companies?.length) return json(403, { error: 'insufficient_scope', error_description: 'This account is not a member of any company in BuildTrack.' });
  const wanted = request.headers.get('x-buildtrack-company');
  const company = (companies.find((c) => c.id === wanted) ?? companies[0]) as { id: string; name: string };
  return { sb, token, claims, user, company };
}

export class RestrictedRecords extends Error {
  constructor() {
    super('This operation requires access to the full workspace.');
  }
}

/**
 * The company's data as the app sees it (every list, and samples for a list the company has
 * never had), what the database holds, and the plugins that are on.
 */
export async function loadCompany(sb: SupabaseClient, companyId: string) {
  if (await restrictedRecords(sb, companyId)) throw new RestrictedRecords();
  const sorts: Sorts = new Map();
  const stored = await loadRecords(sb, companyId, sorts);
  const db = readyDb(stored);
  return { db, stored, sorts, plugins: activeOf(PLUGIN_BASES, normalizeChoices(db.plugins)) };
}
