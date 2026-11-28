// Tests the buildtrack CLI (cli/) as a person or script uses it: the built file, run as a child
// process with its own config directory, against scripts/agent-dev.mjs (the real agent server on
// the sample data, with a stand-in for Supabase's sign-in server). Part of `npm run test:agent`.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Credentials } from '../cli/src/credentials';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

execFileSync(process.execPath, ['cli/build.mjs'], { stdio: 'inherit' });
const home = mkdtempSync(join(tmpdir(), 'buildtrack-cli-'));
const credsFile = join(home, 'buildtrack/credentials.json');
// the "browser": follows the sign-in server's redirect back to the CLI, as approving would
const browser = join(home, 'browser.mjs');
writeFileSync(browser, "const r = await fetch(process.argv[2], { redirect: 'manual' }); await fetch(r.headers.get('location'));\n");

const server = spawn(process.execPath, ['scripts/agent-dev.mjs', '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
const app = await new Promise<string>((ok, fail) => {
  server.stdout.on('data', (d: Buffer) => {
    const m = String(d).match(/ready (http:\/\/127\.0\.0\.1:\d+)/);
    if (m) ok(m[1]);
  });
  server.once('exit', () => fail(new Error('agent-dev stopped')));
});
const dev = async <T,>(path: string, method = 'GET') => (await (await fetch(`${app}${path}`, { method })).json()) as T;
type HistoryRow = { collection: string; record_id: string; change_id: string; context: Record<string, unknown> | null };

// ---------- Running the CLI ----------
type Run = { code: number; stdout: string; stderr: string };
const runs: Run[] = [];
const tokens = new Set<string>();
const creds = () => (existsSync(credsFile) ? (JSON.parse(readFileSync(credsFile, 'utf8')) as Credentials) : null);
const noteTokens = () => {
  const c = creds();
  if (c) tokens.add(c.accessToken).add(c.refreshToken);
};

/** Runs buildtrack; `talk` sees its stderr as it comes and may write to its stdin. */
function cli(args: string[], o: { env?: Record<string, string>; talk?: (stderr: string, stdin: NodeJS.WritableStream) => void } = {}): Promise<Run> {
  const child = spawn(process.execPath, ['cli/dist/buildtrack.js', ...args], { env: { ...process.env, XDG_CONFIG_HOME: home, BROWSER: `${process.execPath} ${browser}`, BUILDTRACK_LABEL: '', ...o.env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => {
    stderr += d;
    o.talk?.(stderr, child.stdin);
  });
  if (!o.talk) child.stdin.end();
  return new Promise((ok) => child.on('close', (code) => {
    const r = { code: code ?? -1, stdout, stderr };
    runs.push(r);
    noteTokens();
    ok(r);
  }));
}
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

// ---------- Not signed in, and usage ----------
for (const args of [['whoami'], ['tools'], ['call', 'company_overview']]) check((await cli(args)).code === 3, `${args[0]} before login exits 3`);
check((await cli(['whoami'])).stderr.includes('buildtrack login'), 'not signed in says how to sign in');
check((await cli(['frobnicate'])).code === 2, 'an unknown command exits 2');
check((await cli(['call'])).code === 2, 'call without a tool exits 2');
check((await cli(['call', 'company_overview', '--json', '[1]'])).code === 2, 'call with --json that is not an object exits 2');
check((await cli(['login'])).code === 2, 'the first login without --url exits 2');

// ---------- Login by pasted code (no browser) ----------
let codePage = '';
const pasted = await cli(['login', '--url', app, '--name', 'build server', '--no-browser'], {
  talk: (stderr, stdin) => {
    const url = stderr.match(/https?:\/\/\S+\/oauth\/authorize\S+/)?.[0];
    if (!url || codePage) return;
    codePage = 'asked';
    void (async () => {
      const back = (await fetch(url, { redirect: 'manual' })).headers.get('location') ?? '';
      codePage = back;
      stdin.end(`${new URL(back).searchParams.get('code')}\n`); // what the person pastes
    })();
  },
});
check(pasted.code === 0, 'login --no-browser with a pasted code succeeds');
check(new URL(codePage).pathname === '/oauth/code' && new URL(codePage).origin === app, 'without a browser, the approval goes to the app\'s /oauth/code page');
check(creds()?.name === 'build server' && mode(credsFile) === '600' && mode(join(home, 'buildtrack')) === '700', 'pasted-code login stores credentials with mode 600 in a 700 folder');
check(pasted.stdout.includes('Dana Cole') && pasted.stdout.includes('owner'), 'login says who it signed in as');

// ---------- Login by local redirect ----------
const firstClient = creds()?.clientId;
const local = await cli(['login', '--name', 'laptop']); // the address is remembered
check(local.code === 0, 'login by local redirect succeeds');
check(creds()?.name === 'laptop' && creds()?.clientId !== firstClient && mode(credsFile) === '600', 'each login is its own client, stored with mode 600');
check(local.stderr.includes('"build server" still has access'), 'a new login says the earlier connection still has access');
check(local.stderr.includes('127.0.0.1') && /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fcallback/.test(local.stderr), 'the local redirect is a free port on 127.0.0.1');

// ---------- whoami, tools, call ----------
const who = await cli(['whoami', '--json']);
const w = JSON.parse(who.stdout);
check(who.code === 0 && w.person.name === 'Dana Cole' && w.role === 'owner' && w.connection === 'laptop' && w.company === 'Acme Design Build Co.', 'whoami --json: person, company, role and connection');
check((await cli(['whoami'])).stdout.includes('Connection  laptop'), 'whoami prints for people');
const tools = await cli(['tools', '--json']);
const list = JSON.parse(tools.stdout) as { name: string }[];
check(tools.code === 0 && list.some((t) => t.name === 'company_overview') && list.some((t) => t.name === 'create_task'), 'tools --json lists the server\'s tools');
check((await cli(['tools'])).stdout.includes('asks first'), 'tools prints which ones ask first');

const overview = await cli(['call', 'company_overview']);
check(overview.code === 0 && JSON.parse(overview.stdout).company === 'Acme Design Build Co.', 'call runs a reading tool');
check((await cli(['call', 'no_such_tool'])).code === 1, 'an unknown tool exits 1');

const task = await cli(['call', 'create_task', '--json', '{"name":"Check the plans"}', '--label', 'nightly cost report']);
const taskId = task.code === 0 ? JSON.parse(task.stdout).id : '';
const taskRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === taskId);
check(task.code === 0 && taskRow?.context?.label === 'nightly cost report' && taskRow.context.tool === 'create_task', 'call runs a writing tool, and its history row carries the label');
const envTask = await cli(['call', 'create_task', '--json', '{"name":"Order lumber"}'], { env: { BUILDTRACK_LABEL: 'from the environment' } });
const envRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === JSON.parse(envTask.stdout).id);
check(envRow?.context?.label === 'from the environment', 'BUILDTRACK_LABEL labels the run too');
const long = await cli(['call', 'create_task', '--json', '{"name":"Walk the site"}', '--label', `  Nightly · café ${'x'.repeat(100)}`, '--yes']);
const longRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === JSON.parse(long.stdout).id);
check(longRow?.context?.label === `Nightly · café ${'x'.repeat(65)}`, 'a label is trimmed, keeps its accents and is cut to 80 characters');
check(longRow && !('confirmed' in (longRow.context ?? {})), '--yes on a tool that asks nothing records no confirmation');

// ---------- History tells the CLI from other agents ----------
type Told = { id: string; via: string; connection?: string; agent?: string; label?: string; tool?: string; records: { collection: string; id: string }[] };
const told = async (tool: string, args: object, env?: Record<string, string>) => {
  const r = await cli(['call', tool, '--json', JSON.stringify(args)], { env });
  return r.code === 0 ? (JSON.parse(r.stdout).changes as Told[]) : [];
};
const touches = (c: Told, id: string) => c.records.some((r) => r.collection === 'tasks' && r.id === id);
const [made] = await told('record_history', { collection: 'tasks', id: taskId });
check(made?.via === 'cli' && made.connection === 'laptop' && made.label === 'nightly cost report' && made.tool === 'create_task' && !made.agent, 'record_history reports a change made by call as via cli, with the connection\'s name and label');

// an agent that isn't the CLI: its own client, registered without the CLI's address, signed in by hand
const meta = await dev<{ registration_endpoint: string; authorization_endpoint: string; token_endpoint: string }>('/auth/v1/.well-known/oauth-authorization-server');
const redirect = 'http://127.0.0.1:9/callback';
const registered = await (await fetch(meta.registration_endpoint, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Claude', client_uri: 'https://claude.ai', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
})).json() as { client_id: string };
const verifier = randomBytes(32).toString('base64url');
const authorize = new URL(meta.authorization_endpoint);
for (const [k, v] of Object.entries({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) authorize.searchParams.set(k, v);
const code = new URL((await fetch(authorize, { redirect: 'manual' })).headers.get('location') ?? '').searchParams.get('code') ?? '';
const issued = await (await fetch(meta.token_endpoint, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: registered.client_id, code, redirect_uri: redirect, code_verifier: verifier }) })).json() as { access_token: string; refresh_token: string; expires_in: number };
const agentHome = mkdtempSync(join(tmpdir(), 'buildtrack-agent-'));
mkdirSync(join(agentHome, 'buildtrack'), { mode: 0o700 });
const agentCreds: Credentials = { version: 1, url: app, name: 'Claude', clientId: registered.client_id, tokenEndpoint: meta.token_endpoint, accessToken: issued.access_token, refreshToken: issued.refresh_token, expiresAt: new Date(Date.now() + issued.expires_in * 1000).toISOString() };
writeFileSync(join(agentHome, 'buildtrack/credentials.json'), JSON.stringify(agentCreds), { mode: 0o600 });
const asAgent = { XDG_CONFIG_HOME: agentHome };
const agentTask = await cli(['call', 'create_task', '--json', '{"name":"Book the crane"}'], { env: asAgent });
const agentTaskId = agentTask.code === 0 ? JSON.parse(agentTask.stdout).id : '';
const [byAgent] = await told('record_history', { collection: 'tasks', id: agentTaskId });
check(byAgent?.via === 'agent' && byAgent.agent === 'Claude' && !byAgent.connection, 'a change by a client registered without the CLI\'s address is an agent, by its registered name');
const viaCli = await told('recent_changes', { via: 'cli', limit: 100 });
const viaAgent = await told('recent_changes', { via: 'agent', limit: 100 });
check(viaCli.length >= 3 && viaCli.every((c) => c.via === 'cli') && viaCli.some((c) => touches(c, taskId)) && !viaCli.some((c) => touches(c, agentTaskId)), "recent_changes via 'cli': the CLI's changes, not the agent's");
check(viaAgent.length === 1 && touches(viaAgent[0], agentTaskId), "recent_changes via 'agent': the agent's change, not the CLI's");
rmSync(agentHome, { recursive: true, force: true });

