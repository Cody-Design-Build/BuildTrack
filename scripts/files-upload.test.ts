// Uploading to Dropbox and making folders through the Files service (/api/files, src/files-server/
// upload.ts), end to end: the real handleFilesRequest on scripts/fake-supabase.ts and
// scripts/fake-dropbox.ts. The "browser" here does what src/plugins/files/transfer.ts does: hash
// the file as Dropbox does, ask for an upload, POST the bytes to the temporary upload link (files
// up to UPLOAD_DIRECT_MAX) or send 4 MiB chunks through /api/files, then ask for the saved file.
// Run with `node scripts/agent-test.mjs scripts/files-upload.test.ts` (part of `npm run test:agent`).
import { createHash, randomBytes } from 'node:crypto';
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import { CHUNK_HEADER, UPLOAD_CHUNK, UPLOAD_DIRECT_MAX, type ChunkArg } from '../src/files-server/api';
import { CHUNK_BURST, CHUNK_PER_SECOND, LINK_SECONDS } from '../src/files-server/upload';
import { BURST, Throttle } from '../src/files-server/throttle';
import { nameProblem, childPath, PATH_MAX } from '../src/files-server/names';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox, fakeContentHash, type FakeCall } from './fake-dropbox';
import { onward } from '../api/dropbox/callback.js';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};
const logs: string[] = [];
console.error = (...a: unknown[]) => void logs.push(format(...a));

// ---------- One company, one connected personal Dropbox ----------
const A = 'company-a', B = 'company-b';
const sb: FakeSupabase = new FakeSupabase((fn, a) =>
  fn === 'company_team' ? [...sb.roles].filter(([k]) => k.startsWith(`${a?.company}:`)).map(([k, role]) => ({ user_id: k.split(':')[1], email: `${k.split(':')[1]}@example.com`, role, since: '2026-11-01', pending: false, expires_at: null })) : null);
const members: Record<string, { company: string; role: 'owner' | 'admin' | 'member' }> = { admin: { company: A, role: 'admin' }, member: { company: A, role: 'member' }, other: { company: B, role: 'owner' } };
for (const [who, m] of Object.entries(members)) sb.roles.set(`${m.company}:u-${who}`, m.role);
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  const m = members[who];
  sb.by = m ? `u-${who}` : null;
  sb.companies = m ? [{ id: m.company, name: m.company, created_at: '2026-11-01' }] : [];
  return { sb: sb.client, claims: m ? { sub: `u-${who}`, email: `u-${who}@example.com` } : undefined };
};

const dbx = new FakeDropbox();
dbx.pageSize = 500;
const office = dbx.add({
  account_id: 'dbid:AAUpload', name: 'Office Files', email: 'files@example.com', rootNs: '5001', homeNs: '5001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:jobs', path: '/Jobs' },
    { tag: 'folder', id: 'id:lincoln', path: '/Jobs/2243 Lincoln' },
    { tag: 'folder', id: 'id:plans', path: '/Jobs/2243 Lincoln/Plans' },
    { tag: 'folder', id: 'id:photos', path: '/Jobs/2243 Lincoln/Photos' },
    { tag: 'file', id: 'id:a101', path: '/Jobs/2243 Lincoln/Plans/A101.pdf', size: 10, hash: 'f'.repeat(64) },
    { tag: 'folder', id: 'id:archive', path: '/Jobs Archive' },
    { tag: 'folder', id: 'id:private', path: '/Private' },
    { tag: 'folder', id: 'id:vendors', path: '/Vendors' },
    { tag: 'folder', id: 'id:acme', path: '/Vendors/Acme' },
    { tag: 'file', id: 'id:payroll', path: '/Private/payroll.pdf' },
  ],
});

const env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
let clock = Date.parse('2026-11-29T12:00:00Z');
dbx.now = () => clock;
const waits: number[] = [];
const replies: { op: string; text: string }[] = [];
/** Every request to /api/files: its body's bytes and its whole size (body, header names and values). */
const sizes: { body: number; total: number }[] = [];
// the per-person allowances as production has them (each test run starts them afresh); the clock
// moves 2 seconds a request, so the flow below never meets them until the throttle checks stop it
const deps = { signIn, fetch: dbx.fetch, now: () => clock, sleep: async (ms: number) => void waits.push(ms), throttle: new Throttle(), chunkThrottle: new Throttle(CHUNK_BURST, CHUNK_PER_SECOND) };
let tick = 2000;

async function send(who: string, init: { headers: Record<string, string>; body: string | Uint8Array }, op: string) {
  const headers = { authorization: `Bearer tok-${who}`, ...init.headers };
  const body = typeof init.body === 'string' ? new TextEncoder().encode(init.body) : init.body;
  clock += tick;
  sizes.push({ body: body.length, total: body.length + Object.entries(headers).reduce((n, [k, v]) => n + k.length + v.length + 4, 0) });
  const res = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers, body: body as Uint8Array<ArrayBuffer> }), env, deps);
  const text = await res.text();
  replies.push({ op, text });
  return { status: res.status, headers: res.headers, body: JSON.parse(text) as any };
}
const ask = (who: string, body: Record<string, unknown>) => send(who, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, String(body.op));
const chunk = (who: string, arg: ChunkArg | Record<string, unknown>, bytes: Uint8Array) =>
  send(who, { headers: { 'content-type': 'application/octet-stream', [CHUNK_HEADER]: JSON.stringify(arg) }, body: bytes }, 'chunk');

/** Dropbox answers `answer` instead, for the next `times` calls to `route`. */
function stage(route: string, answer: (c: FakeCall) => Response, times = 1) {
  let left = times;
  dbx.intercept = (c) => (c.route === route && left-- > 0 ? answer(c) : undefined);
}
const unstage = () => (dbx.intercept = undefined);
const callsSince = (n: number) => dbx.calls.slice(n);
const itemsAt = (prefix: string) => office.items.filter((i) => i.path.toLowerCase().startsWith(prefix.toLowerCase()));

