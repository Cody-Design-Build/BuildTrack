// Pure Node loopback PKCE OAuth flow and mode-0600 local secret store for Gmail on BuildTrack Local Companion.
// Tokens never leave the user's computer and never sync to Supabase.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import {
  buildGmailAuthUrl,
  exchangeGmailCode,
  GMAIL_API_BASE_URL,
  GmailApiError,
  pkceChallenge,
  refreshGmailToken,
} from './gmail';

export interface SecretCryptoAdapter {
  encrypt(plaintext: string): Buffer | string;
  decrypt(ciphertext: Buffer | string): string;
}

export interface LocalSecretData {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  email?: string;
  clientSecret?: string;
}

export interface LocalSecretStore {
  readonly path: string;
  load(): LocalSecretData | null;
  save(data: LocalSecretData): void;
  delete(): void;
}

interface EncryptedEnvelope {
  v: 1;
  encrypted: true;
  encoding: 'base64' | 'utf8';
  payload: string;
}

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<EncryptedEnvelope>;
  return (
    obj.v === 1 &&
    obj.encrypted === true &&
    (obj.encoding === 'base64' || obj.encoding === 'utf8') &&
    typeof obj.payload === 'string'
  );
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && dirPath !== resolve(tmpdir()) && dirPath !== '/') {
    chmodSync(dirPath, 0o700);
  }
}

/**
 * Persists Gmail OAuth tokens (and optional desktop clientSecret) locally in a mode-0600 file
 * inside a mode-0700 directory. When a `cryptoAdapter` (such as Electron `safeStorage`) is
 * supplied, the JSON payload is encrypted before writing to disk.
 */
export function createLocalSecretStore(
  filePath: string,
  cryptoAdapter?: SecretCryptoAdapter,
): LocalSecretStore {
  const resolved = resolve(filePath);
  const parentDir = dirname(resolved);

  return {
    path: resolved,

    load(): LocalSecretData | null {
      if (!existsSync(resolved)) return null;
      const rawText = readFileSync(resolved, 'utf8').trim();
      if (!rawText) return null;
      const parsed: unknown = JSON.parse(rawText);
      if (isEncryptedEnvelope(parsed)) {
        if (!cryptoAdapter) {
          throw new Error('Local secret store is encrypted but no decrypt adapter was provided.');
        }
        const cipherInput =
          parsed.encoding === 'base64' ? Buffer.from(parsed.payload, 'base64') : parsed.payload;
        const plaintext = cryptoAdapter.decrypt(cipherInput);
        return JSON.parse(plaintext) as LocalSecretData;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Corrupt local secret store contents.');
      }
      return parsed as LocalSecretData;
    },

    save(data: LocalSecretData): void {
      ensurePrivateDir(parentDir);
      const serialized = JSON.stringify(data);
      let diskContent: string;
      if (cryptoAdapter) {
        const encrypted = cryptoAdapter.encrypt(serialized);
        const envelope: EncryptedEnvelope = Buffer.isBuffer(encrypted)
          ? { v: 1, encrypted: true, encoding: 'base64', payload: encrypted.toString('base64') }
          : { v: 1, encrypted: true, encoding: 'utf8', payload: encrypted };
        diskContent = `${JSON.stringify(envelope)}\n`;
      } else {
        diskContent = `${JSON.stringify(data, null, 2)}\n`;
      }

      const tmpPath = `${resolved}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
      try {
        writeFileSync(tmpPath, diskContent, { mode: 0o600, encoding: 'utf8' });
        if (process.platform !== 'win32') chmodSync(tmpPath, 0o600);
        renameSync(tmpPath, resolved);
        if (process.platform !== 'win32') chmodSync(resolved, 0o600);
      } catch (err) {
        rmSync(tmpPath, { force: true });
        throw err;
      }
    },

    delete(): void {
      rmSync(resolved, { force: true });
    },
  };
}

export interface LoopbackOAuthOptions {
  clientId: string;
  clientSecret?: string;
  openUrl: (url: string) => void | Promise<void>;
  authUrl?: string;
  tokenUrl?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  loginHint?: string;
}

export interface LoopbackOAuthResult {
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

const DEFAULT_OAUTH_TIMEOUT_MS = 3 * 60 * 1000;

function statesMatch(received: string | null, expected: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendHtml(res: ServerResponse, status: number, title: string, body: string): void {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8f9fa; color: #111827; }
    main { max-width: 28rem; padding: 2rem; border-radius: 0.75rem; background: #ffffff; border: 1px solid #e5e7eb; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 0.5rem; font-size: 1.125rem; }
    p { margin: 0; font-size: 0.9375rem; color: #4b5563; line-height: 1.5; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(body)}</p>
  </main>
</body>
</html>`;
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(html);
}

async function fetchGmailProfileEmail(
  accessToken: string,
  apiBaseUrl: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/gmail/v1/users/me/profile`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GmailApiError(
      res.status,
      `Failed to fetch Gmail profile (${res.status}): ${text || res.statusText}`,
    );
  }
  const parsed = (text ? JSON.parse(text) : {}) as { emailAddress?: unknown };
  if (typeof parsed.emailAddress !== 'string' || !parsed.emailAddress.trim()) {
    throw new GmailApiError(res.status, 'Gmail profile response missing emailAddress.');
  }
  return parsed.emailAddress.trim();
}

/**
 * Runs an ephemeral loopback (127.0.0.1:0) OAuth 2.0 PKCE flow for Gmail:
 * opens the Google consent URL, validates the callback `state`, exchanges the authorization code,
 * resolves the signed-in Gmail `emailAddress`, and closes the loopback server cleanly.
 */
export async function runLoopbackOAuth(opts: LoopbackOAuthOptions): Promise<LoopbackOAuthResult> {
  const clientId = opts.clientId.trim();
  if (!clientId) {
    throw new Error('Gmail OAuth requires a non-empty clientId.');
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiBaseUrl = opts.apiBaseUrl ?? GMAIL_API_BASE_URL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = pkceChallenge(codeVerifier);
  const expectedState = randomBytes(24).toString('base64url');

  let settled = false;
  let resolveFlow!: (value: LoopbackOAuthResult) => void;
  let rejectFlow!: (reason: Error) => void;
  const flowPromise = new Promise<LoopbackOAuthResult>((res, rej) => {
    resolveFlow = res;
    rejectFlow = rej;
  });
  // Prevent unhandled rejection if callback settles before openUrl() resolves.
  flowPromise.catch(() => {});

  const finishOk = (result: LoopbackOAuthResult): void => {
    if (settled) return;
    settled = true;
    resolveFlow(result);
  };

  const finishErr = (err: unknown): void => {
    if (settled) return;
    settled = true;
    rejectFlow(err instanceof Error ? err : new Error(String(err)));
  };

  let redirectUri = '';

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== '/callback') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      if (settled) {
        sendHtml(res, 200, 'Connected to BuildTrack', 'You can close this tab and return to BuildTrack.');
        return;
      }

      const oauthError = url.searchParams.get('error');
      if (oauthError) {
        const desc = url.searchParams.get('error_description') || oauthError;
        sendHtml(res, 400, 'Google sign-in not completed', `${desc}. You can close this tab and try again from BuildTrack.`);
        finishErr(new Error(`Google OAuth error: ${desc}`));
        return;
      }

      const receivedState = url.searchParams.get('state');
      if (!statesMatch(receivedState, expectedState)) {
        sendHtml(res, 400, 'Sign-in check failed', 'OAuth state mismatch. Please close this tab and restart from BuildTrack.');
        finishErr(new Error('OAuth state mismatch on loopback callback.'));
        return;
      }

      const code = url.searchParams.get('code')?.trim();
      if (!code) {
        sendHtml(res, 400, 'Missing authorization code', 'Google did not return an authorization code. Close this tab and try again.');
        finishErr(new Error('OAuth callback missing authorization code.'));
        return;
      }

      const tokenRes = await exchangeGmailCode({
        clientId,
        clientSecret: opts.clientSecret,
        code,
        codeVerifier,
        redirectUri,
        tokenUrl: opts.tokenUrl,
        fetchImpl,
      });

      const email = await fetchGmailProfileEmail(tokenRes.accessToken, apiBaseUrl, fetchImpl);
      const expiresAt = new Date(Date.now() + Math.max(0, tokenRes.expiresIn) * 1000).toISOString();

      sendHtml(
        res,
        200,
        'Connected to BuildTrack',
        `Connected ${email} — you can close this tab and return to BuildTrack.`,
      );
      finishOk({
        email,
        accessToken: tokenRes.accessToken,
        refreshToken: tokenRes.refreshToken ?? '',
        expiresAt,
      });
    } catch (err) {
      if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : String(err);
        sendHtml(res, 500, 'Could not finish connecting Gmail', `${msg}. You can close this tab and try again.`);
      }
      finishErr(err);
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind loopback OAuth callback server.');
  }
  redirectUri = `http://127.0.0.1:${addr.port}/callback`;

  const authUrl = buildGmailAuthUrl({
    clientId,
    redirectUri,
    codeChallenge,
    state: expectedState,
    authUrl: opts.authUrl,
    loginHint: opts.loginHint,
  });

  const timer = setTimeout(() => {
    finishErr(new Error(`Timed out waiting for Gmail OAuth callback after ${timeoutMs} ms.`));
  }, timeoutMs);
  timer.unref?.();

  try {
    await opts.openUrl(authUrl);
    return await flowPromise;
  } finally {
    clearTimeout(timer);
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    });
  }
}

