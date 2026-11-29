// The Files service (/api/files, src/files-server/) end to end: the real handleFilesRequest, signed
// in through the same sign-in as /mcp, on scripts/fake-supabase.ts (file_connections and its three
// functions, as the SQL has them) and scripts/fake-dropbox.ts (Dropbox's documented OAuth, routes
// and errors). Connecting goes the whole way round: Settings asks for the Dropbox address, the
// person allows the app at the fake Dropbox, api/dropbox/callback.js sends them on to
// /files/connected, and that page posts the code and state back.
// Run with `node scripts/agent-test.mjs scripts/files.test.ts` (part of `npm run test:agent`).
import { build } from 'esbuild';
import { loaders } from './loaders.mjs';
import { build as viteBuild, type Rollup } from 'vite';
import { randomBytes } from 'node:crypto';
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import { keyring, open, seal } from '../src/files-server/crypto';
import { inside, type Resolved } from '../src/files-server/confine';
import { Remembered } from '../src/files-server/remembered';
import type { FilesRequest } from '../src/files-server/api';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox, type FakeCall } from './fake-dropbox';
import { DROPBOX_DELETE } from './dropbox-deletes.mjs';
import { GET as callbackGET, onward } from '../api/dropbox/callback.js';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};

// what the server logs, to show that no token reaches a log line either
const logs: string[] = [];
console.error = (...a: unknown[]) => void logs.push(format(...a));

// ---------- The database: two companies ----------
const A = 'company-a', B = 'company-b';
// company_team as the database answers it: the company's members, with their accounts
const sb: FakeSupabase = new FakeSupabase((fn, a) =>
  fn === 'company_team' ? [...sb.roles].filter(([k]) => k.startsWith(`${a?.company}:`)).map(([k, role]) => ({ user_id: k.split(':')[1], email: `${k.split(':')[1]}@example.com`, role, since: '2026-11-01', pending: false, expires_at: null })) : null);
const members: Record<string, { company: string; role: 'owner' | 'admin' | 'member' }> = {
  owner: { company: A, role: 'owner' }, admin: { company: A, role: 'admin' }, member: { company: A, role: 'member' }, other: { company: B, role: 'owner' },
};
const setRole = (who: string, role: 'owner' | 'admin' | 'member') => sb.roles.set(`${members[who].company}:u-${who}`, role);
for (const [who, m] of Object.entries(members)) setRole(who, m.role);
// a record of the Files plugin's, to show disconnecting leaves BuildTrack's own data alone
sb.rows.set(`${A}\u0000fileLinks\u0000stored:f1|jobs:j1`, { company_id: A, collection: 'fileLinks', id: 'stored:f1|jobs:j1', data: { id: 'stored:f1|jobs:j1' }, sort: 0, origin: null });

/** Sign-in as the database sees it: the token names the person, and they see their own company. */
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  const m = members[who];
  sb.by = m ? `u-${who}` : null;
  sb.companies = m ? [{ id: m.company, name: m.company, created_at: '2026-11-01' }] : [];
  return { sb: sb.client, claims: m ? { sub: `u-${who}`, email: `u-${who}@example.com` } : undefined };
};

// ---------- Dropbox: one account of each kind ----------
const dbx = new FakeDropbox();
const personal = dbx.add({
  account_id: 'dbid:AAPersonal', name: 'Dana Cole', email: 'dana@example.com', rootNs: '1001', homeNs: '1001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:jobs', path: '/Jobs' }, { tag: 'folder', id: 'id:lincoln', path: '/Jobs/2243 Lincoln' }, { tag: 'folder', id: 'id:elm', path: '/Jobs/14 Elm' },
    { tag: 'file', id: 'id:readme', path: '/Jobs/readme.pdf' }, { tag: 'folder', id: 'id:cust', path: '/Customers' }, { tag: 'folder', id: 'id:photos', path: '/photos' },
    { tag: 'folder', id: 'id:archive', path: '/Archive' },
  ],
});
const teamSpace = dbx.add({
  account_id: 'dbid:AATeam', name: 'Office Admin', email: 'office@example.com', team: { id: 'dbtid:T1', name: 'Acme Design Build' }, rootNs: '2000', homeNs: '2001', homePath: '/Office Admin',
  items: [
    { tag: 'folder', id: 'id:teamjobs', path: '/Team Jobs' }, { tag: 'folder', id: 'id:tj-lincoln', path: '/Team Jobs/2243 Lincoln' },
    { tag: 'folder', id: 'id:memberhome', path: '/Office Admin' }, { tag: 'folder', id: 'id:notes', path: '/Office Admin/Notes' },
  ],
});
const teamFolders = dbx.add({
  account_id: 'dbid:AAOld', name: 'Old Model', email: 'old@example.com', team: { id: 'dbtid:T2', name: 'Older Builders' }, rootNs: '3000', homeNs: '3000', homePath: '',
  items: [{ tag: 'folder', id: 'id:teamfolder', path: '/Team Folder' }],
});

// ---------- Asking /api/files ----------
const KEY1 = randomBytes(32).toString('base64');
const KEY2 = randomBytes(32).toString('hex');
let env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: KEY1 };
let clock = Date.parse('2026-11-29T12:00:00Z');
const waits: number[] = [];
const replies: string[] = [];
const ORIGIN = 'https://app.buildtrack.run';

/** Every request but the throttle's own tests goes unthrottled (`throttled` uses the server's real one). */
const unthrottled = { take: () => 0 };
async function ask(who: string, body: FilesRequest | Record<string, unknown> | unknown, opts: { origin?: string; method?: string; throttled?: boolean } = {}) {
  const res = await handleFilesRequest(new Request(`${opts.origin ?? ORIGIN}/api/files`, {
    method: opts.method ?? 'POST',
    headers: { authorization: `Bearer tok-${who}`, 'content-type': 'application/json' },
    ...(opts.method === 'GET' ? {} : { body: JSON.stringify(body) }),
  }), env, { signIn, fetch: dbx.fetch, now: () => clock, sleep: async (ms) => void waits.push(ms), ...(opts.throttled ? {} : { throttle: unthrottled }) });
  const headers = res.headers;
  const text = await res.text();
  replies.push(text);
  return { status: res.status, body: JSON.parse(text) as any, headers };
}

/** Connect the way a person does: Settings → Connect, allow at Dropbox, back through the callback to /files/connected, which finishes. */
async function connectAs(who: string, account: string, opts: { origin?: string } = {}) {
  const start = await ask(who, { op: 'start' }, opts);
  if (start.status !== 200) return { start };
  const allowed = dbx.authorize(start.body.url, account);
  if (!('redirect' in allowed)) throw new Error(allowed.error);
  const page = new URL(onward(allowed.redirect));
  const params = { code: page.searchParams.get('code')!, state: page.searchParams.get('state')! };
  const finish = await ask(who, { op: 'finish', ...params }, opts);
  return { start, page, params, finish };
}

const rowOf = (company: string) => sb.fileConnections.find((r) => r.company_id === company);
const sealedSeen = new Set<string>();
const keep = () => sb.fileConnections.forEach((r) => sealedSeen.add(r.refresh_token));
const callsSince = (n: number) => dbx.calls.slice(n).filter((c) => c.url.includes('/2/'));

const textReply = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
const jsonReply = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** Dropbox answers `answer` instead, for the next `times` calls to `route` ('/oauth2/token' for the token endpoint). */
function stage(route: string, answer: (c: FakeCall) => Response, times = 1) {
  let left = times;
  dbx.intercept = (c) => (c.route === route && left-- > 0 ? answer(c) : undefined);
}
const unstage = () => (dbx.intercept = undefined);
const linkOf = (url: string, account: string) => new URL((dbx.authorize(url, account) as { redirect: string }).redirect).searchParams;

// ---------- Not set up ----------
{
  const saved = env;
  env = { ...env, dropboxAppKey: undefined };
  const s = await ask('member', { op: 'status' });
  check(s.status === 200 && s.body.configured === false && s.body.connection === null, 'without a Dropbox app, status says it isn\'t set up and nothing errors');
  const st = await ask('admin', { op: 'start' });
  check(st.status === 503 && /DROPBOX_APP_KEY/.test(st.body.error_description), `without a Dropbox app, Connect says what's missing (${st.status})`);
  env = { ...saved, supabaseUrl: undefined };
  check((await ask('admin', { op: 'status' })).status === 503, 'without Supabase (preview, demo), /api/files answers 503 not_configured');
  env = { ...saved, tokenKey: 'too-short' };
  const bad = await ask('admin', { op: 'start' });
  check(bad.status === 500 && /32 random bytes/.test(bad.body.error_description), 'a FILES_TOKEN_KEY that isn\'t 32 random bytes is refused, saying how to make one');
  env = saved;
}
check((await ask('nobody', { op: 'status' })).status === 401, 'a request without a valid sign-in gets 401');
check((await ask('member', { op: 'status' }, { method: 'GET' })).status === 405, 'only POST is served');
check((await ask('member', { op: 'drop_everything' })).status === 400, 'an operation that doesn\'t exist is refused');