// ---------- Confirmations ----------
const licence = async () => (await dev<HistoryRow[]>('/dev/history')).filter((r) => r.collection === '$meta' && r.record_id === 'companyLicense' && r.change_id !== 'seed');
const asks = ['call', 'set_company_details', '--json', '{"licenceNumber":"CSLB 1234"}'];
const refused = await cli(asks);
check(refused.code === 1 && refused.stdout.includes('Change the licence number to CSLB 1234?') && refused.stdout.includes('--yes'), 'a tool that asks first, with no terminal and no --yes, exits 1 with the sentence that needed a yes');
check((await licence()).length === 0, '…and changes nothing');
const yes = await cli([...asks, '--yes']);
const rows = await licence();
check(yes.code === 0 && rows.length === 1 && rows[0].context?.confirmed === 'flag', 'with --yes it runs, and history says confirmed: flag');

// ---------- Refreshing ----------
await dev('/dev/expire', 'POST'); // the server no longer accepts the token, though the file says it's good
const turnedAway = await cli(['whoami']);
check(turnedAway.code === 3 && turnedAway.stderr.includes('buildtrack login'), 'a token the server refuses exits 3 and says to log in again');

/** Makes the stored access token expired, on the server and in the file. */
const expire = async () => {
  await dev('/dev/expire', 'POST');
  writeFileSync(credsFile, JSON.stringify({ ...creds(), expiresAt: new Date(Date.now() - 1000).toISOString() }));
};
await expire();
const before = (await dev<{ refreshes: number }>('/dev/stats')).refreshes;
const oldAccess = creds()?.accessToken;
const both = await Promise.all([cli(['whoami', '--json']), cli(['call', 'company_overview'])]);
const refreshes = (await dev<{ refreshes: number }>('/dev/stats')).refreshes - before;
check(both.every((r) => r.code === 0), 'two commands started together with an expired token both succeed');
check(refreshes === 1 && creds()?.accessToken !== oldAccess && mode(credsFile) === '600', 'the token is refreshed once, and the new one is stored with mode 600');
check(!existsSync(`${credsFile}.lock`), 'the lock is released');

