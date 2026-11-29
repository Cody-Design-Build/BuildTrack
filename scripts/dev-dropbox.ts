// `npm run dev:dropbox`: the app on its browser sample data, with a connected Dropbox to look at.
// /api/files is the real Files service (src/files-server/http.ts) on scripts/fake-dropbox.ts and
// scripts/fake-supabase.ts, so every screen of Files → Dropbox and Settings → Files can be driven
// without a Dropbox account. Development only: vite.config.ts loads this module in `--mode dropbox`
// and nothing else imports it, so no build contains it.
//
// The harness starts connected, as the owner, with Jobs and Customers chosen. POST JSON to
// /__dev/dropbox to stage what a test needs:
//   {"as": "owner" | "admin" | "member"}   who requests are signed in as (GET /__dev/dropbox reads it)
//   {"unlink": true}                         the account removes BuildTrack in Dropbox (a revoked connection)
//   {"lose": "customers"}                    a chosen folder is deleted in Dropbox (one unreachable folder)
//   {"rename": ["/Jobs/…/old.pdf", "new.pdf"]}   a file or folder is renamed in Dropbox
//   {"move": ["/Jobs/…/a.pdf", "/Private/a.pdf"]}  moved to a full path (outside the chosen folders, here)
//   {"remove": "/Jobs/…/a.pdf"}              deleted in Dropbox (with what's in it)
//   {"restore": "id:…"}                      a deleted file restored, with its id
//   {"replace": "/Jobs/…/a.pdf"}             saved anew: same name and folder, a new id
//   {"expire": true}                         every change-feed cursor expires (409 reset)
//   {"reset": true}                          back to the start
//   {"limit": 30}                            Dropbox answers the next call 429 with Retry-After: 30 (once per entry: [30, 30])
//   {"failAppends": 2}                       Dropbox answers the next 2 upload_session/append_v2 calls 503
//   {"failUploads": 2}                       Dropbox answers the next 2 get_temporary_upload_link calls 503 (an outage)
//   {"loseAnswer": "finish" | "lastAppend"}  the next commit, or closing chunk, reaches Dropbox but its answer is lost (504)
//   {"damageNext": true}                     the next file Dropbox writes holds other bytes than were sent
// GET /__dev/dropbox reads who requests are signed in as, how many times each operation was asked
// for, how many requests reached /api/files and the largest (its body, and
// body plus headers), to check no upload sends more than Vercel's 4.5 MB to it, and the size of each
// body POSTed to an upload link.
//
// Temporary upload links point at a second small server on another port of the same host, standing
// in for Dropbox's content.dropboxapi.com: the browser's POST to it is cross-origin, as it is to
// Dropbox, and answers as the fake's link does (scripts/fake-dropbox.ts, `upload()`).
// Connecting goes the whole way round: Connect sends the browser to /__dev/dropbox/authorize (the
// fake's stand-in for Dropbox's page), which allows the app and returns through the callback.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import { FakeDropbox, type FakeAccount } from './fake-dropbox';
import { FakeSupabase } from './fake-supabase';

const COMPANY = 'dev-company';
const ROLES = ['owner', 'admin', 'member'] as const;
type Role = (typeof ROLES)[number];

const JOBS = ['2243 Lincoln - Remodel', '1448 Elm - Full Remodel', '344 Hill - Hillside Addition', '538 Market - Bathroom', '697 Ridge - Remodel'];

function account(): FakeAccount {
  const items: FakeAccount['items'] = [
    { tag: 'folder', id: 'id:dev-jobs', path: '/Jobs' },
    { tag: 'folder', id: 'id:dev-customers', path: '/Customers' },
    { tag: 'folder', id: 'id:dev-private', path: '/Private' },
    { tag: 'file', id: 'id:dev-payroll', path: '/Private/payroll 2026.pdf' },
    { tag: 'folder', id: 'id:dev-harper', path: '/Customers/Maya Harper' },
    { tag: 'file', id: 'id:dev-harper-contract', path: '/Customers/Maya Harper/Signed contract.pdf', size: 412_000, modified: '2026-10-02T16:20:00Z' },
  ];
  JOBS.forEach((job, n) => {
    const key = `dev-j${n}`;
    const base = `/Jobs/${job}`;
    items.push(
      { tag: 'folder', id: `id:${key}`, path: base },
      { tag: 'folder', id: `id:${key}-plans`, path: `${base}/Plans` },
      { tag: 'folder', id: `id:${key}-photos`, path: `${base}/Photos` },
      { tag: 'folder', id: `id:${key}-permits`, path: `${base}/Permits` },
      { tag: 'file', id: `id:${key}-a101`, path: `${base}/Plans/A101 Floor plan.pdf`, size: 2_400_000 + n * 1000, modified: '2026-11-12T09:30:00Z' },
      { tag: 'file', id: `id:${key}-a201`, path: `${base}/Plans/A201 Elevations.pdf`, size: 3_100_000, modified: '2026-11-12T09:31:00Z' },
      { tag: 'file', id: `id:${key}-s101`, path: `${base}/Plans/S101 Foundation.dwg`, size: 880_000, modified: '2026-11-03T14:00:00Z' },
      { tag: 'file', id: `id:${key}-permit`, path: `${base}/Permits/Building permit.pdf`, size: 190_000, modified: '2026-10-21T11:05:00Z' },
      { tag: 'file', id: `id:${key}-scope`, path: `${base}/Scope of work.docx`, size: 64_000, modified: '2026-09-30T08:00:00Z' },
    );
    for (let p = 1; p <= 8; p++) items.push({ tag: 'file', id: `id:${key}-photo${p}`, path: `${base}/Photos/Site ${String(p).padStart(2, '0')}.jpg`, size: 2_000_000 + p * 37_000, modified: `2026-11-${String(10 + p).padStart(2, '0')}T15:00:00Z` });
  });
  return { account_id: 'dbid:AADevOffice', name: 'Acme Office', email: 'office@example.com', rootNs: '9001', homeNs: '9001', homePath: '', items };
}