// ---------- Only the service's own operations run ----------
{
  // names every object inherits ({"op":"constructor"} once answered with the whole request context), and ops that aren't strings
  const from = replies.length;
  for (const op of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', ['status'], 1, { op: 'status' }]) {
    const r = await ask('member', { op });
    check(r.status === 400 && r.body.error === 'invalid_request' && Object.keys(r.body).join() === 'error,error_description', `op ${JSON.stringify(op)} is refused as no operation (${r.status} ${r.body.error})`);
  }
  for (const body of [['status'], 1, null, 'status', { op: 'finish', code: { a: 1 }, state: 's' }, { op: 'folders', folder: 7 }, { op: 'roots', roots: ['id:jobs'] }]) {
    const r = await ask('admin', body);
    check(r.status === 400 && r.body.error === 'invalid_request', `the request ${JSON.stringify(body)} is refused before any operation runs (${r.status})`);
  }
  const said = replies.slice(from).join('\n');
  check(!said.includes(dbx.secret) && !said.includes('tok-member') && !said.includes('tok-admin') && !said.includes('"ring"'), 'none of those replies holds the app secret, the key or the caller\'s token');
}
{
  const s = await ask('member', { op: 'status' });
  check(s.body.configured === true && s.body.connection === null, 'with the app set up and nothing connected, status says not connected');
}

// ---------- Connect a personal Dropbox ----------
check((await ask('member', { op: 'start' })).status === 403, 'a member can\'t start connecting');
let first: Awaited<ReturnType<typeof connectAs>>;
{
  const before = dbx.calls.length;
  first = await connectAs('admin', personal.account_id);
  const url = new URL(first.start.body.url);
  check(url.origin + url.pathname === 'https://www.dropbox.com/oauth2/authorize' && url.searchParams.get('token_access_type') === 'offline' && url.searchParams.get('redirect_uri') === `${ORIGIN}/api/dropbox/callback`,
    'Connect sends the person to Dropbox for a lasting (offline) connection, back to /api/dropbox/callback');
  check(first.page!.origin === ORIGIN && first.page!.pathname === '/files/connected', 'Dropbox\'s redirect is passed on to the app\'s own /files/connected');
  const f = first.finish!;
  check(f.status === 200 && f.body.connection?.account.name === 'Dana Cole' && f.body.connection.account.email === 'dana@example.com', `finishing connects, as Dana Cole (${f.status} ${f.body.error_description ?? ''})`);
  check(f.body.connection?.space.kind === 'personal', 'a personal account shows as Personal Dropbox');
  check(f.body.connection?.connectedBy === 'u-admin@example.com' && !!f.body.connection.connectedAt, 'it says who connected it and when');
  const row = rowOf(A)!;
  keep();
  const issued = dbx.issued();
  check(!!row && row.connected_by === 'u-admin' && !issued.some((t) => row.refresh_token.includes(t)) && row.refresh_token.split('.').length === 3,
    'an admin\'s connect stores a sealed value that is not the token');
  check(/^[0-9a-f]{12}$/.test(row.key_id) && row.root_namespace === null && row.team_id === null, 'the row keeps a short key id, and no team or root for a personal account');
  check(callsSince(before).every((c) => !c.headers['dropbox-api-path-root']), 'a personal account (root = home) sends no path-root header');
}

// ---------- The state ----------
{
  const again = await ask('admin', { op: 'finish', ...first.params! });
  check(again.status === 400 && /already used/.test(again.body.error_description), `the same state can't connect twice (${again.body.error_description})`);
  const start = await ask('admin', { op: 'start' });
  const allowed = dbx.authorize(start.body.url, personal.account_id) as { redirect: string };
  const q = new URL(allowed.redirect).searchParams;
  const code = q.get('code')!, state = q.get('state')!;
  const [body, sig] = state.split('.');
  const flipped = `${body.slice(0, 10)}${body[10] === 'A' ? 'B' : 'A'}${body.slice(11)}.${sig}`;
  check((await ask('admin', { op: 'finish', code, state: flipped })).body.error === 'invalid_state', 'a tampered state is refused');
  check((await ask('admin', { op: 'finish', code, state: `${body}.${randomBytes(32).toString('base64url')}` })).body.error === 'invalid_state', 'a state with a forged signature is refused');
  check((await ask('owner', { op: 'finish', code, state })).body.error === 'invalid_state', 'a state started by one admin can\'t be finished by another person');
  check((await ask('admin', { op: 'finish', code, state }, { origin: 'http://localhost:5173' })).body.error === 'invalid_state', 'a state started on one address can\'t finish on another');
  clock += 11 * 60_000;
  const late = await ask('admin', { op: 'finish', code, state });
  check(late.body.error === 'invalid_state' && /10 minutes/.test(late.body.error_description), 'a state older than 10 minutes is refused');
  clock -= 11 * 60_000;
  check(state.length < 2000, `the state fits Dropbox's 2000 bytes (${state.length})`);
}

// ---------- A member's connect is refused by the database ----------
{
  const start = await ask('admin', { op: 'start' });
  const allowed = dbx.authorize(start.body.url, teamFolders.account_id) as { redirect: string };
  const q = new URL(allowed.redirect).searchParams;
  setRole('admin', 'member'); // made a member while away at Dropbox
  const f = await ask('admin', { op: 'finish', code: q.get('code')!, state: q.get('state')! });
  setRole('admin', 'admin');
  check(f.status === 403 && /Only owners and admins can connect files/.test(f.body.error_description), `a member's connect is refused by the database (${f.body.error_description})`);
  check(rowOf(A)?.account_id === personal.account_id, 'and the stored connection is unchanged');
  check(!dbx.linked(teamFolders.account_id), 'the refused grant is revoked at Dropbox, so no live token is left behind');
}