await expire();
writeFileSync(`${credsFile}.lock`, 'a command that died');
utimesSync(`${credsFile}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
check((await cli(['whoami'])).code === 0 && !existsSync(`${credsFile}.lock`), 'a lock older than 30 seconds is taken over');

const good = creds()!;
writeFileSync(credsFile, JSON.stringify({ ...good, refreshToken: 'revoked', expiresAt: new Date(0).toISOString() }));
const ended = await cli(['whoami']);
check(ended.code === 3 && ended.stderr.includes('buildtrack login'), 'a sign-in that can no longer be renewed exits 3 and says to log in again');
writeFileSync(credsFile, JSON.stringify(good));

// ---------- Logout ----------
const out = await cli(['logout']);
check(out.code === 0 && !existsSync(credsFile) && out.stderr.includes('Settings → Agents'), 'logout deletes the credentials and says where to disconnect');
check((await cli(['whoami'])).code === 3, 'after logout, commands exit 3');
check((await cli(['logout'])).code === 0, 'logout when signed out is fine');

// ---------- Tokens are never printed ----------
check(tokens.size >= 6, `saw ${tokens.size} tokens to look for`);
const leaks = runs.filter((r) => [...tokens].some((t) => r.stdout.includes(t) || r.stderr.includes(t)));
check(leaks.length === 0, `no command's output contains an access or refresh token (${runs.length} runs)`);

server.kill();
rmSync(home, { recursive: true, force: true });
console.log(failures ? `\n${failures} CLI check(s) failed` : '\nAll CLI checks passed');
process.exit(failures ? 1 : 0);
