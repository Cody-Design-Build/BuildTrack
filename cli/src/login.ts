// Signing in: BuildTrack's sign-in is Supabase's OAuth 2.1 server, found from the app's address.
// Each login registers its own public client (Supabase matches redirect addresses exactly, port
// included, and the CLI listens on a free port), so each login is a connection a person can see
// and disconnect in Settings → Agents. The code flow uses PKCE (S256) and `state`. Without a browser
// on this machine, the redirect goes to the app's /oauth/code page and the person pastes the code.
import { createServer, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { CliError, UsageError } from './errors';
import { fromTokens, type Credentials, type TokenResponse } from './credentials';

/** The address every CLI login registers as its client_uri, so history can tell the CLI from other agents. */
export const CLI_MARKER = 'https://github.com/Cody-Design-Build/BuildTrack#cli';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const WAIT_MS = 10 * 60_000;

/** The app's address from what a person typed: https, or http on this machine (for scripts/agent-dev.mjs). */
export function appAddress(raw: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new UsageError(`"${raw}" isn't an address.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new UsageError('The address must start with https://.');
  return url.origin;
}

interface ServerMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  code_challenge_methods_supported?: string[];
}

async function getJson<T>(url: string, what: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json' } }).catch((e: Error) => {
    throw new CliError(`Couldn't reach ${new URL(url).origin}: ${e.message}`);
  });
  if (!res.ok) throw new CliError(`${what} (${url} answered HTTP ${res.status}).`);
  return (await res.json()) as T;
}

/** Where this BuildTrack signs people in, from its MCP server's metadata (RFC 9728, then RFC 8414 as Supabase serves it). */
async function discover(app: string): Promise<ServerMetadata> {
  const resource = await getJson<{ authorization_servers?: string[] }>(`${app}/.well-known/oauth-protected-resource/mcp`, `No BuildTrack agent server at ${app}`);
  const issuer = resource.authorization_servers?.[0];
  if (!issuer) throw new CliError(`${app} doesn't say where to sign in.`);
  const meta = await getJson<ServerMetadata>(`${issuer}/.well-known/oauth-authorization-server`, 'The sign-in server has no OAuth metadata');
  if (!meta.registration_endpoint) throw new CliError('This BuildTrack\'s sign-in server doesn\'t let new clients register, so the CLI can\'t connect.');
  if (meta.code_challenge_methods_supported && !meta.code_challenge_methods_supported.includes('S256')) throw new CliError('This BuildTrack\'s sign-in server doesn\'t support PKCE with S256.');
  return meta;
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  return { res, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Registers this login's public client. Never retried: Supabase allows only a few registrations per address every few minutes. */
async function registerClient(endpoint: string, name: string, redirectUri: string): Promise<string> {
  const { res, body } = await postJson(endpoint, {
    client_name: `BuildTrack CLI · ${name}`,
    client_uri: CLI_MARKER,
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
  });
  if (res.status === 429) throw new CliError('The sign-in server is limiting new connections from this network. Wait a few minutes, then run buildtrack login again.');
  if (!res.ok || typeof body.client_id !== 'string') throw new CliError(`Registering the CLI failed (HTTP ${res.status}${body.error_description ? `: ${body.error_description}` : ''}).`);
  return body.client_id;
}

async function exchange(endpoint: string, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form) });
  const body = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!res.ok || !body.access_token || !body.refresh_token || !body.expires_in) throw new CliError(`Sign-in failed: ${body.error_description || body.error || `HTTP ${res.status}`}.`);
  return body as TokenResponse;
}

/** Waits on a free local port for the sign-in server to send the browser back with a code. */
async function loopback(state: string): Promise<{ redirectUri: string; code: Promise<string>; close: () => void }> {
  let settle!: { ok: (code: string) => void; fail: (e: Error) => void };
  const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  const page = (text: string) => `<!doctype html><meta charset="utf-8"><title>BuildTrack CLI</title><p style="font:16px system-ui;margin:3em auto;max-width:30em">${text}</p>`;
  const server: Server = createServer((req, res) => {
    const q = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
    if (!req.url?.startsWith('/callback')) return void res.writeHead(404).end();
    const error = q.get('error');
    const ok = !error && q.get('state') === state && q.get('code');
    res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(page(ok ? 'The BuildTrack CLI is connected. You can close this tab and go back to the terminal.' : 'The sign-in didn\'t finish. Go back to the terminal for details.'));
    if (error) settle.fail(new CliError(`Sign-in didn't finish: ${q.get('error_description') || error}.`));
    else if (q.get('state') !== state) settle.fail(new CliError('The sign-in came back for a different request, so it was ignored. Run buildtrack login again.'));
    else if (ok) settle.ok(ok);
  });
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const { port } = server.address() as { port: number };
  const timer = setTimeout(() => settle.fail(new CliError('Gave up waiting for the approval after 10 minutes. Run buildtrack login again.')), WAIT_MS);
  return { redirectUri: `http://127.0.0.1:${port}/callback`, code, close: () => (clearTimeout(timer), server.close()) };
}

/** Opens the address in the person's browser ($BROWSER, else the system's opener). The address is printed too, in case this fails. */
function openBrowser(url: string) {
  const [cmd, ...args] = process.env.BROWSER
    ? [...process.env.BROWSER.split(' ').filter(Boolean), url]
    : process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // printed above: the person opens it themselves
  }
}

/** The code from what the person pasted: the code itself, or the whole address of the page that showed it. */
function pastedCode(text: string, state: string): string {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) {
    const q = new URL(t).searchParams;
    if (q.get('error')) throw new CliError(`Sign-in didn't finish: ${q.get('error_description') || q.get('error')}.`);
    if (q.get('state') && q.get('state') !== state) throw new CliError('That address is from a different sign-in. Run buildtrack login again.');
    return q.get('code') ?? '';
  }
  if (!t || /\s/.test(t)) throw new CliError('That isn\'t a sign-in code. Run buildtrack login again.');
  return t;
}

const b64url = (b: Buffer) => b.toString('base64url');

export interface LoginOptions {
  app: string;
  name: string;
  browser: boolean;
  /** Shows a line to the person (on stderr). */
  say: (line: string) => void;
  /** Asks the person for a line of text. */
  ask: (question: string) => Promise<string>;
}

export async function login(o: LoginOptions): Promise<Credentials> {
  const meta = await discover(o.app);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));
  const local = o.browser ? await loopback(state) : null;
  try {
    const redirectUri = local?.redirectUri ?? `${o.app}/oauth/code`;
    const clientId = await registerClient(meta.registration_endpoint!, o.name, redirectUri);
    const authorize = new URL(meta.authorization_endpoint);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state })) authorize.searchParams.set(k, v);
    o.say(`Open this address to approve the connection "${o.name}":\n\n  ${authorize.href}\n`);
    let code: string;
    if (local) {
      openBrowser(authorize.href);
      o.say('Waiting for you to approve it in the browser…');
      code = await local.code;
    } else {
      code = pastedCode(await o.ask('After approving, paste the code shown on the page: '), state);
    }
    const tokens = await exchange(meta.token_endpoint, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri });
    return fromTokens({ version: 1, url: o.app, name: o.name, clientId, tokenEndpoint: meta.token_endpoint }, tokens);
  } finally {
    local?.close();
  }
}