/** Deterministic bytes, so a 200 MB file costs no randomness. */
function bytesOf(size: number, seed: number) {
  const out = new Uint8Array(size);
  let x = seed * 2654435761 >>> 0;
  for (let i = 0; i < size; i += 4) {
    x = (x * 1664525 + 1013904223) >>> 0;
    out[i] = x & 255; out[i + 1] = (x >> 8) & 255; out[i + 2] = (x >> 16) & 255; out[i + 3] = x >>> 24;
  }
  return out;
}
/** Dropbox's content hash, as the browser computes it (transfer.ts does the same with crypto.subtle). */
function hashOf(bytes: Uint8Array) {
  const all = createHash('sha256');
  for (let at = 0; at < bytes.length; at += UPLOAD_CHUNK) all.update(createHash('sha256').update(bytes.subarray(at, at + UPLOAD_CHUNK)).digest());
  return all.digest('hex');
}

/** What the browser does, step by step; `retries` is how many times a failed chunk is sent again (transfer.ts: once). */
async function upload(who: string, folder: string, name: string, bytes: Uint8Array, opts: { retries?: number } = {}) {
  const hash = hashOf(bytes);
  const start = await ask(who, { op: 'upload', folder, name, size: bytes.length });
  if (start.status !== 200) return { start };
  if (start.body.via === 'link') {
    const posted = await dbx.fetch(start.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes as Uint8Array<ArrayBuffer> });
    const answer = await posted.json() as Record<string, string>;
    if (!posted.ok || answer['content-hash'] !== hash) return { start, posted, answer };
    return { start, posted, answer, done: await ask(who, { op: 'uploaded', folder, name, hash }) };
  }
  const session = start.body.session as string;
  let offset = 0;
  const chunks: { status: number; body: any }[] = [];
  while (offset < bytes.length || offset === 0) {
    const part = bytes.subarray(offset, offset + UPLOAD_CHUNK);
    const close = offset + part.length >= bytes.length;
    let sent = await chunk(who, { session, offset, hash: fakeContentHash(part), close }, part);
    for (let left = opts.retries ?? 1; sent.status !== 200 && left > 0; left--) sent = await chunk(who, { session, offset, hash: fakeContentHash(part), close }, part);
    chunks.push(sent);
    if (sent.status !== 200) return { start, chunks, failedAt: offset };
    offset = sent.body.offset;
    if (close) break;
  }
  return { start, chunks, done: await ask(who, { op: 'commit', folder, name, size: bytes.length, session, hash }) };
}

// ---------- Names ----------
{
  const refused = ['bidi \u202Efdp.exe', 'iso\u2066late', 'iso\u2069end', 'lre\u202A', 'c1\u0085x', 'c1\u009Fx', 'ls\u2028x', 'ps\u2029x', 'lone \uD800 high', 'lone \uDC00 low', '', '   ', 'a/b', 'a\\b', '..', '.', 'tab\there', 'line\nbreak', 'nul\u0000', 'del\u007f', ' leading', 'trailing ', 'trailing.', 'desktop.ini', 'Thumbs.db', '.DS_Store', '.dropbox', '~$plan.docx', '.~lock.xlsx', 'x'.repeat(PATH_MAX + 1)];
  const bad = refused.filter((n) => !nameProblem(n));
  check(!bad.length, `names Dropbox can't take are refused, each with a reason (${bad.map((n) => JSON.stringify(n)).join(', ') || 'all refused'})`);
  const fine = ['look\u2215alike slash.pdf', 'one\u2024dot.pdf', 'full\uFF0Fwidth.pdf', 'A101 Floor plan.pdf', 'Planos – ñ.pdf', '2243 Lincoln: rev 2.pdf', '.gitignore', 'photo (1).jpg', '图纸.pdf', '🏗️ site.jpg'];
  check(fine.every((n) => !nameProblem(n)), 'ordinary names, accents, other scripts and emoji are taken as typed');
  const long = childPath(`/${'f'.repeat(250)}`, 'plan.pdf');
  check('problem' in long && /259/.test(long.problem), 'a folder path plus a name over 259 characters is refused');
  check(JSON.stringify(childPath('/Jobs/2243 Lincoln', 'A101.pdf')) === JSON.stringify({ path: '/Jobs/2243 Lincoln/A101.pdf' }), 'the path is the folder\'s path, a slash and the name');
}

