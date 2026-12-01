// Ephemeral loopback (127.0.0.1:0) HTTP server for handing off Supabase OAuth session
// tokens from the system browser (/desktop-auth) back into BuildTrack Desktop.
// Pure node:http + node:crypto; single-use, nonce-verified, origin-checked.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface AuthHandoffTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthHandoffServerHandle {
  port: number;
  nonce: string;
  waitForTokens(): Promise<AuthHandoffTokens>;
  close(): Promise<void>;
}

export interface StartAuthHandoffOptions {
  allowedOrigins?: readonly string[];
  timeoutMs?: number;
}

const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://app.buildtrack.run',
  'https://demo.buildtrack.run',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:4175',
];

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024;
const HANDOFF_PATH = '/auth-handoff';

function isAllowedOrigin(origin: string | undefined, allowed: Set<string>): origin is string {
  if (!origin) return false;
  if (allowed.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.vercel.app') &&
      parsed.hostname.length > '.vercel.app'.length &&
      parsed.origin === origin
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function noncesMatch(received: string | null | undefined, expected: string): boolean {
  if (typeof received !== 'string' || received.length === 0) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeded maximum size');
  }
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const CONFIRMATION_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Signed in to BuildTrack Desktop</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8f9fa; color: #111827; }
    main { max-width: 28rem; padding: 2rem; border-radius: 0.75rem; background: #ffffff; border: 1px solid #e5e7eb; box-shadow: 0 1px 3px rgba(0,0,0,0.06); text-align: center; }
    h1 { margin: 0 0 0.5rem; font-size: 1.125rem; }
    p { margin: 0; font-size: 0.9375rem; color: #4b5563; line-height: 1.5; }
  </style>
</head>
<body>
  <main>
    <h1>Signed in to BuildTrack Desktop</h1>
    <p>You can close this tab and return to BuildTrack.</p>
  </main>
</body>
</html>`;

function corsHeaders(origin: string | undefined, allowed: Set<string>): Record<string, string> {
  if (isAllowedOrigin(origin, allowed)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    };
  }
  return { Vary: 'Origin' };
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export async function startAuthHandoffServer(
  opts?: StartAuthHandoffOptions,
): Promise<AuthHandoffServerHandle> {
  const allowed = new Set<string>([...DEFAULT_ALLOWED_ORIGINS, ...(opts?.allowedOrigins ?? [])]);
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const nonce = randomBytes(32).toString('hex');

  let settled = false;
  let resolveTokens!: (tokens: AuthHandoffTokens) => void;
  let rejectTokens!: (reason: Error) => void;
  const tokenPromise = new Promise<AuthHandoffTokens>((res, rej) => {
    resolveTokens = res;
    rejectTokens = rej;
  });
  // Prevent unhandled rejection when close() or timeout rejects before a caller awaits waitForTokens().
  tokenPromise.catch(() => {});

  let closePromise: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const closeServer = (forceConnections: boolean): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (closePromise) return closePromise;
    closePromise = new Promise<void>((resolveClose) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolveClose();
      };
      server.close(() => finish());
      if (forceConnections) {
        server.closeAllConnections?.();
      } else {
        server.closeIdleConnections?.();
        const fallback = setTimeout(() => {
          server.closeAllConnections?.();
        }, 50);
        fallback.unref?.();
      }
    });
    return closePromise;
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== HANDOFF_PATH) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }

      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

      if (req.method === 'OPTIONS') {
        if (!isAllowedOrigin(origin, allowed)) {
          writeJson(res, 403, { error: 'origin_not_allowed' }, { Vary: 'Origin' });
          return;
        }
        res.writeHead(204, {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Allow-Private-Network': 'true',
          Vary: 'Origin',
        });
        res.end();
        return;
      }

      if (req.method !== 'POST') {
        writeJson(res, 405, { error: 'method_not_allowed' }, corsHeaders(origin, allowed));
        return;
      }

      if (origin !== undefined && !isAllowedOrigin(origin, allowed)) {
        writeJson(res, 403, { error: 'origin_not_allowed' }, { Vary: 'Origin' });
        return;
      }

      const extraCors = corsHeaders(origin, allowed);

      if (settled) {
        writeJson(res, 409, { error: 'already_completed' }, extraCors);
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBody(req, MAX_BODY_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          writeJson(res, 413, { error: 'payload_too_large' }, extraCors);
          return;
        }
        throw err;
      }

      const contentType = (req.headers['content-type'] ?? '').toLowerCase();
      const isForm = contentType.startsWith('application/x-www-form-urlencoded');

      let receivedNonce: string | undefined;
      let accessToken: string | undefined;
      let refreshToken: string | undefined;

      if (isForm) {
        const form = new URLSearchParams(rawBody);
        receivedNonce = form.get('nonce') ?? undefined;
        accessToken = form.get('access_token') ?? undefined;
        refreshToken = form.get('refresh_token') ?? undefined;
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          writeJson(res, 400, { error: 'invalid_json' }, extraCors);
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          writeJson(res, 400, { error: 'invalid_payload' }, extraCors);
          return;
        }
        const obj = parsed as Record<string, unknown>;
        receivedNonce = typeof obj.nonce === 'string' ? obj.nonce : undefined;
        accessToken = typeof obj.access_token === 'string' ? obj.access_token : undefined;
        refreshToken = typeof obj.refresh_token === 'string' ? obj.refresh_token : undefined;
      }

      if (!noncesMatch(receivedNonce, nonce)) {
        writeJson(res, 403, { error: 'invalid_nonce' }, extraCors);
        return;
      }

      if (
        typeof accessToken !== 'string' ||
        accessToken.trim().length === 0 ||
        typeof refreshToken !== 'string' ||
        refreshToken.trim().length === 0
      ) {
        writeJson(res, 400, { error: 'missing_tokens' }, extraCors);
        return;
      }

      if (settled) {
        writeJson(res, 409, { error: 'already_completed' }, extraCors);
        return;
      }
      settled = true;

      const tokens: AuthHandoffTokens = { accessToken, refreshToken };

      if (isForm) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
          ...extraCors,
        });
        res.end(CONFIRMATION_HTML, () => {
          void closeServer(false).then(() => resolveTokens(tokens));
        });
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
          ...extraCors,
        });
        res.end(JSON.stringify({ ok: true }), () => {
          void closeServer(false).then(() => resolveTokens(tokens));
        });
      }
    } catch {
      if (!res.headersSent) {
        writeJson(res, 500, { error: 'internal_error' });
      }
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
    await closeServer(true);
    throw new Error('Failed to bind desktop auth handoff loopback server.');
  }

  timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    void closeServer(true).then(() => {
      rejectTokens(new Error('Google sign-in timed out. Please try again.'));
    });
  }, timeoutMs);
  timer.unref?.();

  return {
    port: addr.port,
    nonce,
    waitForTokens: () => tokenPromise,
    close: async () => {
      if (!settled) {
        settled = true;
        rejectTokens(new Error('Google sign-in was cancelled.'));
      }
      await closeServer(true);
    },
  };
}