// ---------- The folder picker ----------
{
  check((await ask('member', { op: 'folders' })).status === 403, 'a member can\'t browse the whole Dropbox for folders');
  const before = dbx.calls.length;
  const top = await ask('admin', { op: 'folders' });
  check(top.status === 200 && JSON.stringify(top.body.folders.map((f: any) => f.name)) === JSON.stringify(['Archive', 'Customers', 'Jobs', 'photos']),
    `the top lists every folder by name, and no files, across pages (${top.body.folders?.map((f: any) => f.name).join(', ')})`);
  check(callsSince(before).some((c) => c.route === 'files/list_folder/continue'), 'it pages with list_folder/continue');
  const jobs = await ask('admin', { op: 'folders', folder: 'id:jobs' });
  check(jobs.body.folder?.path === '/Jobs' && jobs.body.folders.map((f: any) => f.id).join() === 'id:elm,id:lincoln', 'a folder lists its subfolders by id, with its own path');
  check((await ask('admin', { op: 'folders', folder: '/Jobs' })).status === 400, 'folders are asked for by id, never by path');
  const gone = await ask('admin', { op: 'folders', folder: 'id:nothere' });
  check(gone.status === 502 && /isn't in this Dropbox/.test(gone.body.error_description), `a folder that isn't there says so in words (${gone.body.error_description})`);
}

// ---------- Choosing roots ----------
{
  check((await ask('member', { op: 'roots', roots: { jobs: 'id:jobs' } })).status === 403, 'a member can\'t choose the folders');
  check((await ask('admin', { op: 'roots', roots: { customers: 'id:cust' } })).status === 400, 'the Jobs folder is required');
  check((await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs', secrets: 'id:archive' } })).status === 400, 'only the four kinds of folder can be chosen');
  const file = await ask('admin', { op: 'roots', roots: { jobs: 'id:readme' } });
  check(file.status === 502 && /is a file/.test(file.body.error_description), 'a file can\'t be a root');
  const r = await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs', customers: 'id:cust', vendors: '' } });
  check(r.status === 200 && r.body.connection.roots.jobs?.path === '/Jobs' && r.body.connection.roots.customers?.id === 'id:cust' && !r.body.connection.roots.vendors,
    'an admin picks Jobs and Customers, stored by folder id with their paths');
  check(JSON.stringify(rowOf(A)!.roots) === JSON.stringify({ jobs: { id: 'id:jobs', name: 'Jobs', path: '/Jobs' }, customers: { id: 'id:cust', name: 'Customers', path: '/Customers' } }), 'the row holds the roots by id');
  const s = await ask('member', { op: 'status' });
  check(s.body.connection?.roots.jobs.name === 'Jobs' && s.body.connection.account.name === 'Dana Cole', 'a member sees the status: who it is connected as, and the folders');
}

// ---------- Test ----------
{
  personal.items.find((i) => i.id === 'id:cust')!.path = '/Clients'; // renamed in Dropbox
  const t = await ask('member', { op: 'test' });
  check(t.status === 200 && t.body.account === 'Dana Cole' && t.body.roots.every((r: any) => r.ok) && t.body.roots.find((r: any) => r.kind === 'customers').path === '/Clients' && typeof t.body.ms === 'number',
    'Test reaches each folder by id, and a renamed one shows its new path');
  personal.items = personal.items.filter((i) => i.id !== 'id:cust');
  const t2 = await ask('member', { op: 'test' });
  const cust = t2.body.roots.find((r: any) => r.kind === 'customers');
  check(!cust.ok && /can no longer reach/.test(cust.problem) && t2.body.roots.find((r: any) => r.kind === 'jobs').ok, 'a folder that is gone shows as unreachable, and the others still pass');
  personal.items.push({ tag: 'folder', id: 'id:cust', path: '/Customers' });
}

// ---------- Access tokens ----------
{
  dbx.expireAccessTokens();
  const before = dbx.calls.length;
  const s = await ask('member', { op: 'status' });
  const calls = dbx.calls.slice(before);
  const refreshes = calls.filter((c) => c.url.endsWith('/oauth2/token') && c.body.includes('grant_type=refresh_token')).length;
  const accountCalls = calls.filter((c) => c.route === 'users/get_current_account').length;
  check(s.status === 200 && !s.body.problem && refreshes === 1 && accountCalls === 2, `an expired access token is refreshed once and the call succeeds (${refreshes} refresh, ${accountCalls} calls)`);
  const before2 = dbx.calls.length;
  await ask('member', { op: 'status' });
  check(!dbx.calls.slice(before2).some((c) => c.url.endsWith('/oauth2/token')), 'the fresh access token is kept for the next request');
}

// ---------- Rate limits ----------
{
  dbx.rateLimits = [2];
  const s = await ask('member', { op: 'status' });
  check(s.status === 200 && waits.at(-1) === 2000, 'a 429 with Retry-After is waited out once, and the call succeeds');
  dbx.rateLimits = [30];
  const busy = await ask('admin', { op: 'folders' });
  check(busy.status === 502 && /Try again in 30 seconds/.test(busy.body.error_description), `a long Retry-After is reported in words (${busy.body.error_description})`);
}

// ---------- Encryption ----------
{
  const row = rowOf(A)!;
  sb.fileConnections.push({ ...row, company_id: B });
  const s = await ask('other', { op: 'status' });
  check(s.status === 200 && /does not open/.test(s.body.problem?.message ?? '') && s.body.problem.fix === 'reconnect', `a row copied to another company does not decrypt, and the fix is to connect again (${s.body.problem?.message})`);
  sb.fileConnections = sb.fileConnections.filter((r) => r.company_id !== B);
  let threw = false;
  try {
    open(keyring(KEY1), B, 'dropbox', row.refresh_token, row.key_id);
  } catch {
    threw = true;
  }
  check(threw, 'and opening it directly with the right key, for the other company, throws');

  env = { ...env, tokenKey: KEY2, tokenKeyPrevious: KEY1 };
  const rotated = await ask('member', { op: 'status' });
  check(rotated.status === 200 && !rotated.body.problem && rotated.body.connection.account.name === 'Dana Cole', 'with a second key in front, the old row still decrypts (FILES_TOKEN_KEY_PREVIOUS set)');
  env = { ...env, tokenKeyPrevious: undefined };
  const dropped = await ask('member', { op: 'status' });
  check(/no longer has/.test(dropped.body.problem?.message ?? '') && /FILES_TOKEN_KEY_PREVIOUS/.test(dropped.body.problem.message) && dropped.body.problem.fix === 'server',
    `without FILES_TOKEN_KEY_PREVIOUS, a row sealed with the previous key says whoever runs BuildTrack restores the key, not to connect again (${JSON.stringify(dropped.body.problem)})`);
  env = { ...env, tokenKeyPrevious: KEY1 };
  const ring = keyring(KEY2, KEY1);
  const s2 = seal(ring, A, 'dropbox', 'secret');
  check(s2.keyId === ring.current.id && s2.keyId !== keyring(KEY1).current.id && open(ring, A, 'dropbox', s2.sealed, s2.keyId) === 'secret', 'new rows are sealed with the current key, and keys are told apart by id');
}

// ---------- A team space ----------
{
  const before = dbx.calls.length;
  const t = await connectAs('owner', teamSpace.account_id);
  keep();
  const c = t.finish!.body.connection;
  check(t.finish!.status === 200 && c.space.kind === 'team-space' && c.space.team === 'Acme Design Build' && c.account.name === 'Office Admin', 'a Business team space shows as Team space: Acme Design Build');
  check(!dbx.linked(personal.account_id), 'connecting another account revokes the grant it replaces');
  check(JSON.stringify(c.roots) === '{}', 'connecting another account starts the folders over');
  check(rowOf(A)!.root_namespace === '2000' && rowOf(A)!.team_id === 'dbtid:T1', 'the team space\'s root namespace is stored with the connection');
  const connectRoutes = callsSince(before).map((x) => x.route).join(); // the new token's own get_current_account, before the root is known, and revoking the grant it replaced
  const connectCalls = callsSince(before).length;
  const top = await ask('admin', { op: 'folders' });
  check(top.body.folders.map((f: any) => f.name).join() === 'Office Admin,Team Jobs', 'the picker lists the team space: team folders beside the member\'s own folder');
  check((await ask('admin', { op: 'roots', roots: { jobs: 'id:teamjobs' } })).body.connection.roots.jobs.path === '/Team Jobs', 'a team folder can be the Jobs root');
  await ask('member', { op: 'test' });
  const sinceConnect = callsSince(before).slice(connectCalls);
  const routes = new Set(sinceConnect.map((x) => x.route));
  check(connectRoutes === 'users/get_current_account,auth/token/revoke' && routes.size >= 3 && sinceConnect.every((x) => x.headers['dropbox-api-path-root'] === JSON.stringify({ '.tag': 'root', root: '2000' })),
    `a team space sends the path-root header on every call after connecting (${sinceConnect.length} calls: ${[...routes].join(', ')})`);
  teamSpace.rootNs = '2500'; // the team was moved to a new team space: Dropbox answers 422 with the new root
  const moved = await ask('admin', { op: 'folders', folder: 'id:teamjobs' });
  check(moved.status === 200 && moved.body.folders[0]?.name === '2243 Lincoln', 'when the team space changes, the 422 invalid_root is followed to the new root');
  const beforeAgain = dbx.calls.length;
  await ask('admin', { op: 'folders', folder: 'id:teamjobs' });
  const nextCalls = callsSince(beforeAgain);
  check(nextCalls.length > 0 && nextCalls.every((x) => x.headers['dropbox-api-path-root'] === JSON.stringify({ '.tag': 'root', root: '2500' })),
    `the new root is kept, so the next request goes straight to it with no 422 (${nextCalls.map((x) => JSON.parse(x.headers['dropbox-api-path-root'] ?? '{}').root).join(', ')})`);
  teamSpace.rootNs = '2000';
}

// ---------- The older Business model ----------
{
  const before = dbx.calls.length;
  const t = await connectAs('owner', teamFolders.account_id);
  keep();
  check(t.finish!.body.connection?.space.kind === 'team-folders' && t.finish!.body.connection.space.team === 'Older Builders', 'an older Business account (team folders in the member\'s folder) is told apart');
  check(!dbx.linked(teamSpace.account_id), 'and the team space\'s grant, which it replaced, is revoked');
  await ask('admin', { op: 'folders' });
  check(callsSince(before).every((x) => !x.headers['dropbox-api-path-root']) && rowOf(A)!.root_namespace === null, 'its root equals its home, so no path-root header is sent');
}

// ---------- Disconnect ----------
{
  check((await ask('member', { op: 'disconnect' })).status === 403 && dbx.linked(teamFolders.account_id), 'a member can\'t disconnect, and Dropbox still has the connection');
  const d = await ask('admin', { op: 'disconnect' });
  check(d.status === 200 && d.body.connection === null && !rowOf(A), 'an admin disconnects: the row is gone');
  check(!dbx.linked(teamFolders.account_id), 'the token is revoked at Dropbox (BuildTrack leaves its connected apps)');
  check(sb.rows.has(`${A}\u0000fileLinks\u0000stored:f1|jobs:j1`), 'tags and links stay');
  check((await ask('member', { op: 'status' })).body.connection === null, 'Settings says not connected');
  check((await ask('admin', { op: 'disconnect' })).status === 200, 'disconnecting again does nothing and says not connected');
  const again = await connectAs('admin', personal.account_id);
  keep();
  dbx.unlink(personal.account_id); // removed from Dropbox's side first
  const s = await ask('member', { op: 'status' });
  check(/no longer accepts/.test(s.body.problem?.message ?? '') && s.body.problem.fix === 'reconnect' && s.body.connection?.account.name === 'Dana Cole', 'a connection unlinked in Dropbox shows as no longer accepted, to connect again, still naming the account');
  check(again.finish!.status === 200 && (await ask('admin', { op: 'disconnect' })).status === 200 && !rowOf(A), 'a connection Dropbox already refuses is still removed');
  check(dbx.liveGrants() === 0, `every grant BuildTrack was given is revoked: each reconnect revoked the one it replaced, and Disconnect the last (${dbx.liveGrants()} live)`);
}

// ---------- No grant is left live ----------
{
  await connectAs('admin', personal.account_id);
  await connectAs('admin', personal.account_id);
  check(dbx.liveGrants(personal.account_id) === 1, `connecting the same account again while connected revokes the grant it replaces (${dbx.liveGrants(personal.account_id)} live)`);

  // the same Dropbox page allowed twice, and both finishes arrive at once with the one state
  const start = await ask('admin', { op: 'start' });
  const links = [linkOf(start.body.url, personal.account_id), linkOf(start.body.url, personal.account_id)];
  const both = await Promise.all(links.map((q) => ask('admin', { op: 'finish', code: q.get('code')!, state: q.get('state')! })));
  const after = await ask('member', { op: 'status' });
  check(dbx.liveGrants(personal.account_id) === 1 && both.some((f) => f.status === 200) && !after.body.problem,
    `two finishes racing with one state leave one live grant, the stored one (${both.map((f) => f.status).join(', ')}; ${dbx.liveGrants(personal.account_id)} live)`);

  const live = dbx.liveGrants();
  stage('users/get_current_account', () => textReply(503, 'Service Unavailable'));
  const failed = (await connectAs('admin', teamFolders.account_id)).finish!;
  unstage();
  check(failed.status === 502 && dbx.liveGrants() === live && !dbx.linked(teamFolders.account_id), `when Dropbox fails after the code exchange, the new grant is revoked (${failed.status}, ${dbx.liveGrants() - live} left)`);

  const logged = logs.length;
  const st = await ask('admin', { op: 'start' });
  const q = linkOf(st.body.url, teamFolders.account_id);
  setRole('admin', 'member');
  stage('auth/token/revoke', () => textReply(503, 'Service Unavailable'));
  const refused = await ask('admin', { op: 'finish', code: q.get('code')!, state: q.get('state')! });
  unstage();
  setRole('admin', 'admin');
  const lines = logs.slice(logged).join('\n');
  check(refused.status === 403 && /revoke/i.test(lines) && !dbx.issued().some((t) => lines.includes(t)), `a revoke that fails is logged, without the token (${lines.split('\n')[0]})`);
  dbx.unlink(teamFolders.account_id);

  await connectAs('admin', personal.account_id);
  dbx.expireAccessTokens(); // Dropbox expires the access token this instance still holds
  const d = await ask('admin', { op: 'disconnect' });
  check(d.status === 200 && !rowOf(A) && !dbx.linked(personal.account_id), 'Disconnect with an access token Dropbox has expired refreshes it and revokes the grant');
}

// ---------- Disconnect always removes the row ----------
{
  await connectAs('admin', personal.account_id);
  dbx.expireAccessTokens();
  stage('/oauth2/token', () => jsonReply(400, { error: 'invalid_client', error_description: 'Invalid client_id or client_secret' }), 5);
  const d = await ask('admin', { op: 'disconnect' });
  unstage();
  check(d.status === 200 && !rowOf(A) && /connected apps/.test(d.body.warning ?? ''),
    `when Dropbox refuses the app (invalid_client), Disconnect still removes the row and says to remove BuildTrack in Dropbox's connected apps (${d.status} ${d.body.warning ?? d.body.error_description})`);
  dbx.unlink(personal.account_id);
}

// ---------- Passing trouble, and Dropbox's own words ----------
{
  await connectAs('admin', personal.account_id);
  stage('users/get_current_account', () => textReply(503, 'Service Unavailable'));
  const down = await ask('member', { op: 'status' });
  check(down.body.problem?.fix === 'retry' && /can't be reached right now/.test(down.body.problem.message), `a Dropbox outage shows as "can't be reached right now", to try again, not to connect again (${JSON.stringify(down.body.problem)})`);
  stage('users/get_current_account', () => jsonReply(429, { error_summary: 'too_many_requests/..' }, { 'retry-after': '300' }));
  check((await ask('member', { op: 'status' })).body.problem?.fix === 'retry', 'a long rate limit is also to try again');

  stage('users/get_current_account', () => jsonReply(429, { error_summary: 'too_many_requests/..' }, { 'retry-after': new Date(Date.now() + 30_000).toUTCString() }));
  const dated = await ask('member', { op: 'status' });
  check(/Try again in (29|30|31) seconds/.test(dated.body.problem?.message ?? ''), `a Retry-After given as a date is read as seconds from now (${dated.body.problem?.message})`);

  dbx.expireAccessTokens();
  const waited = waits.length;
  stage('/oauth2/token', () => jsonReply(429, { error: 'too_many_requests' }, { 'retry-after': '2' }));
  const renewed = await ask('member', { op: 'status' });
  check(!renewed.body.problem && waits.length === waited + 1 && waits.at(-1) === 2000, `a 429 from the token endpoint is waited out once (${JSON.stringify(renewed.body.problem)})`);

  const logged = logs.length;
  stage('users/get_current_account', (c) => textReply(400, `Error in call to API function "users/get_current_account": Invalid authorization value in HTTP header "Authorization": "${c.headers.authorization}".`));
  const echoed = await ask('member', { op: 'status' });
  const lines = logs.slice(logged).join('\n');
  check(!!echoed.body.problem && !/Bearer|Authorization|sl\.access/.test(replies.at(-1)!), `a plain-text error from Dropbox never reaches the browser (${echoed.body.problem?.message})`);
  check(/Invalid authorization value/.test(lines) && !/sl\.access/.test(lines), `it is logged on the server with the token removed (${lines.split('\n').find((l) => /Invalid authorization/.test(l))})`);

  stage('files/get_metadata', () => jsonReply(409, { error_summary: 'path/restricted_content/..', error: { '.tag': 'path', path: { '.tag': 'restricted_content' } }, user_message: { text: 'This folder is restricted by your team.', locale: 'en' } }));
  const theirs = await ask('admin', { op: 'folders', folder: 'id:jobs' });
  check(theirs.status === 502 && theirs.body.error_description === 'This folder is restricted by your team.', `Dropbox's own user_message is shown as it is (${theirs.body.error_description})`);
  stage('files/get_metadata', () => jsonReply(409, { error_summary: 'path/restricted_content/..', error: { '.tag': 'path', path: { '.tag': 'restricted_content' } } }));
  const ours = await ask('admin', { op: 'folders', folder: 'id:jobs' });
  check(ours.status === 502 && !!ours.body.error_description && !/restricted/.test(ours.body.error_description), `without one, BuildTrack says it in its own words (${ours.body.error_description})`);
  unstage();
  await ask('admin', { op: 'disconnect' });
  check(dbx.liveGrants() === 0, 'and no grant is left live at the end');
}

// ---------- Connecting again when the grant it replaces can't be revoked ----------
{
  await connectAs('admin', personal.account_id);
  const saved = env;
  env = { ...env, tokenKey: randomBytes(32).toString('base64'), tokenKeyPrevious: undefined }; // the key was rotated without FILES_TOKEN_KEY_PREVIOUS
  const s = await ask('admin', { op: 'status' });
  check(s.body.problem?.fix === 'server' && /FILES_TOKEN_KEY/.test(s.body.problem.message), `with the row's key missing, status tells the admin the server's key must be restored, not to connect again (${JSON.stringify(s.body.problem)})`);
  const again = (await connectAs('admin', teamFolders.account_id)).finish!;
  check(again.status === 200 && again.body.connection?.account.name === 'Old Model' && /connected apps/.test(again.body.warning ?? '') && dbx.linked(personal.account_id),
    `connecting again anyway connects, and warns that the earlier connection is still live at Dropbox (${again.status} ${again.body.warning ?? 'no warning'})`);
  dbx.unlink(personal.account_id);

  stage('auth/token/revoke', () => textReply(503, 'Service Unavailable'));
  const down = (await connectAs('admin', teamSpace.account_id)).finish!;
  unstage();
  check(down.status === 200 && /connected apps/.test(down.body.warning ?? '') && dbx.linked(teamFolders.account_id),
    `when Dropbox can't revoke the grant it replaced, finish says so (${down.status} ${down.body.warning ?? 'no warning'})`);
  dbx.unlink(teamFolders.account_id);
  await ask('admin', { op: 'disconnect' });
  env = saved;
}

// ---------- A read-back that fails after connect_files ----------
{
  await connectAs('admin', personal.account_id);
  const st = await ask('admin', { op: 'start' });
  const q = linkOf(st.body.url, teamFolders.account_id);
  // the finish reads the row three times: the one it replaces, the late state check, and the read-back
  let reads = 0;
  const from = sb.from.bind(sb);
  sb.from = ((t: string) => (t === 'file_connections' && ++reads === 3 ? { select: () => ({ eq: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { message: 'network error' } }) }) }) }) } : from(t))) as typeof sb.from;
  const f = await ask('admin', { op: 'finish', code: q.get('code')!, state: q.get('state')! });
  sb.from = from;
  check(f.status === 503 && dbx.linked(teamFolders.account_id) && dbx.linked(personal.account_id),
    `when the read-back fails, the outcome is unknown: nothing is revoked and the reply is a retryable error (${f.status} ${f.body.error_description})`);
  const s = await ask('member', { op: 'status' });
  check(s.body.connection?.account.name === 'Old Model' && !s.body.problem, 'the stored connection still works');
  dbx.unlink(personal.account_id);
  await ask('admin', { op: 'disconnect' });
}