// ---------- Connect, as an admin; everything after is a member ----------
{
  const start = await ask('admin', { op: 'start' });
  const back = dbx.authorize(start.body.url, office.account_id);
  if (!('redirect' in back)) throw new Error(back.error);
  const page = new URL(onward(back.redirect));
  await ask('admin', { op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  const roots = await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs' } });
  check(roots.status === 200 && roots.body.connection.roots.jobs.id === 'id:jobs', 'connected, with Jobs chosen');
}

// ---------- A 5 MB file goes straight to Dropbox ----------
const five = bytesOf(5_000_000, 1);
let firstId = '';
{
  const before = dbx.calls.length;
  const r = await upload('member', 'id:plans', 'Floor plan.pdf', five);
  const calls = callsSince(before);
  const routes = calls.map((c) => c.route);
  check(r.start.status === 200 && r.start.body.via === 'link' && r.start.body.url.startsWith(dbx.uploadBase) && r.start.body.path === '/Jobs/2243 Lincoln/Plans/Floor plan.pdf',
    `a member's 5 MB upload gets a one-use link on Dropbox's upload host, for the path the server built (${JSON.stringify({ ...r.start.body, url: r.start.body.url?.slice(0, 40) })})`);
  const made = calls.find((c) => c.route === 'files/get_temporary_upload_link')!;
  check(JSON.stringify(JSON.parse(made.body)) === JSON.stringify({ commit_info: { path: '/Jobs/2243 Lincoln/Plans/Floor plan.pdf', mode: 'add', autorename: true }, duration: LINK_SECONDS }),
    `the link's CommitInfo is fixed by the server: path, mode add, autorename (${made.body})`);
  check(routes.slice(0, routes.indexOf('files/get_temporary_upload_link')).filter((x) => x === 'files/get_metadata').length === 2,
    `the folder and the chosen folder were looked up by id before the link was made (${routes.join(', ')})`);
  check(!calls.some((c) => c.url.includes('api.dropboxapi.com') && c.bytes > 1000), 'the server sent Dropbox no file bytes on this path');
  check(r.posted?.status === 200 && r.answer?.['content-hash'] === hashOf(five), 'the browser\'s POST to the link answers with the content hash of what it sent');
  const d = r.done!;
  check(d.status === 200 && d.body.entry.name === 'Floor plan.pdf' && d.body.entry.size === 5_000_000 && d.body.entry.root === 'jobs' && d.body.renamed === false && d.body.hash === hashOf(five),
    `the server finds the saved file by the path it fixed: same name, size and content hash (${JSON.stringify(d.body)})`);
  firstId = d.body.entry.id;
  check(itemsAt('/Jobs/2243 Lincoln/Plans/Floor plan').length === 1, 'and Dropbox holds one file there');
  check(sizes.every((s) => s.total < 4_500_000), 'no request to /api/files carried the file');

  const again = await dbx.fetch(r.start.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: five as Uint8Array<ArrayBuffer> });
  check(again.status === 410 && again.headers.get('access-control-allow-origin') === '*', 'a used link answers 410, and still allows any origin');
}

// ---------- The same name again ----------
{
  const other = bytesOf(5_000_000, 2);
  const r = await upload('member', 'id:plans', 'Floor plan.pdf', other);
  check(r.done?.status === 200 && r.done.body.renamed === true && r.done.body.entry.name === 'Floor plan (1).pdf' && r.done.body.hash === hashOf(other) && r.done.body.entry.id !== firstId,
    `different contents under a name that exists: Dropbox's own numbered name, found by its hash, and the reply says so (${r.done?.body.entry?.name})`);
  const first = office.items.find((i) => i.id === firstId)!;
  check(first.hash === hashOf(five) && first.path === '/Jobs/2243 Lincoln/Plans/Floor plan.pdf', 'the file already there is untouched');
  const same = await upload('member', 'id:plans', 'Floor plan.pdf', five);
  check(same.done?.status === 200 && same.done.body.entry.id === firstId && same.done.body.renamed === false && itemsAt('/Jobs/2243 Lincoln/Plans/Floor plan').length === 2,
    'identical contents under the same name: Dropbox keeps the one there (mode add writes nothing), and no third file appears');
  const missing = await ask('member', { op: 'uploaded', folder: 'id:plans', name: 'Floor plan.pdf', hash: 'a'.repeat(64) });
  check(missing.status === 404 && missing.body.error === 'not_found_after_upload', 'asked for a hash no file there has, the server says it can\'t find it rather than returning another file');
}

// ---------- The link itself ----------
{
  const s = await ask('member', { op: 'upload', folder: 'id:photos', name: 'site.jpg', size: 10 });
  const pre = await dbx.fetch(s.body.url, { method: 'OPTIONS', headers: { origin: 'https://app.buildtrack.run', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  check(pre.status === 200 && pre.headers.get('access-control-allow-origin') === '*' && /POST/.test(pre.headers.get('access-control-allow-methods') ?? ''), 'the link answers a browser\'s preflight from any origin');
  const wrongType = await dbx.fetch(s.body.url, { method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'x' });
  check(wrongType.status === 400, 'a POST that isn\'t application/octet-stream or text/plain is refused (400), as documented');
  clock += (LINK_SECONDS + 1) * 1000;
  const late = await dbx.fetch(s.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'late' });
  check(late.status === 410 && !itemsAt('/Jobs/2243 Lincoln/Photos/site').length, `a link used after ${LINK_SECONDS} seconds is gone (410) and nothing is written`);
}

// ---------- A 200 MB file goes through /api/files in 4 MiB chunks ----------
const big = bytesOf(200_000_000, 3);
{
  check(big.length > UPLOAD_DIRECT_MAX, 'the 200 MB file is over the direct limit');
  const before = dbx.calls.length;
  const from = sizes.length;
  const started = performance.now();
  const r = await upload('member', 'id:plans', 'Planos – ñ.pdf', big);
  const ms = Math.round(performance.now() - started);
  const calls = callsSince(before);
  const appends = calls.filter((c) => c.route === 'files/upload_session/append_v2');
  check(r.start.status === 200 && r.start.body.via === 'session' && !calls.some((c) => c.route === 'files/get_temporary_upload_link'), 'over the direct limit, the server starts an upload session instead of making a link');
  check(appends.length === Math.ceil(big.length / UPLOAD_CHUNK) && appends.every((c) => c.bytes <= UPLOAD_CHUNK) && appends.slice(0, -1).every((c) => c.bytes === UPLOAD_CHUNK),
    `${appends.length} appends of 4,194,304 bytes (the last ${appends.at(-1)?.bytes}), each relayed to Dropbox's content host`);
  const finish = calls.find((c) => c.route === 'files/upload_session/finish')!;
  const arg = JSON.parse(finish.headers['dropbox-api-arg']);
  check(/\\u2013/.test(finish.headers['dropbox-api-arg']) && arg.commit.path === '/Jobs/2243 Lincoln/Plans/Planos – ñ.pdf' && arg.commit.mode === 'add' && arg.commit.autorename === true && arg.cursor.offset === big.length,
    `finish commits by the path the server built, with the name's non-ASCII escaped in Dropbox-API-Arg (${finish.headers['dropbox-api-arg'].slice(0, 120)})`);
  check(r.done?.status === 200 && r.done.body.entry.size === 200_000_000 && r.done.body.hash === hashOf(big) && r.done.body.entry.name === 'Planos – ñ.pdf',
    `the saved file has the same size and content hash as the 200 MB the browser sent (${r.done?.body.entry?.size} bytes, ${ms} ms)`);
  const ours = sizes.slice(from);
  const largest = Math.max(...ours.map((s) => s.total));
  check(largest < 4_500_000 && Math.max(...ours.map((s) => s.body)) === UPLOAD_CHUNK, `every request to /api/files was under 4.5 MB: the largest was ${largest} bytes with headers (a body of ${UPLOAD_CHUNK}), over ${ours.length} requests`);
  console.log(`  measured: 200 MB through the fake in ${ms} ms; ${ours.length} requests to /api/files; largest ${largest} bytes`);
}

// ---------- Chunks: retried once, and a lost answer ----------
{
  const file = bytesOf(UPLOAD_DIRECT_MAX + 3 * UPLOAD_CHUNK + 5, 4);
  stage('files/upload_session/append_v2', () => new Response('upstream trouble', { status: 503 }), 1);
  const once = await upload('member', 'id:photos', 'retried.bin', file);
  unstage();
  check(once.done?.status === 200 && once.done.body.hash === hashOf(file), 'a chunk Dropbox fails once is sent again, and the upload completes');

  // the append reaches Dropbox but its answer is lost: the second send is told the session already has it
  let lost = 1;
  dbx.intercept = (c, bytes) => {
    if (c.route !== 'files/upload_session/append_v2' || lost-- <= 0) return undefined;
    dbx.intercept = undefined;
    return dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: bytes as Uint8Array<ArrayBuffer> }).then(() => new Response('', { status: 504 })) as unknown as Response;
  };
  const lostFile = bytesOf(UPLOAD_DIRECT_MAX + UPLOAD_CHUNK + 9, 5);
  const r = await upload('member', 'id:photos', 'lost answer.bin', lostFile);
  unstage();
  check(r.done?.status === 200 && r.done.body.hash === hashOf(lostFile) && r.done.body.entry.size === lostFile.length,
    'a chunk whose answer was lost is sent again; Dropbox says it already has those bytes (incorrect_offset at the chunk\'s end) and the upload goes on, nothing doubled');

  const sessionsBefore = dbx.openSessions();
  const photosBefore = itemsAt('/Jobs/2243 Lincoln/Photos').length;
  stage('files/upload_session/append_v2', () => new Response('upstream trouble', { status: 503 }), 2);
  const twice = await upload('member', 'id:photos', 'failed.bin', file);
  unstage();
  check(twice.failedAt === 0 && twice.chunks?.[0].status === 502 && /can't be reached/i.test(twice.chunks[0].body.error_description) && !twice.done,
    `a chunk that fails twice ends the upload with a plain sentence (${twice.chunks?.[0].body.error_description})`);
  check(itemsAt('/Jobs/2243 Lincoln/Photos').length === photosBefore && dbx.openSessions() === sessionsBefore + 1,
    'nothing is written to the folder: the unfinished session is only left for Dropbox to let go');

  const s = await ask('member', { op: 'upload', folder: 'id:photos', name: 'bad.bin', size: UPLOAD_DIRECT_MAX + 1 });
  const part = bytesOf(UPLOAD_CHUNK, 6);
  const appendsBefore = dbx.calls.filter((c) => c.route === 'files/upload_session/append_v2').length;
  const changed = await chunk('member', { session: s.body.session, offset: 0, hash: fakeContentHash(bytesOf(UPLOAD_CHUNK, 7)), close: false }, part);
  check(changed.status === 400 && changed.body.error === 'chunk_changed', 'a chunk whose bytes don\'t match its hash is refused before Dropbox is asked');
  const tooBig = await chunk('member', { session: s.body.session, offset: 0, hash: fakeContentHash(part), close: true }, bytesOf(UPLOAD_CHUNK + 1, 8));
  check(tooBig.status === 413, 'a chunk over 4 MiB is refused (413)');
  const short = await chunk('member', { session: s.body.session, offset: 0, hash: fakeContentHash(part.subarray(1)), close: false }, part.subarray(1));
  const odd = await chunk('member', { session: s.body.session, offset: 7, hash: fakeContentHash(part), close: false }, part);
  const asJson = await ask('member', { op: 'chunk', session: s.body.session, offset: 0, hash: fakeContentHash(part), close: true });
  check(short.status === 400 && odd.status === 400 && asJson.status === 400, 'a chunk that isn\'t 4 MiB (except the last), an offset off the 4 MiB grid, and a chunk sent as JSON are refused');
  check(dbx.calls.filter((c) => c.route === 'files/upload_session/append_v2').length === appendsBefore, 'and none of them reached Dropbox');
  const wrongOffset = await chunk('member', { session: s.body.session, offset: UPLOAD_CHUNK, hash: fakeContentHash(part), close: false }, part);
  check(wrongOffset.status === 502 && wrongOffset.body.error === 'dropbox_refused', 'a chunk ahead of what Dropbox has is refused by Dropbox, and reported');
}

// ---------- Confinement ----------
{
  const writes = () => dbx.calls.filter((c) => /get_temporary_upload_link|upload_session|create_folder/.test(c.route)).length;
  const before = writes();
  const outside = await Promise.all(['id:private', 'id:archive', 'id:payroll', 'id:a101', 'id:nothere'].map((folder) => ask('member', { op: 'upload', folder, name: 'x.pdf', size: 10 })));
  check(outside.every((r) => r.status === 404 && r.body.error === 'outside'), `a folder outside the chosen ones (and the sibling /Jobs Archive), a file, and an id that isn't there are refused (${outside.map((r) => r.status).join(',')})`);
  const bigOutside = await ask('member', { op: 'upload', folder: 'id:private', name: 'x.bin', size: UPLOAD_DIRECT_MAX + 1 });
  check(bigOutside.status === 404, 'and so is a session into one');
  const paths = await Promise.all([{ folder: '/Private', name: 'x' }, { folder: 'id:jobs/../Private', name: 'x' }, { folder: 'id:jobs/Private', name: 'x' }, { folder: '', name: 'x' }].map((b) => ask('member', { op: 'upload', ...b, size: 10 })));
  check(paths.every((r) => r.status === 400 && r.body.error === 'invalid_request'), 'a destination given as a path, or a path from an id, is refused before Dropbox is asked');
  const names = await Promise.all(['../Private/x.pdf', '..', 'a/b.pdf', 'a\\b.pdf', 'x\u0000.pdf', 'desktop.ini', 'plan.pdf ', 'x'.repeat(300)].map((n) => ask('member', { op: 'upload', folder: 'id:plans', name: n, size: 10 })));
  check(names.every((r) => r.status === 400), `a name with a separator, "..", a control character, a reserved name, a trailing space or too long is refused (${names.map((r) => r.body.error).join(',')})`);
  const extra = await ask('member', { op: 'upload', folder: 'id:plans', name: 'x.pdf', size: 10, path: '/Private/x.pdf', mode: 'overwrite', autorename: false, commit_info: { path: '/Private' } });
  check(extra.status === 200 && extra.body.path === '/Jobs/2243 Lincoln/Plans/x.pdf', 'fields the request has no business sending (path, mode, autorename, commit_info) are ignored: the server builds the destination');
  check(writes() === before + 1, 'only that last request reached a Dropbox route that writes');
  const commitOutside = await ask('member', { op: 'commit', folder: 'id:private', name: 'x.pdf', size: 10, session: 'pid_upload_session:abc', hash: 'a'.repeat(64) });
  const foundOutside = await ask('member', { op: 'uploaded', folder: 'id:private', name: 'payroll.pdf', hash: '0'.repeat(64) });
  check(commitOutside.status === 404 && foundOutside.status === 409 && foundOutside.body.error === 'no_longer_chosen' && !foundOutside.body.entry && !JSON.stringify(foundOutside.body).includes('payroll'), 'a commit into, or a look-up in, a folder outside is refused, returns no file and names nothing there');

  // the session starts inside, then the folder is moved out of Jobs before the commit
  const file = bytesOf(UPLOAD_DIRECT_MAX + 11, 9);
  const s = await ask('member', { op: 'upload', folder: 'id:photos', name: 'moved.bin', size: file.length });
  let offset = 0;
  while (offset < file.length) {
    const part = file.subarray(offset, offset + UPLOAD_CHUNK);
    offset = (await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(part), close: offset + part.length >= file.length }, part)).body.offset;
  }
  for (const i of office.items) if (i.path.startsWith('/Jobs/2243 Lincoln/Photos')) i.path = i.path.replace('/Jobs/2243 Lincoln/Photos', '/Private/Photos');
  const finishes = dbx.calls.filter((c) => c.route === 'files/upload_session/finish').length;
  const late = await ask('member', { op: 'commit', folder: 'id:photos', name: 'moved.bin', size: file.length, session: s.body.session, hash: hashOf(file) });
  check(late.status === 404 && dbx.calls.filter((c) => c.route === 'files/upload_session/finish').length === finishes && !itemsAt('/Private/Photos/moved').length && !itemsAt('/Jobs/2243 Lincoln/Photos/moved').length,
    'a folder moved out of the chosen ones between the start and the commit: the commit is refused before Dropbox is asked, and nothing is written anywhere');
  for (const i of office.items) if (i.path.startsWith('/Private/Photos')) i.path = i.path.replace('/Private/Photos', '/Jobs/2243 Lincoln/Photos');

  // the chosen folder itself is renamed: uploads follow it by id
  for (const i of office.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Projects');
  const renamed = await upload('member', 'id:plans', 'after rename.pdf', bytesOf(1000, 10));
  check(renamed.done?.status === 200 && renamed.done.body.entry.path === '/Projects/2243 Lincoln/Plans/after rename.pdf', `after the chosen folder is renamed, an upload goes to its new path (${renamed.done?.body.entry?.path})`);
  for (const i of office.items) if (i.path === '/Projects' || i.path.startsWith('/Projects/')) i.path = i.path.replace(/^\/Projects/, '/Jobs');
}

