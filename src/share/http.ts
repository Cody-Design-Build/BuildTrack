// Public serverless handler for /api/share (bundled into api/_share.mjs for api/share.js).
//
// Uses ONLY the Supabase URL + publishable key (never a secret/service_role key) and calls
// two locked-down SECURITY DEFINER RPCs (`read_share_link`, `sign_share_link`) with the SHA-256
// hex digest of the raw share token.
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { ShareSignature } from './types';

export interface ShareEnv {
  supabaseUrl?: string;
  supabaseKey?: string;
}

export type ShareRpcFn = 'read_share_link' | 'sign_share_link';

export type ShareRpcCaller = (
  fn: ShareRpcFn,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

export interface ShareDeps {
  rpc?: ShareRpcCaller;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
export const MAX_DRAWN_SIGNATURE_BYTES = 150 * 1024;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...headers,
    },
  });

export function hashShareTokenServer(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function defaultRpc(env: ShareEnv): ShareRpcCaller | null {
  if (!env.supabaseUrl || !env.supabaseKey) return null;
  const sb = createClient(env.supabaseUrl, env.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return async (fn, args) => {
    const { data, error } = await sb.rpc(fn, args);
    return { data, error: error ? { message: error.message, code: error.code } : null };
  };
}

function parseSignature(raw: unknown): ShareSignature | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Signature must be an object.';
  }
  const obj = raw as { mode?: unknown; text?: unknown; dataUrl?: unknown };
  if (obj.mode === 'typed') {
    if (typeof obj.text !== 'string') return 'Typed signature must include text.';
    const text = obj.text.trim();
    if (!text || text.length > 200) return 'Typed signature must be 1 to 200 characters.';
    return { mode: 'typed', text };
  }
  if (obj.mode === 'drawn') {
    if (typeof obj.dataUrl !== 'string') return 'Drawn signature must include a PNG data URL.';
    if (!PNG_DATA_URL_RE.test(obj.dataUrl)) {
      return 'Drawn signature must be a valid PNG data URL (data:image/png;base64,...).';
    }
    if (Buffer.byteLength(obj.dataUrl, 'utf8') > MAX_DRAWN_SIGNATURE_BYTES) {
      return 'Drawn signature exceeds the 150 KB size limit.';
    }
    return { mode: 'drawn', dataUrl: obj.dataUrl };
  }
  return 'Signature mode must be "typed" or "drawn".';
}

export async function handleShareRequest(
  request: Request,
  env: ShareEnv,
  deps?: ShareDeps,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return json(405, { error: 'method_not_allowed', error_description: 'Use GET or POST.' }, { allow: 'GET, POST' });
  }

  const rpc = deps?.rpc ?? defaultRpc(env);
  if (!rpc) {
    return json(503, { error: 'not_configured', error_description: 'Live share links are not configured on this server.' });
  }

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const token = url.searchParams.get('token')?.trim() ?? '';
    if (!token) {
      return json(400, { error: 'invalid_request', error_description: 'Missing share token.' });
    }
    if (!TOKEN_RE.test(token)) {
      return json(400, { error: 'invalid_request', error_description: 'Invalid share token format.' });
    }

    const { data, error } = await rpc('read_share_link', { p_token_hash: hashShareTokenServer(token) });
    if (error) {
      return json(500, { error: 'server_error', error_description: error.message });
    }
    if (!data) {
      return json(404, { error: 'not_found', error_description: 'This share link is invalid, expired, or has been revoked.' });
    }
    return json(200, data);
  }

  // POST: submit customer signature
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json(400, { error: 'invalid_request', error_description: 'Send a JSON body with token, signerName, and signature.' });
  }
  const b = body as { token?: unknown; signerName?: unknown; signature?: unknown };
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  if (!token || !TOKEN_RE.test(token)) {
    return json(400, { error: 'invalid_request', error_description: 'Invalid or missing share token.' });
  }
  const signerName = typeof b.signerName === 'string' ? b.signerName.trim() : '';
  if (!signerName || signerName.length > 200) {
    return json(400, { error: 'invalid_request', error_description: 'Signer name must be 1 to 200 characters.' });
  }
  const sig = parseSignature(b.signature);
  if (typeof sig === 'string') {
    return json(400, { error: 'invalid_request', error_description: sig });
  }

  const { data, error } = await rpc('sign_share_link', {
    p_token_hash: hashShareTokenServer(token),
    p_signer_name: signerName,
    p_signature: sig,
  });

  if (error) {
    const msg = error.message || 'Could not record signature.';
    const lower = msg.toLowerCase();
    if (lower.includes('already been signed')) {
      return json(409, { error: 'already_signed', error_description: msg });
    }
    if (lower.includes('not found') || lower.includes('revoked') || lower.includes('expired')) {
      return json(404, { error: 'not_found', error_description: msg });
    }
    if (lower.includes('does not allow signing') || lower.includes('invalid') || lower.includes('exceeds') || lower.includes('must be')) {
      return json(400, { error: 'invalid_request', error_description: msg });
    }
    return json(500, { error: 'server_error', error_description: msg });
  }

  return json(200, data);
}