// ---------- Dropbox's words, and answers that aren't JSON ----------
{
  await connectAs('admin', personal.account_id);
  await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs' } });
  const token = `sl.u.AFake${'Q'.repeat(40)}`;
  const logged = logs.length;
  stage('files/get_metadata', () => jsonReply(409, { error_summary: 'other/..', error: { '.tag': 'other' }, user_message: { text: `Your token Bearer ${token} was refused. ${'x'.repeat(5000)}` } }));
  const long = await ask('admin', { op: 'folders', folder: 'id:jobs' });
  stage('auth/token/revoke', () => jsonReply(409, { error_summary: 'other/..', error: { '.tag': 'other' }, user_message: { text: `Revoke refused for ${token}` } }));
  const d = await ask('admin', { op: 'disconnect' });
  unstage();
  const lines = logs.slice(logged).join('\n');
  check(long.status === 502 && /was refused/.test(long.body.error_description) && !long.body.error_description.includes(token) && long.body.error_description.length <= 300,
    `Dropbox's user_message reaches the browser with tokens removed, and capped (${long.body.error_description.length} characters)`);
  check(!!d.body.warning && /Revoke refused/.test(lines) && !lines.includes(token), `and the log line has the token removed too (${lines.split('\n').find((l) => /Revoke refused/.test(l))})`);
  dbx.unlink(personal.account_id);

  await connectAs('admin', personal.account_id);
  await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs' } });
  const from = logs.length;
  stage('files/get_metadata', (c) => new Response(`<html>${c.headers.authorization}</html>`, { status: 200, headers: { 'content-type': 'text/html' } }));
  const t = await ask('member', { op: 'test' });
  dbx.expireAccessTokens();
  stage('/oauth2/token', () => new Response('<html>grant_type=refresh_token</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  const s = await ask('member', { op: 'status' });
  unstage();
  const said = JSON.stringify([t.body, s.body]);
  const told = logs.slice(from).join('\n');
  check(t.status === 200 && t.body.roots[0]?.ok === false && !!s.body.problem && !/not valid JSON|<html|Bearer|grant_type/.test(said),
    `a 200 answer that isn't JSON gets BuildTrack's own sentence (${t.body.roots[0]?.problem} / ${s.body.problem?.message})`);
  check(!/not valid JSON/.test(told) && !dbx.issued().some((x) => told.includes(x)), `and the log has what Dropbox sent, with the token removed (${told.split('\n')[0]})`);
  dbx.expireAccessTokens();
  await ask('admin', { op: 'disconnect' });
}

// ---------- Disconnect on a server without its Dropbox settings ----------
{
  for (const [what, broken] of [['without the app\'s settings', { dropboxAppSecret: undefined }], ['with a FILES_TOKEN_KEY that isn\'t valid', { tokenKey: 'too-short' }]] as const) {
    await connectAs('admin', personal.account_id);
    const saved = env;
    env = { ...env, ...broken };
    const s = await ask('member', { op: 'status' });
    check(s.status === 200 && s.body.connection?.account.name === 'Dana Cole' && s.body.problem?.fix === 'server', `${what}, status still shows the connection, for whoever runs BuildTrack to fix (${s.status} ${JSON.stringify(s.body.problem ?? s.body.error_description)})`);
    const d = await ask('admin', { op: 'disconnect' });
    check(d.status === 200 && !rowOf(A) && /connected apps/.test(d.body.warning ?? ''), `${what}, an admin can still disconnect, told that Dropbox wasn't (${d.status} ${d.body.warning ?? d.body.error_description})`);
    env = saved;
    dbx.unlink(personal.account_id);
  }
  check(dbx.liveGrants() === 0, 'no grant is left live after these');
}

// ---------- Confinement, by path (src/files-server/confine.ts) ----------
{
  const jobs = (path: string | null): Resolved => ({ kind: 'jobs', folder: { id: 'id:j', name: 'Jobs', path: path ?? '' }, pathLower: path });
  const roots = [jobs('/jobs'), { kind: 'company' as const, folder: { id: 'id:c', name: 'Company', path: '/Company' }, pathLower: '/company' }];
  check(inside(roots, '/private/payroll.pdf') === undefined, 'confine: a path outside every chosen folder is refused');
  check(inside(roots, '/jobs/../private/payroll.pdf') === undefined && inside(roots, '/jobs/./a.pdf') === undefined && inside(roots, '/jobs//a.pdf') === undefined, 'confine: a path with "..", "." or an empty segment is refused, though it starts with the folder\'s path');
  check(inside(roots, '/jobs archive/secret.pdf') === undefined && inside(roots, '/jobsarchive/secret.pdf') === undefined, 'confine: a sibling whose name starts with the folder\'s (/Jobs against /Jobs Archive) is refused');
  check(inside(roots, '/jobs/2243 lincoln/a101.pdf') === 'jobs' && inside(roots, '/JOBS/a.pdf') === undefined && inside([jobs('/Jobs')], '/jobs/a.pdf') === undefined,
    'confine: path_lower is compared exactly as Dropbox wrote it, with no case folding of its own');
  const kitchens: Resolved = { kind: 'jobs', folder: { id: 'id:k', name: 'Kitchens', path: '/Kitchens' }, pathLower: '/kitchens' };
  check(inside([kitchens], '/\u212Aitchens/payroll.pdf') === undefined && inside([kitchens], '/kitchens/plan.pdf') === 'jobs',
    'confine: a folder whose name starts with the Kelvin sign (U+212A), a look-alike of K, is not the chosen /Kitchens');
  check(inside(roots, null) === undefined && inside(roots, undefined) === undefined && inside(roots, '') === undefined && inside(roots, 'jobs/a.pdf') === undefined, 'confine: a null, empty or relative path is refused');
  check(inside(roots, '/jobs') === 'jobs' && inside(roots, '/company/insurance/coi.pdf') === 'company', 'confine: the chosen folder itself and anything below it are inside');
  check(inside([jobs(null)], '/jobs/a.pdf') === undefined && inside([jobs('')], '/a.pdf') === undefined, 'confine: a chosen folder that can\'t be reached (or has no path) lets nothing in');
  check(inside([...roots, { kind: 'customers', folder: { id: 'id:k', name: 'Clients', path: '/Jobs/Clients' }, pathLower: '/jobs/clients' }], '/jobs/clients/x.pdf') === 'customers', 'confine: when chosen folders nest, the deepest names the file');
}

// ---------- Browsing the chosen folders ----------
const browsing = dbx.add({
  account_id: 'dbid:AABrowse', name: 'Office Files', email: 'files@example.com', rootNs: '4001', homeNs: '4001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:b-jobs', path: '/Jobs' },
    { tag: 'folder', id: 'id:b-lincoln', path: '/Jobs/2243 Lincoln' },
    { tag: 'folder', id: 'id:b-plans', path: '/Jobs/2243 Lincoln/Plans' },
    { tag: 'file', id: 'id:b-a101', path: '/Jobs/2243 Lincoln/Plans/A101 floor plan.pdf', size: 2_400_000, modified: '2026-11-20T10:00:00Z' },
    { tag: 'file', id: 'id:b-a102', path: '/Jobs/2243 Lincoln/Plans/A102 elevations.pdf' },
    { tag: 'file', id: 'id:b-photo', path: '/Jobs/2243 Lincoln/site photo.JPG', size: 3_000_000 },
    { tag: 'file', id: 'id:b-huge', path: '/Jobs/2243 Lincoln/drone.jpg', size: 25 * 1024 * 1024 },
    { tag: 'file', id: 'id:b-unmounted', path: '/Jobs/2243 Lincoln/elsewhere.pdf', unmounted: true },
    { tag: 'folder', id: 'id:b-big', path: '/Jobs/Big' },
    { tag: 'folder', id: 'id:b-archive', path: '/Jobs Archive' },
    { tag: 'file', id: 'id:b-secret', path: '/Jobs Archive/A101 secret.pdf' },
    { tag: 'folder', id: 'id:b-private', path: '/Private' },
    { tag: 'file', id: 'id:b-payroll', path: '/Private/payroll.jpg' },
    { tag: 'folder', id: 'id:b-cust', path: '/Customers' },
    { tag: 'file', id: 'id:b-custfile', path: '/Customers/Harper contract.pdf' },
  ],
});
for (let i = 0; i < 5000; i++) browsing.items.push({ tag: 'file', id: `id:b-big-${i}`, path: `/Jobs/Big/scan ${String(i).padStart(4, '0')}.pdf` });
{
  const nobody = await ask('member', { op: 'list', folder: '' });
  check(nobody.status === 409 && nobody.body.error === 'not_connected', `with nothing connected, browsing says so (${nobody.status} ${nobody.body.error})`);
  await connectAs('admin', browsing.account_id);
  keep();
  await ask('admin', { op: 'roots', roots: { jobs: 'id:b-jobs', customers: 'id:b-cust' } });
  const from = replies.length;

  const top = await ask('member', { op: 'list', folder: '' });
  check(top.status === 200 && top.body.folder === null && top.body.roots.map((r: any) => `${r.kind}:${r.folder.name}:${r.reachable}`).join() === 'jobs:Jobs:true,customers:Customers:true' && top.body.entries.length === 0,
    `a member browses: the top lists the chosen folders, each reachable (${top.status} ${JSON.stringify(top.body.roots ?? top.body)})`);
  const before = dbx.calls.length;
  const lincoln = await ask('member', { op: 'list', folder: 'id:b-lincoln' });
  check(lincoln.status === 200 && lincoln.body.root === 'jobs' && lincoln.body.folder.path === '/Jobs/2243 Lincoln'
    && lincoln.body.entries.map((e: any) => e.name).join() === 'Plans,drone.jpg,site photo.JPG',
  `a folder lists its folders first, then files, by name; an unmounted file (null path) is left out (${lincoln.body.entries?.map((e: any) => e.name).join(', ')})`);
  const photo = lincoln.body.entries.find((e: any) => e.id === 'id:b-photo');
  check(photo?.kind === 'file' && photo.size === 3_000_000 && photo.modified === '2026-11-01T00:00:00Z' && photo.thumbnail === true && photo.root === 'jobs'
    && lincoln.body.entries.find((e: any) => e.id === 'id:b-huge')?.thumbnail === false, 'each file has its size, Dropbox\'s modified time, and whether Dropbox makes a thumbnail (an image under 20 MB)');
  const looked = callsSince(before);
  check(looked.filter((c) => c.route === 'files/get_metadata').map((c) => JSON.parse(c.body).path).sort().join() === 'id:b-cust,id:b-jobs,id:b-lincoln'
    && JSON.parse(looked.find((c) => c.route === 'files/list_folder')!.body).path === 'id:b-lincoln',
  'the chosen folders and the folder are looked up by id in the same request, then listed by id');

  dbx.pageSize = 2000;
  const pagesBefore = dbx.calls.length;
  const big = await ask('member', { op: 'list', folder: 'id:b-big' });
  const pages = callsSince(pagesBefore).filter((c) => c.route.startsWith('files/list_folder')).length;
  check(big.status === 200 && big.body.entries.length === 5000 && new Set(big.body.entries.map((e: any) => e.id)).size === 5000 && pages === 3,
    `a folder of 5,000 entries pages through without loss (${big.body.entries?.length} entries, ${pages} pages)`);
  dbx.pageSize = 2;

  const refusals: [string, Record<string, unknown>][] = [];
  for (const id of ['id:b-payroll', 'id:b-secret', 'id:b-archive', 'id:b-unmounted', 'id:nothere']) {
    for (const op of ['file', 'link', 'list']) refusals.push([`${op} ${id}`, op === 'list' ? { op, folder: id } : { op, id }]);
  }
  const linksBefore = dbx.calls.filter((c) => c.route === 'files/get_temporary_link').length;
  const refused = await Promise.all(refusals.map(([, body]) => ask('member', body)));
  const outsideWords = refused[0].body.error_description;
  check(refused.every((r) => r.status === 404 && r.body.error === 'outside' && r.body.error_description === outsideWords),
    `a file outside every chosen folder is refused by id, as is the sibling /Jobs Archive, an unmounted file and an id that isn't there, all in the same words (${refused.map((r) => r.status).join(',')})`);
  check(dbx.calls.filter((c) => c.route === 'files/get_temporary_link').length === linksBefore, 'and no temporary link was made for any of them');
  for (const body of [{ op: 'file', id: 'id:b-jobs/../Private/payroll.jpg' }, { op: 'file', id: '/Private/payroll.jpg' }, { op: 'link', id: 'id:b-jobs/A101.pdf' }, { op: 'list', folder: '/Jobs' }, { op: 'thumbnails', ids: ['../payroll.jpg'], size: 'small' }]) {
    const r = await ask('member', body);
    check(r.status === 400 && r.body.error === 'invalid_request', `a path, or a path with ".." from an id, is refused before Dropbox is asked: ${JSON.stringify(body)}`);
  }

  const a101 = await ask('member', { op: 'file', id: 'id:b-a101' });
  check(a101.status === 200 && a101.body.entry.name === 'A101 floor plan.pdf' && a101.body.entry.size === 2_400_000 && a101.body.entry.modified === '2026-11-20T10:00:00Z' && a101.body.entry.thumbnail === false,
    'one file\'s facts by id: name, size, modified; a PDF gets no thumbnail');

  // the Jobs folder is renamed in Dropbox, and someone makes a new /Jobs with a file in it
  for (const i of browsing.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Projects');
  browsing.items.push({ tag: 'folder', id: 'id:b-newjobs', path: '/Jobs' }, { tag: 'file', id: 'id:b-imposter', path: '/Jobs/A101 floor plan.pdf' });
  const renamed = await ask('member', { op: 'file', id: 'id:b-a101' });
  check(renamed.status === 200 && renamed.body.entry.path === '/Projects/2243 Lincoln/Plans/A101 floor plan.pdf', `a file inside a renamed chosen folder is allowed, with its new path (${renamed.body.entry?.path})`);
  const imposter = await ask('member', { op: 'file', id: 'id:b-imposter' });
  check(imposter.status === 404 && imposter.body.error === 'outside', 'a file at the chosen folder\'s old path, after the folder was renamed, is refused');
  const topRenamed = await ask('member', { op: 'list', folder: '' });
  check(topRenamed.body.roots[0].folder.name === 'Projects' && topRenamed.body.roots[0].folder.path === '/Projects', 'the top shows a renamed chosen folder by its new name');

  // the Customers folder is deleted, and a folder of that name made again with a file
  browsing.items = browsing.items.filter((i) => i.id !== 'id:b-cust');
  const gone = await ask('member', { op: 'list', folder: '' });
  check(gone.status === 200 && gone.body.roots.map((r: any) => `${r.kind}:${r.reachable}`).join() === 'jobs:true,customers:false' && gone.body.roots[1].folder.name === 'Customers',
    'a deleted chosen folder shows as unreachable, by its stored name, and the other still lists');
  check((await ask('member', { op: 'file', id: 'id:b-custfile' })).status === 404, 'a file under a deleted chosen folder is refused');
  check((await ask('member', { op: 'list', folder: 'id:b-lincoln' })).status === 200, 'the reachable folder still browses');

  // search
  dbx.searchPageSize = 3;
  const searchBefore = dbx.calls.length;
  const found = await ask('member', { op: 'search', query: 'A101' });
  const searched = callsSince(searchBefore).filter((c) => c.route === 'files/search_v2').map((c) => JSON.parse(c.body));
  check(found.status === 200 && found.body.entries.map((e: any) => e.id).join() === 'id:b-a101' && !found.body.more,
    `search finds A101 inside Jobs and nothing from /Jobs Archive or the new /Jobs (${found.body.entries?.map((e: any) => e.path).join(', ')})`);
  check(searched.length === 1 && JSON.stringify(searched[0]) === JSON.stringify({ query: 'A101', options: { path: 'id:b-jobs', max_results: 100 } }), `search is scoped to each reachable chosen folder by id (${JSON.stringify(searched)})`);
  const scans = await ask('member', { op: 'search', query: 'scan 004' });
  const want = browsing.items.filter((i) => /scan \d*004/.test(i.path) || /scan 004\d/.test(i.path)).length;
  check(want > dbx.searchPageSize && scans.body.entries.length === want && callsSince(searchBefore).some((c) => c.route === 'files/search/continue_v2'), `search pages with search/continue_v2 (${scans.body.entries?.length} of ${want})`);
  stage('files/search_v2', (c) => {
    const ok = dbx.intercept;
    dbx.intercept = undefined;
    return dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: c.body }).then(async (r) => {
      dbx.intercept = ok;
      const body = await r.json() as any;
      const leak = { '.tag': 'file', id: 'id:b-payroll', name: 'payroll.jpg', path_lower: '/private/payroll.jpg', path_display: '/Private/payroll.jpg', size: 1, server_modified: '2026-11-01T00:00:00Z', client_modified: '2026-11-01T00:00:00Z', rev: '01', is_downloadable: true };
      const sibling = { ...leak, id: 'id:b-secret', name: 'A101 secret.pdf', path_lower: '/jobs archive/a101 secret.pdf', path_display: '/Jobs Archive/A101 secret.pdf' };
      body.matches.push({ metadata: { '.tag': 'metadata', metadata: leak } }, { metadata: { '.tag': 'metadata', metadata: sibling } }, { metadata: { '.tag': 'metadata', metadata: { ...leak, path_lower: null } } });
      return jsonReply(200, body);
    }) as unknown as Response;
  });
  const filtered = await ask('member', { op: 'search', query: 'A101' });
  unstage();
  check(filtered.body.entries.map((e: any) => e.id).join() === 'id:b-a101', `search results Dropbox returns from outside the chosen folders are dropped (${filtered.body.entries?.map((e: any) => e.id).join(', ')})`);
  check((await ask('member', { op: 'search', query: '   ' })).status === 400, 'an empty search is refused');

  // thumbnails
  const thumbsBefore = dbx.calls.length;
  const thumbs = await ask('member', { op: 'thumbnails', ids: ['id:b-photo', 'id:b-a101', 'id:b-huge', 'id:b-payroll', 'id:nothere'], size: 'small' });
  const batch = callsSince(thumbsBefore).find((c) => c.route === 'files/get_thumbnail_batch')!;
  check(thumbs.status === 200 && thumbs.body.thumbnails.map((t: any) => t.id).join() === 'id:b-photo' && /^\/9j\//.test(thumbs.body.thumbnails[0].jpeg),
    `thumbnails: the photo gets a JPEG; the PDF, the 25 MB image, a missing id and an image outside the chosen folders get none (${thumbs.body.thumbnails?.map((t: any) => t.id).join(', ')})`);
  check(batch.url === 'https://content.dropboxapi.com/2/files/get_thumbnail_batch' && JSON.stringify(JSON.parse(batch.body).entries[0]) === JSON.stringify({ path: 'id:b-photo', format: 'jpeg', size: 'w128h128', mode: 'bestfit' }),
    'thumbnails come from get_thumbnail_batch on the content host, by id');
  stage('files/get_thumbnail_batch', (c) => {
    const ok = dbx.intercept;
    dbx.intercept = undefined;
    return dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: c.body }).then(async (r) => {
      dbx.intercept = ok;
      const body = await r.json() as any;
      const extra = { '.tag': 'success', metadata: { ...body.entries[0].metadata, id: 'id:b-a102', name: 'A102 elevations.pdf' }, thumbnail: 'bm90IGFza2Vk' };
      return jsonReply(200, { entries: [extra, ...body.entries.reverse()] });
    }) as unknown as Response;
  });
  const shuffled = await ask('member', { op: 'thumbnails', ids: ['id:b-a101', 'id:b-photo'], size: 'small' });
  unstage();
  check(shuffled.body.thumbnails.map((t: any) => t.id).join() === 'id:b-photo' && shuffled.body.thumbnails[0].jpeg === thumbs.body.thumbnails[0].jpeg,
    'thumbnails are paired with files by id, not position: answered out of order, each lands on its own file, and one that wasn\'t asked for is dropped');
  const raw = await dbx.fetch('https://api.dropboxapi.com/2/files/get_thumbnail_batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"entries":[]}' });
  check(raw.status === 400, 'the fake serves get_thumbnail_batch only on the content host, as Dropbox does');
  const twentySix = Array.from({ length: 26 }, (_, i) => `id:b-big-${i}`);
  check((await ask('member', { op: 'thumbnails', ids: twentySix, size: 'small' })).status === 400, 'more than 25 thumbnails at once are refused');
  const large = await ask('member', { op: 'thumbnails', ids: ['id:b-photo'], size: 'large' });
  check(large.status === 200 && JSON.parse(callsSince(thumbsBefore).filter((c) => c.route === 'files/get_thumbnail_batch').at(-1)!.body).entries[0].size === 'w960h640', 'the side panel asks for a large one');

  // a temporary link
  const linkBefore = dbx.calls.length;
  const opened = await ask('member', { op: 'link', id: 'id:b-a101' });
  const linkCalls = callsSince(linkBefore).map((c) => c.route);
  check(opened.status === 200 && opened.body.url.startsWith(dbx.linkBase) && opened.body.entry.name === 'A101 floor plan.pdf' && dbx.content(opened.body.url).headers.get('content-type') === 'application/pdf',
    'Open makes a temporary link to a file inside a chosen folder, which serves the PDF');
  const made = linkCalls.indexOf('files/get_temporary_link');
  check(linkCalls.slice(0, made).join() === 'files/get_metadata,files/get_metadata,files/get_metadata' && linkCalls.slice(made + 1).join() === 'files/get_metadata,files/get_metadata',
    `the link is made only after the file and both chosen folders were looked up, and the folders are looked up again before it is passed on (${linkCalls.join(', ')})`);
  check((await ask('member', { op: 'link', id: 'id:b-plans' })).status === 404, 'a folder gets no temporary link');
  stage('files/get_temporary_link', () => jsonReply(200, { metadata: { id: 'id:b-a101', name: 'A101 floor plan.pdf', path_lower: '/private/a101 floor plan.pdf', path_display: '/Private/A101 floor plan.pdf', size: 1, server_modified: '2026-11-01T00:00:00Z' }, link: `${dbx.linkBase}moved/file` }));
  const movedOut = await ask('member', { op: 'link', id: 'id:b-a101' });
  unstage();
  check(movedOut.status === 404 && !JSON.stringify(movedOut.body).includes('moved/file'), 'a file moved out between the check and the link is refused, and the link isn\'t passed on');

  // passing trouble and a refused connection
  dbx.rateLimits = [2];
  const waitedOut = await ask('member', { op: 'list', folder: 'id:b-plans' });
  check(waitedOut.status === 200 && waits.at(-1) === 2000, 'a 429 with Retry-After while browsing is waited out once, and the list arrives');
  dbx.rateLimits = [30];
  const limited = await ask('member', { op: 'list', folder: 'id:b-plans' });
  check(limited.status === 502 && /Try again in 30 seconds/.test(limited.body.error_description), `a long one is reported in plain words (${limited.body.error_description})`);
  dbx.rateLimits = [];

  const otherCompany = await ask('other', { op: 'list', folder: 'id:b-plans' });
  check(otherCompany.status === 409 && otherCompany.body.error === 'not_connected', 'another company sees none of it');
  check(replies.slice(from).every((r) => !r.includes('/Private/') && !r.includes('payroll') && !r.includes('Jobs Archive')), 'no reply while browsing names anything outside the chosen folders');

  dbx.unlink(browsing.account_id);
  const status = await ask('member', { op: 'status' });
  const revoked = await ask('member', { op: 'list', folder: '' });
  check(status.body.problem?.fix === 'reconnect' && revoked.status === 409 && revoked.body.error === 'dropbox_auth' && !revoked.body.roots && !revoked.body.entries,
    `a revoked connection: status says to connect again, and browsing lists nothing (${revoked.status} ${revoked.body.error})`);
  await ask('admin', { op: 'disconnect' });
}