// ---------- New folder ----------
{
  const before = dbx.calls.length;
  const made = await ask('member', { op: 'mkdir', folder: 'id:lincoln', name: 'Submittals' });
  const call = callsSince(before).find((c) => c.route === 'files/create_folder_v2')!;
  check(made.status === 200 && made.body.existed === false && made.body.entry.kind === 'folder' && made.body.entry.path === '/Jobs/2243 Lincoln/Submittals' && made.body.entry.root === 'jobs',
    `a member makes a folder inside a chosen one (${JSON.stringify(made.body)})`);
  check(JSON.stringify(JSON.parse(call.body)) === JSON.stringify({ path: '/Jobs/2243 Lincoln/Submittals', autorename: false }), `by the confined parent's path, without autorename (${call.body})`);
  const again = await ask('member', { op: 'mkdir', folder: 'id:lincoln', name: 'submittals' });
  check(again.status === 200 && again.body.existed === true && again.body.entry.id === made.body.entry.id && itemsAt('/Jobs/2243 Lincoln/Submittals').length === 1 && !itemsAt('/Jobs/2243 Lincoln/submittals (').length,
    'the same name again (in other case) reports the folder that exists, and Dropbox holds one');
  const file = await ask('member', { op: 'mkdir', folder: 'id:plans', name: 'A101.pdf' });
  check(file.status === 409 && file.body.error === 'file_in_the_way', 'a folder can\'t take the name of a file that is there');
  const outside = await ask('member', { op: 'mkdir', folder: 'id:private', name: 'Sneaky' });
  const dots = await ask('member', { op: 'mkdir', folder: 'id:lincoln', name: '..' });
  check(outside.status === 404 && dots.status === 400 && !itemsAt('/Private/Sneaky').length, 'a folder outside, or named "..", is refused');
}