interface World { dbx: FakeDropbox; sb: FakeSupabase; as: Role; ready: Promise<void>; asked: Record<string, number> }
let world: World | undefined;
/** Requests that reached /api/files: how many, and the largest body and whole request (body, header names and values); and the bodies POSTed to upload links. */
const NO_SIZES = { requests: 0, largestBody: 0, largestTotal: 0, linkPosts: [] as number[] };
let sizes = { ...NO_SIZES, linkPosts: [] as number[] };

let uploadHost: Promise<string> | undefined;
/** The stand-in for Dropbox's upload host: one server for the dev server's life, answering for whichever fake is current. */
function startUploadHost(hostname: string): Promise<string> {
  uploadHost ??= new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      const w = world!;
      if (req.method === 'POST') sizes.linkPosts.push(Buffer.concat(chunks).length);
      const answer = await w.dbx.fetch(`${w.dbx.uploadBase}${(req.url ?? '').replace(/^\/apitul\/1\//, '')}`, { method: req.method, headers, ...(chunks.length ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}) });
      res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
    });
    server.listen(0, hostname, () => resolve(`http://${hostname}:${(server.address() as AddressInfo).port}/apitul/1/`));
    server.unref();
  });
  return uploadHost;
}

const env = (dbx: FakeDropbox): FilesEnv => ({
  supabaseUrl: 'https://fake-supabase.dev', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret,
  tokenKey: Buffer.alloc(32, 7).toString('base64'),
});

function deps(w: World) {
  return {
    fetch: w.dbx.fetch,
    sleep: async () => {},
    signIn: async () => {
      w.sb.by = `u-${w.as}`;
      w.sb.companies = [{ id: COMPANY, name: 'Acme Design Build Co.', created_at: '2026-01-01' }];
      return { sb: w.sb.client, claims: { sub: `u-${w.as}`, email: `${w.as}@example.com` } };
    },
  };
}

const ask = (w: World, origin: string, body: unknown) =>
  handleFilesRequest(new Request(`${origin}/api/files`, { method: 'POST', headers: { authorization: 'Bearer dev', 'content-type': 'application/json' }, body: JSON.stringify(body) }), env(w.dbx), deps(w));