// ---------- Hardening: what reaches Dropbox, races within a request, the throttle ----------
const race = dbx.add({
  account_id: 'dbid:AARace', name: 'Race Files', email: 'race@example.com', rootNs: '5001', homeNs: '5001', homePath: '',
  items: [],
});
const raceWorld = () => [
  { tag: 'folder' as const, id: 'id:r-jobs', path: '/Jobs' },
  { tag: 'file' as const, id: 'id:r-plan', path: '/Jobs/plan.jpg' },
  ...Array.from({ length: 25 }, (_, i) => ({ tag: 'file' as const, id: `id:r-img-${i}`, path: `/Jobs/img ${i}.jpg` })),
  { tag: 'folder' as const, id: 'id:r-private', path: '/Private' },
  { tag: 'file' as const, id: 'id:r-pay', path: '/Private/payroll.jpg' },
];
race.items = raceWorld();
/** Someone renames the chosen /Jobs, makes a new /Jobs, and moves `id` into it. */
function swapJobs(id: string) {
  for (const i of race.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Projects');
  race.items.push({ tag: 'folder', id: 'id:r-newjobs', path: '/Jobs' });
  const moved = race.items.find((i) => i.id === id)!;
  moved.path = `/Jobs/${moved.path.split('/').pop()}`;
}
/** Dropbox's own answer to a call, past any staging. */
const passThrough = (c: FakeCall) => {
  const staged = dbx.intercept;
  dbx.intercept = undefined;
  const reply = dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: c.body });
  dbx.intercept = staged;
  return reply;
};
{
  await connectAs('admin', race.account_id);
  keep();
  await ask('admin', { op: 'roots', roots: { jobs: 'id:r-jobs' } });
  const from = replies.length;

  // 1. thumbnails: only ids inside the chosen folders are sent to Dropbox to be made
  let n = dbx.calls.length;
  const mixed = await ask('member', { op: 'thumbnails', ids: ['id:r-plan', 'id:r-pay', 'id:r-nothere'], size: 'small' });
  const sent = callsSince(n).filter((c) => c.route === 'files/get_thumbnail_batch').flatMap((c) => JSON.parse(c.body).entries.map((e: any) => e.path));
  check(mixed.status === 200 && mixed.body.thumbnails.map((t: any) => t.id).join() === 'id:r-plan' && sent.join() === 'id:r-plan',
    `thumbnails: an image outside the chosen folders and a missing id are never sent to get_thumbnail_batch (sent ${sent.join(', ')})`);
  n = dbx.calls.length;
  const none = await ask('member', { op: 'thumbnails', ids: ['id:r-pay', 'id:r-nothere'], size: 'small' });
  check(none.status === 200 && none.body.thumbnails.length === 0 && !callsSince(n).some((c) => c.route === 'files/get_thumbnail_batch'),
    'thumbnails: with nothing inside, Dropbox is not asked to make any');
  n = dbx.calls.length;
  const twentyFive = await ask('member', { op: 'thumbnails', ids: Array.from({ length: 25 }, (_, i) => `id:r-img-${i}`), size: 'small' });
  const routes = callsSince(n).map((c) => c.route);
  const count = (r: string) => routes.filter((x) => x === r).length;
  console.log(`  thumbnails of 25 ids never listed (cold), one chosen folder: ${routes.length} Dropbox calls (${count('files/get_metadata')} get_metadata, ${count('files/get_thumbnail_batch')} get_thumbnail_batch)`);
  check(twentyFive.body.thumbnails?.length === 25 && count('files/get_thumbnail_batch') === 1 && count('files/get_metadata') === 26,
    'thumbnails of 25 ids never listed: each id and the chosen folder looked up once, then one batch');

  // the normal case: ids the member was just shown go straight to the batch
  await ask('member', { op: 'list', folder: 'id:r-jobs' });
  n = dbx.calls.length;
  const listed = await ask('member', { op: 'thumbnails', ids: Array.from({ length: 25 }, (_, i) => `id:r-img-${i}`), size: 'small' });
  const warm = callsSince(n).map((c) => c.route);
  console.log(`  thumbnails of 25 ids just listed, one chosen folder: ${warm.length} Dropbox calls (${warm.join(', ')})`);
  check(listed.body.thumbnails?.length === 25 && warm.join() === 'files/get_metadata,files/get_thumbnail_batch' && JSON.parse(callsSince(n)[0].body).path === 'id:r-jobs',
    'thumbnails of 25 ids just listed cost 2 Dropbox calls: the chosen folder once, the batch once');
  stage('files/search_v2', (c) => passThrough(c).then(async (r) => {
    const body = await r.json() as any;
    body.matches.push({ metadata: { '.tag': 'metadata', metadata: { '.tag': 'file', id: 'id:r-pay', name: 'payroll.jpg', path_lower: '/private/payroll.jpg', path_display: '/Private/payroll.jpg', size: 1, server_modified: '2026-11-01T00:00:00Z' } } });
    return jsonReply(200, body);
  }) as unknown as Response);
  const leaky = await ask('member', { op: 'search', query: 'img' });
  unstage();
  n = dbx.calls.length;
  await ask('member', { op: 'thumbnails', ids: ['id:r-pay'], size: 'small' });
  const afterLeak = callsSince(n);
  check(leaky.body.entries.length > 0 && !leaky.body.entries.some((e: any) => e.id === 'id:r-pay') && !afterLeak.some((c) => c.route === 'files/get_thumbnail_batch')
    && afterLeak.some((c) => c.route === 'files/get_metadata' && JSON.parse(c.body).path === 'id:r-pay'),
    'an outside id Dropbox returned in search is not remembered: thumbnails looks it up, and never sends it to the batch');
  race.items.find((i) => i.id === 'id:r-plan')!.path = '/Private/plan.jpg';
  n = dbx.calls.length;
  const movedOut = await ask('member', { op: 'thumbnails', ids: ['id:r-plan'], size: 'small' });
  const movedSent = callsSince(n).filter((c) => c.route === 'files/get_thumbnail_batch').flatMap((c) => JSON.parse(c.body).entries.map((e: any) => e.path));
  check(movedSent.join() === 'id:r-plan' && movedOut.status === 200 && movedOut.body.thumbnails.length === 0,
    'a file listed, then moved out, then asked for: sent as remembered, but its thumbnail is dropped by the check against the chosen folders');
  race.items = raceWorld();
  await connectAs('other', race.account_id);
  keep();
  await ask('other', { op: 'roots', roots: { jobs: 'id:r-jobs' } });
  n = dbx.calls.length;
  const otherThumb = await ask('other', { op: 'thumbnails', ids: ['id:r-img-0'], size: 'small' });
  check(otherThumb.body.thumbnails?.length === 1 && callsSince(n).some((c) => c.route === 'files/get_metadata' && JSON.parse(c.body).path === 'id:r-img-0'),
    'what one company was shown vouches for nothing in another: its first thumbnails look each id up');
  await ask('other', { op: 'disconnect' });
  {
    let t = 0;
    const mem = new Remembered(3, 1000, () => t);
    mem.add('c1', ['a', 'b', 'c', 'd', 'e']);
    const kept = ['a', 'b', 'c', 'd', 'e'].filter((id) => mem.has('c1', id)).join();
    mem.add('c1', ['c', 'f']);
    const after = ['c', 'd', 'e', 'f'].filter((id) => mem.has('c1', id)).join();
    t = 1000;
    check(kept === 'c,d,e' && after === 'c,e,f' && mem.size === 3 && !mem.has('c2', 'c') && !mem.has('c1', 'f'),
      `remembered ids stay bounded (oldest dropped, ${kept} then ${after}), are per connection, and expire`);
  }

  // 2. a chosen folder swapped for a look-alike between the lookups of one request
  const stageSwap = (id: string) => {
    let first = true;
    let swapped!: () => void;
    const done = new Promise<void>((r) => (swapped = r));
    dbx.intercept = (c) => {
      if (c.route !== 'files/get_metadata') return undefined;
      if (!first) return done.then(() => passThrough(c)) as unknown as Response;
      first = false;
      return passThrough(c).then((r) => {
        swapJobs(id);
        swapped();
        return r;
      }) as unknown as Response;
    };
  };
  for (const op of ['file', 'link', 'list'] as const) {
    race.items = raceWorld();
    stageSwap(op === 'list' ? 'id:r-private' : 'id:r-pay');
    const r = await ask('member', op === 'list' ? { op, folder: 'id:r-private' } : { op, id: 'id:r-pay' });
    unstage();
    check(r.status === 404 && r.body.error === 'outside', `${op}: a private item moved into a new folder named like the chosen one, after the first lookup of the request, is refused (${r.status})`);
  }
  race.items = raceWorld();
  dbx.intercept = (c) => {
    if (c.route !== 'files/get_temporary_link') return undefined;
    swapJobs('id:r-plan');
    return passThrough(c);
  };
  const late = await ask('member', { op: 'link', id: 'id:r-plan' });
  unstage();
  check(late.status === 404 && !JSON.stringify(late.body).includes(dbx.linkBase), `link: a file moved out to a look-alike of the chosen folder while its link was made is refused, as the chosen folder is looked up again (${late.status})`);
  race.items = raceWorld();

  // 4. one person's requests are limited; others' and admin operations are not
  let ok = 0;
  n = dbx.calls.length;
  for (let i = 0; i < 60; i++) if ((await ask('member', { op: 'file', id: 'id:r-plan' }, { throttled: true })).status === 200) ok++;
  const callsBefore = dbx.calls.length;
  const limited = await ask('member', { op: 'thumbnails', ids: ['id:r-plan'], size: 'small' }, { throttled: true });
  check(ok === 60 && limited.status === 429 && limited.body.error === 'too_many_requests' && limited.headers.get('retry-after') === '2' && /Try again in 2 seconds/.test(limited.body.error_description)
    && dbx.calls.length === callsBefore, `a member is allowed 60 requests at once, then gets 429 with Retry-After, in BuildTrack's words, without Dropbox being asked (${ok}, ${limited.status} ${limited.headers.get('retry-after')} ${limited.body.error_description})`);
  check((await ask('member', { op: 'search', query: 'plan' }, { throttled: true })).status === 429, 'search is limited the same way');
  check((await ask('admin', { op: 'file', id: 'id:r-plan' }, { throttled: true })).status === 200, 'another person in the company is not held back by that');
  clock += 2000;
  check((await ask('member', { op: 'file', id: 'id:r-plan' }, { throttled: true })).status === 200, 'after Retry-After, one more request goes through');
  for (let i = 0; i < 70; i++) await ask('admin', { op: 'file', id: 'id:r-plan' }, { throttled: true });
  check((await ask('admin', { op: 'file', id: 'id:r-plan' }, { throttled: true })).status === 429, 'an admin who browsed too much is limited too');
  check(replies.slice(from).every((r) => !/private|payroll/i.test(r)), 'no reply in these names anything outside the chosen folders');
  const off = await ask('admin', { op: 'disconnect' }, { throttled: true });
  check(off.status === 200 && off.body.connection === null, 'and can still disconnect');
}