// ---------- A rate limit ----------
{
  dbx.rateLimits = [2];
  const waited = await ask('member', { op: 'upload', folder: 'id:plans', name: 'busy.pdf', size: 10 });
  check(waited.status === 200 && waits.at(-1) === 2000, 'a short Retry-After from Dropbox is waited out once on the server');
  dbx.rateLimits = [30];
  const limited = await ask('member', { op: 'upload', folder: 'id:plans', name: 'busy.pdf', size: 10 });
  check(limited.status === 502 && limited.body.error === 'dropbox_busy' && limited.headers.get('retry-after') === '30', `a long one is passed to the browser with Retry-After, to wait and try again (${limited.headers.get('retry-after')})`);
  dbx.rateLimits = [];
}

// ---------- The per-person allowances ----------
{
  tick = 0; // the clock stands still: nothing refills
  deps.throttle = new Throttle();
  deps.chunkThrottle = new Throttle(CHUNK_BURST, CHUNK_PER_SECOND);
  for (let i = 0; i < BURST; i++) await ask('member', { op: 'list', folder: 'id:plans' });
  const browsingSpent = await ask('member', { op: 'list', folder: 'id:plans' });
  const begin = await ask('member', { op: 'upload', folder: 'id:plans', name: 'after browsing.bin', size: 200_000_000 });
  check(browsingSpent.status === 429 && begin.status === 429 && begin.headers.get('retry-after') === '2', `after ${BURST} folder listings, beginning an upload waits with browsing (429, Retry-After ${begin.headers.get('retry-after')})`);
  clock += 2000;
  const s = await ask('member', { op: 'upload', folder: 'id:plans', name: 'after browsing.bin', size: 200_000_000 });
  const file = bytesOf(200_000_000, 11);
  const answers: number[] = [];
  for (let offset = 0; offset < file.length;) {
    const part = file.subarray(offset, offset + UPLOAD_CHUNK);
    const r = await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(part), close: offset + part.length >= file.length }, part);
    answers.push(r.status);
    if (r.status !== 200) break;
    offset = r.body.offset;
  }
  check(s.status === 200 && answers.length === 48 && answers.every((x) => x === 200), `with browsing's allowance spent, all 48 chunks of a 200 MB file go through on their own allowance, the clock standing still (${answers.filter((x) => x === 200).length} of ${answers.length})`);
  clock += 2000;
  const done = await ask('member', { op: 'commit', folder: 'id:plans', name: 'after browsing.bin', size: file.length, session: s.body.session, hash: hashOf(file) });
  check(done.status === 200 && done.body.hash === hashOf(file), 'and the commit, waiting with browsing, saves it');
  const flood: number[] = [];
  const part = bytesOf(UPLOAD_CHUNK, 12);
  for (let i = 0; i < 20; i++) flood.push((await chunk('member', { session: 'pid_upload_session:nothing', offset: 0, hash: fakeContentHash(part), close: false }, part)).status);
  const spent = await chunk('member', { session: 'pid_upload_session:nothing', offset: 0, hash: fakeContentHash(part), close: false }, part);
  check(spent.status === 429 && spent.headers.get('retry-after') === '1' && !flood.includes(429), `chunks have a limit too: once the allowance left after the file (20, with 2 seconds' refill) is spent, 429 with Retry-After ${spent.headers.get('retry-after')} (${flood.join(',')} then ${spent.status})`);
  const other = await ask('admin', { op: 'list', folder: 'id:plans' });
  check(other.status === 200, 'another person keeps their own allowance');
  tick = 2000;
}