/** A fresh fake Dropbox, connected by the owner through the real connect flow, with Jobs and Customers chosen. */
function start(origin: string): World {
  const dbx = new FakeDropbox();
  dbx.redirectUris.push(`${origin}/api/dropbox/callback`);
  dbx.linkBase = `${origin}/__dev/dropbox/link/`;
  dbx.pageSize = 500;
  dbx.searchPageSize = 50;
  const acct = dbx.add(account());
  const sb: FakeSupabase = new FakeSupabase((fn) => (fn === 'company_team' ? ROLES.map((r) => ({ user_id: `u-${r}`, email: `${r}@example.com`, role: r, since: '2026-01-01', pending: false, expires_at: null })) : null));
  for (const r of ROLES) sb.roles.set(`${COMPANY}:u-${r}`, r);
  const w: World = { dbx, sb, as: 'owner', ready: Promise.resolve(), asked: {} };
  w.ready = (async () => {
    dbx.uploadBase = await startUploadHost(new URL(origin).hostname);
    const begun = (await (await ask(w, origin, { op: 'start' })).json()) as { url: string };
    const back = dbx.authorize(begun.url, acct.account_id);
    if (!('redirect' in back)) throw new Error(back.error);
    const q = new URL(back.redirect).searchParams;
    await ask(w, origin, { op: 'finish', code: q.get('code'), state: q.get('state') });
    await ask(w, origin, { op: 'roots', roots: { jobs: 'id:dev-jobs', customers: 'id:dev-customers' } });
  })();
  return w;
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Serves /api/files, /__dev/dropbox and its pages for the development server. */
export async function devFiles(request: Request): Promise<Response> {
  const url = new URL(request.url);
  world ??= start(url.origin);
  const w = world;
  await w.ready;
  if (url.pathname === '/api/files') {
    const op = request.headers.get('content-type')?.startsWith('application/octet-stream') ? 'chunk' : String(((await request.clone().json().catch(() => ({}))) as { op?: unknown }).op ?? '');
    w.asked[op] = (w.asked[op] ?? 0) + 1;
    const body = (await request.clone().arrayBuffer()).byteLength;
    let total = body;
    request.headers.forEach((v, k) => (total += k.length + v.length + 4));
    sizes = { ...sizes, requests: sizes.requests + 1, largestBody: Math.max(sizes.largestBody, body), largestTotal: Math.max(sizes.largestTotal, total) };
    const res = await handleFilesRequest(request, env(w.dbx), deps(w));
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      // Connect points at Dropbox's own page: here, at the fake's stand-in for it
      const text = await res.text();
      const headers = new Headers(res.headers);
      headers.delete('content-length');
      return new Response(text.replace('https://www.dropbox.com/oauth2/authorize', `${url.origin}/__dev/dropbox/authorize`), { status: res.status, headers });
    }
    return res;
  }
  if (url.pathname === '/__dev/dropbox/authorize') {
    const back = w.dbx.authorize(`https://www.dropbox.com/oauth2/authorize${url.search}`, 'dbid:AADevOffice');
    return 'redirect' in back ? new Response(null, { status: 302, headers: { location: back.redirect } }) : reply(400, back);
  }
  if (url.pathname.startsWith('/__dev/dropbox/link/')) return w.dbx.content(`${w.dbx.linkBase}${url.pathname.slice('/__dev/dropbox/link/'.length)}`);
  if (url.pathname === '/__dev/dropbox') {
    if (request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { as?: Role; unlink?: boolean; lose?: string; rename?: [string, string]; move?: [string, string]; remove?: string; restore?: string; replace?: string; expire?: boolean; reset?: boolean; limit?: number | number[]; failAppends?: number; failUploads?: number; loseAnswer?: 'finish' | 'lastAppend'; damageNext?: boolean };
      const acct = w.dbx.accounts.get('dbid:AADevOffice')!;
      if (body.reset) {
        world = start(url.origin);
        sizes = { ...NO_SIZES, linkPosts: [] };
        await world.ready;
        return reply(200, { as: world.as, asked: world.asked, apiFiles: sizes });
      }
      if (body.limit !== undefined) w.dbx.rateLimits = [body.limit].flat();
      if (body.damageNext) w.dbx.damageNext = true;
      if (body.loseAnswer) {
        const route = body.loseAnswer === 'finish' ? 'files/upload_session/finish' : 'files/upload_session/append_v2';
        w.dbx.intercept = (c, bytes) => {
          if (c.route !== route || (body.loseAnswer === 'lastAppend' && !/"close":true/.test(c.headers['dropbox-api-arg'] ?? ''))) return undefined;
          w.dbx.intercept = undefined;
          return w.dbx.fetch(c.url, { method: 'POST', headers: c.headers, body: bytes as Uint8Array<ArrayBuffer> }).then(() => new Response('', { status: 504 })) as unknown as Response;
        };
      }
      if (body.failAppends) {
        let left = body.failAppends;
        w.dbx.intercept = (c) => (c.route === 'files/upload_session/append_v2' && left-- > 0 ? new Response('upstream trouble', { status: 503 }) : undefined);
      }
      if (body.failUploads) {
        let left = body.failUploads;
        w.dbx.intercept = (c) => (c.route === 'files/get_temporary_upload_link' && left-- > 0 ? new Response('upstream trouble', { status: 503 }) : undefined);
      }
      if (body.as && ROLES.includes(body.as)) w.as = body.as;
      if (body.unlink) w.dbx.unlink(acct.account_id);
      if (body.lose) acct.items = acct.items.filter((i) => i.id !== `id:dev-${body.lose}`);
      try {
        if (body.rename) w.dbx.rename(acct, ...body.rename);
        if (body.move) w.dbx.move(acct, ...body.move);
        if (body.remove) w.dbx.remove(acct, body.remove);
        if (body.restore) w.dbx.restore(acct, body.restore);
        if (body.replace) w.dbx.replace(acct, body.replace, `id:dev-new-${Date.now()}`, { modified: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
        if (body.expire) w.dbx.expireCursors();
      } catch (e) {
        return reply(400, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    return reply(200, { as: w.as, asked: w.asked, apiFiles: sizes });
  }
  return reply(404, { error: 'not_found' });
}
