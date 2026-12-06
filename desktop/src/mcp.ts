// Local loopback HTTP MCP server for BuildTrack Desktop: strictly 127.0.0.1, constant-time bearer
// token auth stored in a mode-0600 file, session-scoped skill enforcement via SkillGate, and
// per-request fresh AgentContext loading.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createMcpHandler, isInitializeRequest } from '@modelcontextprotocol/server';
import type { AgentContext, AgentTool } from '../../src/agent/sdk';
import { buildServer, type ClientSays } from '../../src/agent/server';
import { createSkillGate, parseSkillHashHeader, type SkillGate } from '../../src/agent/skill-gate';

const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface LocalMcpServerOptions {
  host?: '127.0.0.1';
  port?: number;
  token: string;
  loadContext: () => Promise<AgentContext>;
  gate?: SkillGate;
  extraTools?: () => AgentTool[];
  localOnly?: boolean;
}

export interface LocalMcpServerHandle {
  url: string;
  port: number;
  gate: SkillGate;
  close(): Promise<void>;
}

/**
 * Loads an existing local bearer token from `tokenPath`, or generates a 32-byte random hex token
 * and writes it with mode 0o600 inside a mode 0o700 parent directory.
 */
export function ensureLocalToken(tokenPath: string): string {
  const resolved = resolve(tokenPath);
  const parentDir = dirname(resolved);
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && parentDir !== resolve(tmpdir()) && parentDir !== '/') {
    chmodSync(parentDir, 0o700);
  }
  if (existsSync(resolved)) {
    const existing = readFileSync(resolved, 'utf8').trim();
    if (existing.length > 0) {
      if (process.platform !== 'win32') chmodSync(resolved, 0o600);
      return existing;
    }
  }
  const token = randomBytes(32).toString('hex');
  writeFileSync(resolved, `${token}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(resolved, 0o600);
  return token;
}

function headerValue(raw: string | string[] | undefined): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const trimmed = raw[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function isAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const actualBuf = Buffer.from(match[1], 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

function clientSaysFromHeaders(headers: Headers): ClientSays {
  const raw = headers.get('x-buildtrack-label') ?? '';
  let label = raw;
  try {
    label = decodeURIComponent(raw);
  } catch {
    // keep raw header when not percent-encoded
  }
  label = label.trim().slice(0, 80);
  const skillHashes = parseSkillHashHeader(headers.get('x-buildtrack-skill-hashes'));
  return {
    ...(label ? { label } : {}),
    ...(headers.get('x-buildtrack-confirm') === 'flag' ? { yesByFlag: true } : {}),
    ...(Object.keys(skillHashes).length > 0 ? { skillHashes } : {}),
  };
}

class PayloadTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new PayloadTooLargeError('Request body exceeds 4 MiB limit.');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export async function startLocalMcpServer(opts: LocalMcpServerOptions): Promise<LocalMcpServerHandle> {
  const host = opts.host ?? '127.0.0.1';
  if (host !== '127.0.0.1') {
    throw new Error(`Local MCP server must bind strictly to 127.0.0.1 (got "${String(host)}").`);
  }
  if (typeof opts.token !== 'string' || !opts.token.trim()) {
    throw new Error('Local MCP server requires a non-empty bearer token.');
  }

  const gate = opts.gate ?? createSkillGate();
  let boundPort = opts.port ?? 0;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);

      if (url.pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        writeJson(res, 200, { ok: true });
        return;
      }

      if (url.pathname !== '/mcp') {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }

      if (!isAuthorized(headerValue(req.headers.authorization), opts.token)) {
        writeJson(
          res,
          401,
          { error: 'unauthorized', error_description: 'Missing or invalid bearer token.' },
          { 'www-authenticate': 'Bearer realm="buildtrack-local"' },
        );
        return;
      }

      if (req.method === 'DELETE') {
        const sid = headerValue(req.headers['mcp-session-id']);
        if (sid) gate.clearSession(sid);
        res.writeHead(204);
        res.end();
        return;
      }

      const method = req.method ?? 'GET';
      const hasBody = method !== 'GET' && method !== 'HEAD';
      const bodyBuf = hasBody ? await readBody(req) : undefined;

      let parsedBody: unknown = undefined;
      if (method === 'POST' && bodyBuf && bodyBuf.length > 0) {
        try {
          parsedBody = JSON.parse(bodyBuf.toString('utf8'));
        } catch {
          // let createMcpHandler produce the standard JSON-RPC parse error
        }
      }

      const isInit =
        parsedBody !== undefined &&
        (Array.isArray(parsedBody) ? parsedBody.some(isInitializeRequest) : isInitializeRequest(parsedBody));
      const headerSid = headerValue(req.headers['mcp-session-id']);
      const mintedSid = !headerSid && isInit ? randomUUID() : undefined;
      const sessionId = headerSid ?? mintedSid ?? 'default';

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }

      const ctx = await opts.loadContext();
      const extraTools = opts.extraTools?.();
      const says = clientSaysFromHeaders(headers);
      const handler = createMcpHandler(
        () => buildServer(ctx, says, { gate, sessionId, extraTools, localOnly: opts.localOnly }),
        { onerror: (e) => console.error('[local-mcp]', e.message) },
      );

      const request = new Request(url.href, {
        method,
        headers,
        body: hasBody ? bodyBuf : undefined,
      });
      const response = await handler.fetch(
        request,
        parsedBody !== undefined ? { parsedBody } : undefined,
      );

      const outHeaders: Record<string, string> = Object.fromEntries(response.headers.entries());
      if (mintedSid && response.ok && !response.headers.has('mcp-session-id')) {
        outHeaders['mcp-session-id'] = mintedSid;
      }
      res.writeHead(response.status, outHeaders);
      if (response.body) {
        for await (const chunk of response.body) {
          res.write(chunk);
        }
      }
      res.end();
    } catch (e) {
      if (e instanceof PayloadTooLargeError) {
        if (!res.headersSent) writeJson(res, 413, { error: 'payload_too_large', error_description: e.message });
        return;
      }
      console.error('[local-mcp]', e);
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: 'server_error',
          error_description: e instanceof Error ? e.message : String(e),
        });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to determine bound local MCP address.');
  }
  boundPort = addr.port;

  return {
    url: `http://127.0.0.1:${boundPort}/mcp`,
    port: boundPort,
    gate,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
        server.closeAllConnections?.();
      }),
  };
}
