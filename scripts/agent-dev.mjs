#!/usr/bin/env node
// A local BuildTrack agent server on the sample data, for trying the CLI (cli/) and for its tests
// (scripts/cli.test.ts). Never touches a real database.
//
//   node scripts/agent-dev.mjs [--port 8787] [--access-token-seconds 3600]
//
// It serves, on one address:
//   /mcp and /.well-known/oauth-protected-resource/mcp   the real agent server (src/agent/http.ts,
//       handleAgentRequest) on a FakeSupabase holding the sample data, signed in as Dana Cole, owner
//   /api/pdf and /object/sign/...   the real PDF function (src/documents/server/http.ts) and the
//       signed links to what it stores, so download_pdf works; it needs a Chrome (CHROME_PATH)
//   /auth/v1/...   a stand-in for Supabase's OAuth 2.1 server with its rules: dynamic registration of
//       public clients (rate-limited), exact redirect match (http only for loopback), PKCE (S256)
//       required, rotating refresh tokens, and consent approved at once. Stricter than Supabase in one
//       way: reusing a refresh token always revokes its family (Supabase allows 10 seconds).
//   /oauth/code    a bare version of the app's page that shows the code to paste (src/pages/AgentCode.tsx)
//   /dev/history, /dev/stats, POST /dev/expire   for tests: history rows, counters, expire every access token
//
// Changes are recorded as the database records them: by Dana, through the token's client, so the
// history tools tell the CLI's changes (its registered address) from other agents'.
//
// /mcp checks every token against the stand-in, so a test that skipped sign-in would fail.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loaders } from './loaders.mjs';

const { values: opts } = parseArgs({ options: { port: { type: 'string', default: '8787' }, 'access-token-seconds': { type: 'string', default: '3600' }, dropbox: { type: 'boolean', default: false } } });
const ACCESS_SECONDS = Number(opts['access-token-seconds']);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

// The server code is TypeScript: bundle what this needs (as scripts/agent-test.mjs does), then load it.
const lib = join(root, 'node_modules/.cache/buildtrack/agent-dev-lib.mjs');
const bundled = await build({
  stdin: {
    contents: [
      "export { handleAgentRequest } from './src/agent/http';",
      "export { handlePdfRequest } from './src/documents/server/http';",
      "export { handleFilesRequest } from './src/files-server/http';",
      "export { onward } from './api/dropbox/callback.js';",
      "export { FakeDropbox } from './scripts/fake-dropbox';",
      "export { FakeSupabase } from './scripts/fake-supabase';",
      "export { seed } from './src/seed';",
      "export { diffRecords, writeChanges } from './src/records';",
      "export { jobTemplate, linkJobFolders, subfoldersFound } from './src/plugins/files/folders';",
    ].join('\n'),
    resolveDir: root, loader: 'ts', sourcefile: 'agent-dev-lib.ts',
  },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', write: false,
  resolveExtensions: ['.ts', '.mjs', '.js', '.json'], logLevel: 'warning', plugins: loaders,
});
mkdirSync(dirname(lib), { recursive: true });
const tmp = `${lib}.${process.pid}.tmp`;
writeFileSync(tmp, bundled.outputFiles[0].contents);
renameSync(tmp, lib); // several servers may start at once: each sees a whole file
const { handleAgentRequest, handlePdfRequest, handleFilesRequest, onward, FakeDropbox, FakeSupabase, seed, diffRecords, writeChanges, jobTemplate, linkJobFolders, subfoldersFound } = await import(pathToFileURL(lib).href);

// ---------- The company's data ----------
const USER = { id: 'u-dana', email: 'dana@example.com', name: 'Dana Cole' };
const COMPANY = { id: 'c1', name: '' };
const sample = seed();
let db = { ...sample, team: sample.team.map((t, i) => (i === 0 ? { ...t, email: USER.email } : t)) };
COMPANY.name = db.companyName;
const team = [{ user_id: USER.id, email: USER.email, role: 'owner', since: '2026-11-01', pending: false, expires_at: null }];
// history_clients as the database answers it: the registered clients that appear in the history
const historyClients = () => [...clients].filter(([id]) => fake.history.some((h) => h.client_id === id)).map(([id, c]) => ({ client_id: id, name: c.name, uri: c.uri }));
const fake = new FakeSupabase((fn) => (fn === 'company_team' ? team : fn === 'history_clients' ? historyClients() : null));
fake.companies = [{ ...COMPANY, created_at: '2026-11-01' }]; // storage lets Dana write in this company's folder
fake.roles.set(`${COMPANY.id}:${USER.id}`, 'owner');