// ---------- Lost answers, a changed folder, damaged bytes, unbounded chunks ----------
/** Starts a session for `name` in `folder` and sends every chunk of `file`: the session id. */
async function sent(folder: string, name: string, file: Uint8Array) {
  const s = await ask('member', { op: 'upload', folder, name, size: file.length });
  for (let offset = 0; offset < file.length;) {
    const part = file.subarray(offset, offset + UPLOAD_CHUNK);
    offset = (await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(part), close: offset + part.length >= file.length }, part)).body.offset;
  }
  return s.body.session as string;
}
/** Dropbox does the call, then its answer is lost on the way back (a 504 instead). */
function lose(route: string) {
  dbx.intercept = (c, bytes) => {
    if (c.route !== route) return undefined;
    dbx.intercept = undefined;
    return dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: bytes as Uint8Array<ArrayBuffer> }).then(() => new Response('', { status: 504 })) as unknown as Response;
  };
}
/** Dropbox answers `route` as usual, then `edit` changes its JSON answer. */
function edit(route: string, change: (body: any) => void) {
  dbx.intercept = (c, bytes) => {
    if (c.route !== route) return undefined;
    dbx.intercept = undefined;
    return dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: bytes as Uint8Array<ArrayBuffer> }).then(async (r) => {
      const body = await r.json();
      change(body);
      return new Response(JSON.stringify(body), { status: r.status, headers: { 'content-type': 'application/json' } });
    }) as unknown as Response;
  };
}
{
  // 1. the commit reaches Dropbox but its answer is lost: committing again finds the saved file
  const file = bytesOf(UPLOAD_DIRECT_MAX + UPLOAD_CHUNK + 3, 13);
  const session = await sent('id:photos', 'commit lost.bin', file);
  lose('files/upload_session/finish');
  const first = await ask('member', { op: 'commit', folder: 'id:photos', name: 'commit lost.bin', size: file.length, session, hash: hashOf(file) });
  const again = await ask('member', { op: 'commit', folder: 'id:photos', name: 'commit lost.bin', size: file.length, session, hash: hashOf(file) });
  check(first.status === 502 && again.status === 200 && again.body.entry.name === 'commit lost.bin' && again.body.hash === hashOf(file) && itemsAt('/Jobs/2243 Lincoln/Photos/commit lost').length === 1,
    `a commit whose answer was lost, sent again, answers with the saved file instead of a failure (${first.status}, then ${again.status} ${again.body.error ?? again.body.entry?.name})`);
  const looked = await ask('member', { op: 'uploaded', folder: 'id:photos', name: 'commit lost.bin', hash: hashOf(file) });
  check(looked.status === 200 && !!again.body.entry && looked.body.entry?.id === again.body.entry?.id, 'and looking it up by folder, name and hash finds the same file');

  // 2. the closing chunk reaches Dropbox but its answer is lost: sent again, Dropbox says the session is closed
  const last = bytesOf(UPLOAD_DIRECT_MAX + 5, 14);
  const s = await ask('member', { op: 'upload', folder: 'id:photos', name: 'last lost.bin', size: last.length });
  let offset = 0;
  for (; offset + UPLOAD_CHUNK < last.length; offset += UPLOAD_CHUNK) await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(last.subarray(offset, offset + UPLOAD_CHUNK)), close: false }, last.subarray(offset, offset + UPLOAD_CHUNK));
  const tail = last.subarray(offset);
  lose('files/upload_session/append_v2');
  const lostTail = await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(tail), close: true }, tail);
  const resent = await chunk('member', { session: s.body.session, offset, hash: fakeContentHash(tail), close: true }, tail);
  const committed = await ask('member', { op: 'commit', folder: 'id:photos', name: 'last lost.bin', size: last.length, session: s.body.session, hash: hashOf(last) });
  check(lostTail.status === 502 && resent.status === 200 && resent.body.offset === last.length && committed.status === 200 && committed.body.hash === hashOf(last),
    `the closing chunk resent after a lost answer counts as arrived (Dropbox: closed), and the commit's whole-file hash checks it (${resent.status}, commit ${committed.status})`);

  // 3. a link lasts LINK_SECONDS; a folder no longer chosen when the upload is looked up isn't reported as saved
  check(LINK_SECONDS === 60, `a temporary upload link lasts ${LINK_SECONDS} seconds, Dropbox's shortest`);
  await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs', vendors: 'id:vendors' } });
  const data = bytesOf(4000, 15);
  const l = await ask('member', { op: 'upload', folder: 'id:acme', name: 'quote.pdf', size: data.length });
  await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs' } });
  await (await dbx.fetch(l.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: data as Uint8Array<ArrayBuffer> })).text();
  const deselected = await ask('member', { op: 'uploaded', folder: 'id:acme', name: 'quote.pdf', hash: hashOf(data) });
  check(deselected.status === 409 && deselected.body.error === 'no_longer_chosen' && /no longer one of the/.test(deselected.body.error_description) && !/\/Vendors|Acme/.test(JSON.stringify(deselected.body)),
    `a folder deselected after its link was made: the look-up says it is no longer one of the chosen folders, names no path, and returns no file (${deselected.status} ${deselected.body.error}: ${deselected.body.error_description})`);
  const moved = bytesOf(4000, 16);
  const m = await ask('member', { op: 'upload', folder: 'id:photos', name: 'moved out.jpg', size: moved.length });
  for (const i of office.items) if (i.path.startsWith('/Jobs/2243 Lincoln/Photos')) i.path = i.path.replace('/Jobs/2243 Lincoln/Photos', '/Private/Photos');
  await (await dbx.fetch(m.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: moved as Uint8Array<ArrayBuffer> })).text();
  const movedOut = await ask('member', { op: 'uploaded', folder: 'id:photos', name: 'moved out.jpg', hash: hashOf(moved) });
  check(movedOut.status === 409 && movedOut.body.error === 'no_longer_chosen' && !/Private/.test(JSON.stringify(movedOut.body)), `a folder moved out of the chosen ones after its link was made: the same answer, naming nothing outside (${movedOut.body.error})`);
  for (const i of office.items) if (i.path.startsWith('/Private/Photos')) i.path = i.path.replace('/Private/Photos', '/Jobs/2243 Lincoln/Photos');
  for (const i of office.items) if (i.path.endsWith('/moved out.jpg')) i.path = '/Private/stray.jpg';
  const renamedRoot = bytesOf(4000, 17);
  const r = await ask('member', { op: 'upload', folder: 'id:plans', name: 'old place.pdf', size: renamedRoot.length });
  for (const i of office.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Projects');
  await (await dbx.fetch(r.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: renamedRoot as Uint8Array<ArrayBuffer> })).text();
  const notThere = await ask('member', { op: 'uploaded', folder: 'id:plans', name: 'old place.pdf', hash: hashOf(renamedRoot) });
  check(notThere.status === 404 && /renamed or moved/.test(notThere.body.error_description) && !/\/Jobs\//.test(JSON.stringify(notThere.body)),
    `a chosen folder renamed after the link was made: Dropbox wrote at the old place, and the look-up says where to look without naming it (${notThere.body.error_description})`);
  office.items = office.items.filter((i) => !(i.path === '/Jobs' || i.path.startsWith('/Jobs/')));
  for (const i of office.items) if (i.path === '/Projects' || i.path.startsWith('/Projects/')) i.path = i.path.replace(/^\/Projects/, '/Jobs');

  // 4. damaged bytes: say a damaged copy was saved and must be removed in Dropbox; finish without content_hash
  const good = bytesOf(UPLOAD_DIRECT_MAX + 9, 18);
  const ds = await sent('id:photos', 'damaged.bin', good);
  edit('files/upload_session/finish', (b) => {
    b.content_hash = 'b'.repeat(64);
    office.items.find((i) => i.id === b.id)!.hash = 'b'.repeat(64);
  });
  const bad = await ask('member', { op: 'commit', folder: 'id:photos', name: 'damaged.bin', size: good.length, session: ds, hash: hashOf(good) });
  check(bad.status === 502 && bad.body.error === 'hash_mismatch' && bad.body.damaged === 'damaged.bin' && /damaged copy/.test(bad.body.error_description) && /remove it in Dropbox/.test(bad.body.error_description),
    `bytes Dropbox saved wrong: the answer names the damaged copy and says to remove it in Dropbox (${bad.body.error_description})`);
  const retry = await upload('member', 'id:photos', 'damaged.bin', good);
  check(retry.done?.status === 200 && retry.done.body.renamed && retry.done.body.entry.name === 'damaged (1).bin', `sent again, the good copy is saved beside it (${retry.done?.body.entry?.name})`);
  const noHash = bytesOf(UPLOAD_DIRECT_MAX + 21, 19);
  const ns = await sent('id:photos', 'no hash.bin', noHash);
  edit('files/upload_session/finish', (b) => delete b.content_hash);
  const fromMeta = await ask('member', { op: 'commit', folder: 'id:photos', name: 'no hash.bin', size: noHash.length, session: ns, hash: hashOf(noHash) });
  check(fromMeta.status === 200 && fromMeta.body.hash === hashOf(noHash), `finish without content_hash (it is optional): checked against the file's metadata instead (${fromMeta.status} ${fromMeta.body.error ?? ''})`);
  const none = bytesOf(UPLOAD_DIRECT_MAX + 33, 20);
  const nn = await sent('id:photos', 'no hash anywhere.bin', none);
  dbx.omitContentHash = true;
  const unchecked = await ask('member', { op: 'commit', folder: 'id:photos', name: 'no hash anywhere.bin', size: none.length, session: nn, hash: hashOf(none) });
  dbx.omitContentHash = false;
  check(unchecked.status === 200 && unchecked.body.hash === null, `no content_hash anywhere: the file is reported saved, with no hash to show (${unchecked.status} ${JSON.stringify(unchecked.body.hash)})`);

  // 6. a chunk without Content-Length is read only up to the limit
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled += 1 << 20; c.enqueue(new Uint8Array(1 << 20)); if (pulled > 64 << 20) c.close(); } });
  const unbounded = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', {
    method: 'POST', headers: { authorization: 'Bearer tok-member', 'content-type': 'application/octet-stream', [CHUNK_HEADER]: JSON.stringify({ session: 'pid_upload_session:x', offset: 0, hash: 'a'.repeat(64), close: true }) }, body: stream, duplex: 'half',
  } as RequestInit), env, deps);
  check(unbounded.status === 413 && pulled <= UPLOAD_CHUNK + (3 << 20), `a chunk with no Content-Length is refused once it passes 4 MiB, having read ${pulled} bytes, not all 64 MiB (${unbounded.status})`);
}

