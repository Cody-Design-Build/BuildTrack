// Reading a company's Dropbox connection for a server function (/api/files and /api/pdf): opens
// the sealed refresh token with FILES_TOKEN_KEY and returns a ready Session plus the company's
// chosen folders. Always reads through the signed-in person's Supabase client so the database's
// access rules decide.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgentEnv } from '../agent/signin';
import type { Roots } from './api';
import { keyring, open, type Keyring } from './crypto';
import { rootFor, sessionKey, type DropboxApp, type Session } from './dropbox';

export const PROVIDER = 'dropbox';
export const NOT_SET_UP = 'This BuildTrack has no Dropbox app set up. Whoever runs it sets DROPBOX_APP_KEY, DROPBOX_APP_SECRET and FILES_TOKEN_KEY (docs/files.md).';
export const NOT_CONNECTED = 'Dropbox isn\'t connected. An owner or admin can connect it in Settings → Files.';

export interface FilesEnv extends AgentEnv {
  dropboxAppKey?: string;
  dropboxAppSecret?: string;
  tokenKey?: string;
  tokenKeyPrevious?: string;
}

/** The connection row as members read it from `file_connections`. */
export interface ConnectionRow {
  refresh_token: string;
  key_id: string;
  account_id: string;
  account_name: string;
  team_id: string | null;
  root_namespace: string | null;
  roots: Roots;
  connected_by: string | null;
  connected_at: string;
  updated_at: string;
}

/** Why the company's Dropbox connection couldn't be opened for this request. */
export class ConnectionProblem extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Reads the company's Dropbox connection row as the signed-in person. */
export async function readConnectionRow(sb: SupabaseClient, companyId: string): Promise<ConnectionRow | undefined> {
  const { data, error } = await sb.from('file_connections')
    .select('refresh_token,key_id,account_id,account_name,team_id,root_namespace,roots,connected_by,connected_at,updated_at')
    .eq('company_id', companyId).eq('provider', PROVIDER).limit(1);
  if (error) throw new ConnectionProblem(500, 'server_error', error.message);
  return (data as ConnectionRow[] | null)?.[0];
}

/** Builds a Session for `companyId` from a stored connection row. */
export function sessionFromRow(companyId: string, app: DropboxApp, ring: Keyring, row: ConnectionRow): Session {
  const cacheKey = sessionKey(companyId, PROVIDER, row.refresh_token);
  return { app, cacheKey, refreshToken: open(ring, companyId, PROVIDER, row.refresh_token, row.key_id), root: rootFor(cacheKey, row.root_namespace) };
}

/** Opens the company's Dropbox connection and chosen folders for one request, or throws ConnectionProblem / KeyProblem. */
export async function openConnection(
  sb: SupabaseClient,
  companyId: string,
  env: FilesEnv,
  deps: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ session: Session; roots: Roots }> {
  if (!env.dropboxAppKey || !env.dropboxAppSecret || !env.tokenKey) throw new ConnectionProblem(503, 'not_configured', NOT_SET_UP);
  const ring = keyring(env.tokenKey, env.tokenKeyPrevious);
  const app: DropboxApp = {
    key: env.dropboxAppKey,
    secret: env.dropboxAppSecret,
    fetch: deps.fetch ?? fetch,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
  const row = await readConnectionRow(sb, companyId);
  if (!row) throw new ConnectionProblem(409, 'not_connected', NOT_CONNECTED);
  return { session: sessionFromRow(companyId, app, ring, row), roots: row.roots ?? {} };
}
