// Secure loopback HTTP + SSE bridge server (127.0.0.1) for BuildTrack Local Companion.
// Allows the normal browser web app (https://app.buildtrack.run in Chrome/Arc/Safari/Firefox)
// to use Local Email, Local Files, Company Skills Sync, Local MCP info, and 1-click Companion
// updates with full real browser tabs, 1Password, and native Google Sign-In.
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const DEFAULT_COMPANION_PORT = 41871;
const MAX_BODY_BYTES = 40 * 1024 * 1024; // supports 25 MiB base64 file uploads + snapshots
const SSE_HEARTBEAT_MS = 20_000;

const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://app.buildtrack.run',
  'https://demo.buildtrack.run',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:4175',
];

export const COMPANION_RPC_METHODS = new Set<string>([
  'ping',
  'getStatus',
  'getWorkspacePath',
  'setWorkspacePath',
  'listTriage',
  'resolveTriage',
  'listThreads',
  'getThreadMessages',
  'sendReply',
  'linkThread',
  'listMailRules',
  'addMailRule',
  'deleteMailRule',
  'exportMailSyncState',
  'importMailSyncState',
  'linkThreadRecord',
  'unlinkThreadRecord',
  'listThreadLinks',
  'listLinkedThreadsForRecord',
  'listCandidateThreadsForRecord',
  'markThreadTriaged',
  'getMcpInfo',
  'getImapConfig',
  'testAndConnectImap',
  'disconnectImap',
  'syncMailNow',
  'getMailSyncProgress',
  'getGmailConfig',
  'setGmailConfig',
  'connectGmail',
  'disconnectGmail',
  'syncGmailNow',
  'syncMirrorNow',
  'pushDbSnapshot',
  'getDesktopUpdateState',
  'checkDesktopUpdate',
  'installDesktopUpdate',
  'getLocalSettings',
  'setLocalSettings',
  'syncSkillsNow',
  'runCrmAutoLinkNow',
  'quitCompanion',
  'listLocalRoots',
  'pickAndAddLocalRoot',
  'removeLocalRoot',
  'listLocalDir',
  'readLocalFilePreview',
  'readLocalFileBytes',
  'fetchMailAttachmentBytes',
  'openLocalPath',
  'revealLocalPath',
]);

export interface CompanionServerOptions {
  port?: number;
  token: string;
  version: string;
  allowedOrigins?: readonly string[];
  invoke: (method: string, args: unknown[]) => Promise<unknown>;
  initialEvents?: () => Array<{ event: string; data: unknown }>;
}

export interface CompanionServerHandle {
  url: string;
  port: number;
  clientCount(): number;
  broadcast(event: string, data: unknown): void;
  close(): Promise<void>;
}

export function isAllowedCompanionOrigin(
  origin: string | undefined,
  allowed: Set<string>,
): origin is string {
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

function isAuthorized(authHeader: string | string[] | undefined, expectedToken: string): boolean {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  if (!match) return false;
  const actual = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (actual.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(actual, expected);
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds maximum size.');
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new PayloadTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function corsHeaders(origin: string | undefined, allowed: Set<string>): Record<string, string> {
  if (isAllowedCompanionOrigin(origin, allowed)) {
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

export async function startCompanionServer(
  opts: CompanionServerOptions,
): Promise<CompanionServerHandle> {
  if (typeof opts.token !== 'string' || !opts.token.trim()) {
    throw new Error('Companion server requires a non-empty bearer token.');
  }

  const allowed = new Set<string>([...DEFAULT_ALLOWED_ORIGINS, ...(opts.allowedOrigins ?? [])]);
  const sseClients = new Set<ServerResponse>();

  const sendSse = (res: ServerResponse, event: string, data: unknown): void => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  };

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': keepalive\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();

  const server = createServer(async (req, res) => {
    try {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method === 'OPTIONS') {
        if (!isAllowedCompanionOrigin(origin, allowed)) {
          writeJson(res, 403, { error: 'origin_not_allowed' }, { Vary: 'Origin' });
          return;
        }
        res.writeHead(204, {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        });
        res.end();
        return;
      }

      if (origin !== undefined && !isAllowedCompanionOrigin(origin, allowed)) {
        writeJson(res, 403, { error: 'origin_not_allowed' }, { Vary: 'Origin' });
        return;
      }

      const extraCors = corsHeaders(origin, allowed);

      if (url.pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        writeJson(res, 200, { ok: true, mode: 'companion', version: opts.version }, extraCors);
        return;
      }

      if (!isAuthorized(req.headers.authorization, opts.token)) {
        writeJson(
          res,
          401,
          { error: 'unauthorized', message: 'Missing or invalid companion pairing token.' },
          { ...extraCors, 'WWW-Authenticate': 'Bearer realm="buildtrack-companion"' },
        );
        return;
      }

      if (url.pathname === '/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          Connection: 'keep-alive',
          ...extraCors,
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        for (const item of opts.initialEvents?.() ?? []) {
          sendSse(res, item.event, item.data);
        }
        return;
      }

      if (url.pathname.startsWith('/rpc/') && req.method === 'POST') {
        const method = url.pathname.slice('/rpc/'.length);
        if (!COMPANION_RPC_METHODS.has(method)) {
          writeJson(res, 404, { ok: false, error: `Unknown companion method "${method}".` }, extraCors);
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readBody(req);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            writeJson(res, 413, { ok: false, error: err.message }, extraCors);
            return;
          }
          throw err;
        }

        let args: unknown[] = [];
        if (rawBody.trim().length > 0) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawBody);
          } catch {
            writeJson(res, 400, { ok: false, error: 'Invalid JSON request body.' }, extraCors);
            return;
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            writeJson(res, 400, { ok: false, error: 'RPC body must be a JSON object.' }, extraCors);
            return;
          }
          const rawArgs = (parsed as { args?: unknown }).args;
          if (rawArgs !== undefined) {
            if (!Array.isArray(rawArgs)) {
              writeJson(res, 400, { ok: false, error: 'RPC args must be an array.' }, extraCors);
              return;
            }
            args = rawArgs;
          }
        }

        try {
          const result = await opts.invoke(method, args);
          writeJson(res, 200, { ok: true, result }, extraCors);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code =
            err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
              ? (err as { code: string }).code
              : undefined;
          writeJson(res, 400, { ok: false, error: message, ...(code ? { code } : {}) }, extraCors);
        }
        return;
      }

      writeJson(res, 404, { ok: false, error: 'not_found' }, extraCors);
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Internal companion error.',
        });
      }
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(opts.port ?? DEFAULT_COMPANION_PORT, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === 'string') {
    clearInterval(heartbeat);
    server.close();
    throw new Error('Failed to bind BuildTrack Local Companion server.');
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    clientCount: () => sseClients.size,
    broadcast(event: string, data: unknown): void {
      for (const client of sseClients) {
        sendSse(client, event, data);
      }
    },
    close: () =>
      new Promise<void>((resolveClose) => {
        clearInterval(heartbeat);
        for (const client of sseClients) {
          try {
            client.end();
          } catch {
            /* ignore */
          }
        }
        sseClients.clear();
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
}