// ---------- Where uploads meet fresh names (#95) ----------
{
  tick = 0;
  deps.throttle = new Throttle();
  const data = bytesOf(3000, 30);
  const up = await upload('member', 'id:plans', 'to rename.pdf', data);
  const id = up.done?.body.entry.id as string;
  for (const i of office.items) if (i.id === id) i.path = '/Jobs/2243 Lincoln/Plans/renamed after upload.pdf';
  clock += 61_000; // fresh names asks Dropbox at most once a minute per connection
  const fresh = await ask('member', { op: 'changes', refs: [{ id, path: up.done?.body.entry.path }] });
  const seen = fresh.body.changes?.find((c: any) => c.kind === 'seen' && c.file.id === id);
  check(up.done?.status === 200 && fresh.status === 200 && seen?.file.name === 'renamed after upload.pdf', `a file uploaded here, then renamed in Dropbox, shows its new name through changes (${fresh.status} ${seen?.file.name ?? JSON.stringify(fresh.body).slice(0, 160)})`);
  deps.throttle = new Throttle();
  for (let i = 0; i < BURST - 1; i++) await ask('member', { op: 'changes', refs: [] });
  const lastToken = await ask('member', { op: 'upload', folder: 'id:plans', name: 'shared allowance.pdf', size: 10 });
  const past = await ask('member', { op: 'upload', folder: 'id:plans', name: 'shared allowance.pdf', size: 10 });
  const pastChanges = await ask('member', { op: 'changes', refs: [] });
  check(lastToken.status === 200 && past.status === 429 && pastChanges.status === 429, `changes and uploads share one per-person allowance: ${BURST - 1} changes and an upload, then both refused (${lastToken.status}, ${past.status}, ${pastChanges.status})`);
  deps.throttle = new Throttle();
  tick = 2000;
}

// ---------- Another company, and nothing secret leaves ----------
{
  const other = await ask('other', { op: 'upload', folder: 'id:plans', name: 'x.pdf', size: 10 });
  check(other.status === 409 && other.body.error === 'not_connected', 'another company can\'t upload into this Dropbox');
  const tokens = dbx.issued();
  const links = dbx.issuedUploadLinks();
  check(links.length > 3 && !logs.some((l) => links.some((k) => l.includes(k)) || l.includes('apitul/1/')), `no log line holds a temporary upload link (${links.length} links, ${logs.length} log lines)`);
  check(replies.every((r) => !tokens.some((t) => r.text.includes(t))) && !logs.some((l) => tokens.some((t) => l.includes(t))), 'no reply and no log line holds a Dropbox token');
  check(replies.filter((r) => links.some((k) => r.text.includes(k))).every((r) => r.op === 'upload'), 'a link appears only in the reply to the upload that asked for it');
  check(!dbx.deleteCalls.length, 'nothing asked Dropbox to delete');
}

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
