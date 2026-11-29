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
// GET /__dev/dropbox reads who requests are signed in as, and how many times each operation was asked for.
// Connecting goes the whole way round: Connect sends the browser to /__dev/dropbox/authorize (the
// fake's stand-in for Dropbox's page), which allows the app and returns through the callback.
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
    const op = String(((await request.clone().json().catch(() => ({}))) as { op?: unknown }).op ?? '');
    w.asked[op] = (w.asked[op] ?? 0) + 1;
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
      const body = (await request.json().catch(() => ({}))) as { as?: Role; unlink?: boolean; lose?: string; rename?: [string, string]; move?: [string, string]; remove?: string; restore?: string; replace?: string; expire?: boolean; reset?: boolean };
      const acct = w.dbx.accounts.get('dbid:AADevOffice')!;
      if (body.reset) {
        world = start(url.origin);
        await world.ready;
        return reply(200, { as: world.as, asked: world.asked });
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
    return reply(200, { as: w.as, asked: w.asked });
  }
  return reply(404, { error: 'not_found' });
}
