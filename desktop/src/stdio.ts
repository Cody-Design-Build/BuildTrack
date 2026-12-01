// Stdio MCP server entrypoint for local agents (Claude Code, Hermes, Codex) spawning BuildTrack
// directly. Uses a fixed per-process sessionId and shared SkillGate, refreshing AgentContext on
// every inbound message and save so mid-session skill edits take effect immediately.
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import type { Transport } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import type { AgentContext, AgentTool } from '../../src/agent/sdk';
import { buildServer } from '../../src/agent/server';
import { createSkillGate, type SkillGate } from '../../src/agent/skill-gate';

export interface StdioMcpServerOptions {
  loadContext: () => Promise<AgentContext>;
  gate?: SkillGate;
  extraTools?: () => AgentTool[];
  sessionId?: string;
  stdin?: Readable;
  stdout?: Writable;
}

export interface StdioMcpServerHandle {
  sessionId: string;
  gate: SkillGate;
  close(): Promise<void>;
}

/**
 * Starts an MCP server over stdio using `StdioServerTransport` with a fixed per-process sessionId
 * and shared `SkillGate`.
 */
export async function createStdioMcpServer(
  opts: StdioMcpServerOptions,
): Promise<StdioMcpServerHandle> {
  const gate = opts.gate ?? createSkillGate();
  const sessionId = opts.sessionId ?? `stdio-${randomUUID()}`;
  let current = await opts.loadContext();

  const liveCtx: AgentContext = {
    get db() { return current.db; },
    get plugins() { return current.plugins; },
    get company() { return current.company; },
    get user() { return current.user; },
    get hasPdf() { return current.hasPdf; },
    save: async (next, saveOpts) => {
      await current.save(next, saveOpts);
      current = await opts.loadContext();
    },
    rpc: (fn, args) => current.rpc(fn, args),
    history: (filter) => current.history(filter),
    pdf: (req, pdfOpts) => current.pdf(req, pdfOpts),
    templates: (req) => current.templates(req),
    files: (req) => current.files(req),
  };

  const server = buildServer(liveCtx, {}, {
    gate,
    sessionId,
    extraTools: opts.extraTools?.(),
  });

  const rawTransport = new StdioServerTransport(opts.stdin, opts.stdout);
  let chain = Promise.resolve();
  const refreshingTransport: Transport = {
    start: () => rawTransport.start(),
    send: (msg) => rawTransport.send(msg),
    close: () => rawTransport.close(),
    get onclose() { return rawTransport.onclose; },
    set onclose(fn) { rawTransport.onclose = fn; },
    get onerror() { return rawTransport.onerror; },
    set onerror(fn) { rawTransport.onerror = fn; },
    get onmessage() { return rawTransport.onmessage; },
    set onmessage(fn) {
      if (!fn) {
        rawTransport.onmessage = undefined;
        return;
      }
      rawTransport.onmessage = (msg) => {
        chain = chain
          .then(async () => {
            current = await opts.loadContext();
            fn(msg);
          })
          .catch((err) => {
            rawTransport.onerror?.(err instanceof Error ? err : new Error(String(err)));
          });
      };
    },
  };

  await server.connect(refreshingTransport);

  let closed = false;
  return {
    sessionId,
    gate,
    close: async () => {
      if (closed) return;
      closed = true;
      gate.clearSession(sessionId);
      await server.close();
    },
  };
}