// ---------- 5. A build in --mode dropbox has no development switch ----------
{
  const built = await viteBuild({ mode: 'dropbox', logLevel: 'silent', build: { write: false } }) as Rollup.RollupOutput;
  const code = built.output.map((o) => (o.type === 'chunk' ? o.code : '')).join('\n');
  check(code.length > 100_000 && !code.includes('/__dev/dropbox'), `vite build --mode dropbox leaves out the browser's switch to the development Dropbox (${code.length} bytes of JavaScript)`);
}

// ---------- Nothing secret leaves ----------
{
  const secrets = [...dbx.issued(), dbx.secret, KEY1, KEY2, ...sealedSeen];
  const leaked = secrets.filter((s) => replies.some((r) => r.includes(s)) || logs.some((l) => l.includes(s)));
  check(secrets.length > 10 && !leaked.length, `no reply from /api/files and no log line contains a Dropbox token, the app secret, a key or a stored value (${replies.length} replies, ${logs.length} log lines, ${secrets.length} secrets)`);
  check(!dbx.deleteCalls.length, 'nothing asked Dropbox to delete');
}

// ---------- The bundle names no delete route ----------
{
  const out = await build({ entryPoints: ['src/files-server/http.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', write: false, logLevel: 'silent', resolveExtensions: ['.ts', '.mjs', '.js', '.json'], plugins: loaders });
  const text = out.outputFiles[0].text;
  check(['files/delete_v2', 'files/delete_batch', 'files/permanently_delete', 'file_requests/delete', '"files/" + "delete_v2"'].every((r) => DROPBOX_DELETE.test(r)), 'the delete check recognises Dropbox\'s delete routes');
  check(text.includes('files/list_folder') && !DROPBOX_DELETE.test(text), 'api/_files.mjs names no Dropbox delete endpoint');
}

// ---------- api/dropbox/callback.js ----------
{
  const to = new URL(onward('https://app.buildtrack.run/api/dropbox/callback?code=C1&state=S1&next=https://evil.example/x&redirect=//evil.example&redirect_uri=https://evil.example&error_description=hi'));
  check(to.origin === 'https://app.buildtrack.run' && to.pathname === '/files/connected' && [...to.searchParams.keys()].join() === 'code,state', 'the callback passes on only code and state, to this app\'s own /files/connected, ignoring next and redirect');
  const denied = new URL(onward('http://localhost:5173/api/dropbox/callback?error=access_denied&state=S1'));
  check(denied.origin === 'http://localhost:5173' && denied.searchParams.get('error') === 'access_denied' && denied.searchParams.get('state') === 'S1', 'a refusal at Dropbox passes on its error');
  const res: Response = callbackGET(new Request('https://app.buildtrack.run/api/dropbox/callback?code=C1&state=S1'));
  check(res.status === 302 && res.headers.get('location') === 'https://app.buildtrack.run/files/connected?code=C1&state=S1' && !res.headers.get('set-cookie'), 'the function answers with a redirect and sets no cookie');
}

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