export interface RefreshingTokenGetterOptions {
  store: LocalSecretStore;
  clientId: string;
  clientSecret?: string;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  skewMs?: number;
}

/**
 * Returns an async access-token getter that serves the cached token while fresh and
 * automatically refreshes & persists expired tokens using `refreshGmailToken`.
 */
export function createRefreshingTokenGetter(opts: RefreshingTokenGetterOptions): () => Promise<string> {
  const now = opts.now ?? (() => Date.now());
  const skewMs = opts.skewMs ?? 60_000;
  let inFlight: Promise<string> | null = null;

  return async (): Promise<string> => {
    const current = opts.store.load();
    if (!current || !current.accessToken) {
      throw new Error('Gmail account is not connected. Connect Gmail in Settings → Desktop.');
    }

    const expiresMs = current.expiresAt ? Date.parse(current.expiresAt) : NaN;
    if (!Number.isNaN(expiresMs) && expiresMs - skewMs > now()) {
      return current.accessToken;
    }

    if (!current.refreshToken) {
      throw new Error('Gmail access token expired and no refresh token is stored. Reconnect Gmail in Settings → Desktop.');
    }

    if (inFlight) return inFlight;

    inFlight = (async () => {
      const refreshed = await refreshGmailToken({
        clientId: opts.clientId,
        clientSecret: opts.clientSecret ?? current.clientSecret,
        refreshToken: current.refreshToken!,
        tokenUrl: opts.tokenUrl,
        fetchImpl: opts.fetchImpl,
      });
      const nextExpiresAt = new Date(now() + Math.max(0, refreshed.expiresIn) * 1000).toISOString();
      opts.store.save({
        ...current,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? current.refreshToken,
        expiresAt: nextExpiresAt,
      });
      return refreshed.accessToken;
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  };
}
