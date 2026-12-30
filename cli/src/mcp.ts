// Talking to BuildTrack's MCP server at <app>/mcp, as the signed-in person. The CLI hardcodes no
// tools: it lists what the server offers and calls them by name, so one CLI works with every
// BuildTrack version.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { CliError, NotSignedIn } from './errors';
import type { Credentials } from './credentials';
import pkg from '../package.json';

export interface ConnectOptions {
  /** Names this run in history (sent as X-BuildTrack-Label). */
  label?: string;
  /** --yes: every confirmation is answered yes, and history records it as given by a flag. */
  yes: boolean;
  /** Asks the person about a change that needs a yes. False when they say no or can't be asked. */
  confirm: (message: string) => Promise<boolean>;
}

export interface Connection {
  /** Every tool the server offers this person now. */
  tools(): Promise<Tool[]>;
  /** Runs a tool and returns its result. A tool error, or a confirmation not given, throws. */
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export type Tool = Awaited<ReturnType<Client['listTools']>>['tools'][number];

/** Answers a confirmation form: yes to every yes/no field. A form asking for anything else is declined. */
function formAnswer(schema: { properties?: Record<string, { type?: string }> } | undefined): Record<string, boolean> | null {
  const fields = Object.entries(schema?.properties ?? {});
  if (fields.some(([, f]) => f.type !== 'boolean')) return null;
  return Object.fromEntries(fields.map(([k]) => [k, true]));
}

export async function connect(c: Credentials, o: ConnectOptions): Promise<Connection> {
  let refused = false; // the server said the sign-in isn't valid (401)
  const fetchAs: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${c.accessToken}`);
    headers.set('x-buildtrack-mode', 'direct');
    if (o.label) headers.set('x-buildtrack-label', encodeURIComponent(o.label));
    if (o.yes) headers.set('x-buildtrack-confirm', 'flag');
    const res = await fetch(input, { ...init, headers });
    if (res.status === 401) refused = true;
    return res;
  };
  /** Runs one exchange with the server, turning its failures into what the person should do. */
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (refused) throw new NotSignedIn('BuildTrack refused the sign-in (it was disconnected or has expired).');
      if (e instanceof CliError) throw e;
      throw new CliError(e instanceof Error ? e.message : String(e));
    }
  };

  let unanswered: string | null = null; // a change that needed a yes and didn't get one
  const client = new Client({ name: 'buildtrack-cli', version: pkg.version }, { versionNegotiation: { mode: 'auto' }, capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler('elicitation/create', async (req) => {
    const { message, requestedSchema } = req.params as { message: string; requestedSchema?: { properties?: Record<string, { type?: string }> } };
    const answer = formAnswer(requestedSchema);
    if (answer && (await o.confirm(message))) return { action: 'accept', content: answer };
    unanswered = message;
    return { action: 'decline' };
  });
  await guard(() => client.connect(new StreamableHTTPClientTransport(new URL(`${c.url}/mcp`), { fetch: fetchAs })));

  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    unanswered = null;
    const r = await guard(() => client.callTool({ name, arguments: args }));
    const text = (r.content as { type: string; text?: string }[] | undefined)?.find((p) => p.type === 'text')?.text ?? '';
    if (r.isError) throw new CliError(text || `${name} failed.`);
    if (unanswered) throw new CliError(`Not changed: this needs a yes. ${unanswered}${o.yes ? '' : ' Run it again with --yes to go ahead.'}`);
    const out = (r.structuredContent ?? (text ? JSON.parse(text) : {})) as Record<string, unknown>;
    // a server that can't ask in a form asks the client to show the change and call again
    if (out.needsConfirmation === true && typeof out.change === 'string') {
      if (await o.confirm(out.change)) return call(name, { ...args, confirmed: true });
      throw new CliError(`Not changed: this needs a yes. ${out.change}${o.yes ? '' : ' Run it again with --yes to go ahead.'}`);
    }
    return out;
  };

  return {
    async tools() {
      const all: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await guard(() => client.listTools(cursor ? { cursor } : undefined));
        all.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    },
    call,
    close: () => client.close().catch(() => {}),
  };
}