// Optional fake Dropbox (--dropbox) for trying and testing `buildtrack files`
let dropboxEnv = {};
let filesDeps = {};
if (opts.dropbox) {
  const dbx = new FakeDropbox();
  const item = (tag, id, path) => (tag === 'file' ? { tag, id, path, size: 1024, modified: '2026-11-01T00:00:00Z' } : { tag, id, path });
  const office = dbx.add({
    account_id: 'dbid:DevCli', name: 'Office Files', email: 'files@example.com', rootNs: '7001', homeNs: '7001', homePath: '',
    items: [
      item('folder', 'id:jobs', '/Jobs'),
      item('folder', 'id:private', '/Private'),
      item('file', 'id:payroll', '/Private/payroll.pdf'),
      item('folder', 'id:lincoln', '/Jobs/2243 Lincoln Way'),
      item('folder', 'id:lincoln-plans', '/Jobs/2243 Lincoln Way/Plans'),
      item('file', 'id:a101', '/Jobs/2243 Lincoln Way/A101 Floor plan.pdf'),
      item('file', 'id:permit', '/Jobs/2243 Lincoln Way/Plans/Permit set.pdf'),
    ],
  });
  dropboxEnv = { dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
  filesDeps = { fetch: dbx.fetch, sleep: async () => {}, throttle: { take: () => 0 }, folders: { take: () => 0 }, checks: { grant: (_w, _n, wanted) => wanted } };
  fake.by = USER.id;
  const setupSignIn = async () => ({ sb: fake.client, claims: { sub: USER.id, email: USER.email, user_metadata: { full_name: USER.name } } });
  const askFiles = async (body) => (await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers: { authorization: 'Bearer dev', 'content-type': 'application/json' }, body: JSON.stringify(body) }), { supabaseUrl: 'https://db.test', supabaseKey: 'dev', ...dropboxEnv }, { ...filesDeps, signIn: setupSignIn })).json();
  const back = dbx.authorize((await askFiles({ op: 'start' })).url, office.account_id);
  const page = new URL(onward(back.redirect));
  await askFiles({ op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  await askFiles({ op: 'roots', roots: { jobs: 'id:jobs' } });
  const lincoln = db.jobs.find((j) => j.name.startsWith('2243 Lincoln'));
  if (lincoln) {
    const subs = subfoldersFound(jobTemplate(db), [{ kind: 'folder', id: 'id:lincoln-plans', name: 'Plans', path: '/Jobs/2243 Lincoln Way/Plans' }]);
    db = linkJobFolders(db, [{ job: lincoln, folder: { id: 'id:lincoln', name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' }, subfolders: subs }]);
  }
}

await writeChanges(fake.client, COMPANY.id, diffRecords({}, db, new Map(), 'seed'), { id: 'seed', description: 'Sample data' });

/**
 * The database client a request gets: the fake records table, the person's one company, and Realtime
 * that does nothing. Its saves are made by the person through the token's client, as the database
 * reads them from the token (set just before the fake saves, which it does at once).
 */
const sbFor = (clientId) => ({
  from: (table) => (table === 'companies' ? { select: () => ({ order: async () => ({ data: [COMPANY], error: null }) }) } : fake.from(table)),
  rpc: (fn, args) => {
    if (fn === 'save_records') [fake.by, fake.clientId] = [USER.id, clientId];
    return fake.rpc(fn, args);
  },
  storage: fake.storage,
  realtime: { setAuth() {} },
  channel: () => ({ on() { return this; }, subscribe() { return this; } }),
  removeChannel: async () => {},
});

// ---------- The stand-in OAuth server ----------
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const secret = () => b64url(randomBytes(32));
const now = () => Date.now();
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const REGISTER_FIELDS = new Set(['redirect_uris', 'client_type', 'token_endpoint_auth_method', 'grant_types', 'client_name', 'client_uri', 'logo_uri']);

const clients = new Map(); // client id → { name, uri, redirectUris }
const codes = new Map(); // code → { clientId, redirectUri, challenge, expires, used }
const accessTokens = new Map(); // token → { clientId, family, expires }
const refreshTokens = new Map(); // token → { clientId, family, used }
const revoked = new Set(); // refresh families
const registered = []; // times, for the rate limit
const stats = { registrations: 0, refreshes: 0 };

function issue(clientId, family) {
  const access = secret();
  const refresh = secret();
  accessTokens.set(access, { clientId, family, expires: now() + ACCESS_SECONDS * 1000 });
  refreshTokens.set(refresh, { clientId, family, used: false });
  return { access_token: access, token_type: 'bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh };
}

/** The claims Supabase would put on an OAuth access token, or none when the token isn't valid now. */
const signIn = async (token) => {
  const t = accessTokens.get(token);
  if (!t || t.expires <= now() || revoked.has(t.family)) return { sb: sbFor(null) };
  return { sb: sbFor(t.clientId), claims: { sub: USER.id, email: USER.email, user_metadata: { full_name: USER.name }, client_id: t.clientId, exp: Math.floor(t.expires / 1000) } };
};

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const oauthError = (status, error, description) => json(status, { error, error_description: description });

function register(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return oauthError(400, 'invalid_client_metadata', 'Send a JSON object.');
  const unknown = Object.keys(body).filter((k) => !REGISTER_FIELDS.has(k));
  if (unknown.length) return oauthError(400, 'invalid_client_metadata', `Unknown fields: ${unknown.join(', ')}`);
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10) return oauthError(400, 'invalid_redirect_uri', 'Between 1 and 10 redirect_uris.');
  for (const u of uris) {
    let url;
    try {
      url = new URL(u);
    } catch {
      return oauthError(400, 'invalid_redirect_uri', `Not an address: ${u}`);
    }
    if (url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)))) return oauthError(400, 'invalid_redirect_uri', `Not allowed: ${u}`);
  }
  if (body.token_endpoint_auth_method !== 'none') return oauthError(400, 'invalid_client_metadata', 'This stand-in registers public clients only (token_endpoint_auth_method "none").');
  registered.splice(0, registered.length, ...registered.filter((t) => t > now() - 5 * 60_000));
  if (registered.length >= 10) return oauthError(429, 'too_many_requests', 'Too many registrations from this address. Try again in a few minutes.');
  registered.push(now());
  stats.registrations++;
  const id = randomUUID();
  clients.set(id, { name: String(body.client_name ?? ''), uri: String(body.client_uri ?? ''), redirectUris: uris });
  return json(201, { client_id: id, client_name: body.client_name, client_uri: body.client_uri, redirect_uris: uris, client_type: 'public', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] });
}

function authorize(q) {
  const client = clients.get(q.get('client_id') ?? '');
  const redirectUri = q.get('redirect_uri') ?? '';
  // a bad client or address is never redirected to
  if (!client) return oauthError(400, 'invalid_client', 'Unknown client.');
  if (!client.redirectUris.includes(redirectUri)) return oauthError(400, 'invalid_redirect_uri', 'The redirect address is not one this client registered.');
  const back = new URL(redirectUri);
  const state = q.get('state');
  if (state) back.searchParams.set('state', state);
  if (q.get('response_type') !== 'code' || !q.get('code_challenge') || q.get('code_challenge_method') !== 'S256') {
    back.searchParams.set('error', 'invalid_request');
    back.searchParams.set('error_description', 'PKCE with S256 is required.');
  } else {
    const code = secret();
    codes.set(code, { clientId: q.get('client_id'), redirectUri, challenge: q.get('code_challenge'), expires: now() + 10 * 60_000, used: false });
    back.searchParams.set('code', code); // consent is approved at once
  }
  return new Response(null, { status: 302, headers: { location: back.href } });
}

function token(form) {
  const clientId = form.get('client_id') ?? '';
  if (!clients.has(clientId)) return oauthError(401, 'invalid_client', 'Unknown client.');
  if (form.get('grant_type') === 'authorization_code') {
    const c = codes.get(form.get('code') ?? '');
    if (!c || c.used || c.expires <= now() || c.clientId !== clientId || c.redirectUri !== form.get('redirect_uri')) return oauthError(400, 'invalid_grant', 'The code is not valid.');
    if (b64url(createHash('sha256').update(form.get('code_verifier') ?? '').digest()) !== c.challenge) return oauthError(400, 'invalid_grant', 'The code verifier does not match.');
    c.used = true;
    return json(200, issue(clientId, randomUUID()));
  }
  if (form.get('grant_type') === 'refresh_token') {
    const r = refreshTokens.get(form.get('refresh_token') ?? '');
    if (!r || r.clientId !== clientId || revoked.has(r.family)) return oauthError(400, 'invalid_grant', 'Invalid Refresh Token');
    if (r.used) {
      revoked.add(r.family);
      return oauthError(400, 'invalid_grant', 'Invalid Refresh Token: Already Used');
    }
    r.used = true;
    stats.refreshes++;
    return json(200, issue(clientId, r.family));
  }
  return oauthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function codePage(q) {
  const body = q.get('error')
    ? `<p>Sign-in didn't finish: ${escape(q.get('error_description') || q.get('error'))}</p>`
    : `<p>Paste this code into the terminal where you ran <code>buildtrack login</code>:</p><input readonly size="60" value="${escape(q.get('code') ?? '')}">`;
  return new Response(`<!doctype html><meta charset="utf-8"><title>Connect the CLI</title><h1>Connect the CLI</h1>${body}`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

async function route(request) {
  const url = new URL(request.url);
  const p = url.pathname;
  const origin = url.origin;
  if (p === '/mcp' || p.startsWith('/.well-known/oauth-protected-resource')) return handleAgentRequest(request, { supabaseUrl: origin, supabaseKey: 'agent-dev', appUrl: SELF, ...dropboxEnv }, signIn, filesDeps);
  if (p === '/api/pdf') return handlePdfRequest(request, { supabaseUrl: origin, supabaseKey: 'agent-dev', vercelEnv: 'preview' }, signIn);
  if (p.startsWith('/object/sign/')) {
    const file = fake.objects.get(decodeURIComponent(p.slice('/object/sign/'.length)));
    return file ? new Response(file.bytes, { headers: { 'content-type': file.contentType } }) : json(404, { error: 'not_found' });
  }
  if (p === '/auth/v1/.well-known/oauth-authorization-server') {
    const as = `${origin}/auth/v1`;
    return json(200, {
      issuer: as, authorization_endpoint: `${as}/oauth/authorize`, token_endpoint: `${as}/oauth/token`, registration_endpoint: `${as}/oauth/clients/register`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
    });
  }
  if (p === '/auth/v1/oauth/clients/register' && request.method === 'POST') return register(await request.json().catch(() => null));
  if (p === '/auth/v1/oauth/authorize' && request.method === 'GET') return authorize(url.searchParams);
  if (p === '/auth/v1/oauth/token' && request.method === 'POST') return token(new URLSearchParams(await request.text()));
  if (p === '/oauth/code') return codePage(url.searchParams);
  if (p === '/dev/history') return json(200, fake.history);
  if (p === '/dev/stats') return json(200, stats);
  if (p === '/dev/expire' && request.method === 'POST') {
    for (const t of accessTokens.values()) t.expires = 0;
    return json(200, { expired: accessTokens.size });
  }
  return json(404, { error: 'not_found' });
}

// ---------- HTTP ----------
let SELF; // this server's own address, set once it listens: where /mcp sends the token for PDFs
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const { port } = server.address();
    const request = new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await route(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const c of response.body) res.write(c);
    res.end();
  } catch (e) {
    console.error('[agent-dev]', e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'server_error' }));
  }
});
server.listen(Number(opts.port), '127.0.0.1', () => {
  SELF = fake.storageUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(`ready http://127.0.0.1:${server.address().port}`);
  console.error(`BuildTrack agent dev server on the sample data, signed in as ${USER.name} (owner of ${COMPANY.name}).\nTry: node cli/dist/buildtrack.js login --url http://127.0.0.1:${server.address().port}`);
});
