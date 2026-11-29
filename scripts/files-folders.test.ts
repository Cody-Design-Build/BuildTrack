// A job's folder from the company's template (src/files-server/folders.ts through /api/files, and
// the rules in src/plugins/files/folders.ts), end to end: the real handleFilesRequest on
// scripts/fake-supabase.ts and scripts/fake-dropbox.ts. Run with
// `node scripts/agent-test.mjs scripts/files-folders.test.ts` (part of `npm run test:agent`).
import { randomBytes } from 'node:crypto';
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import type { JobFolderReply } from '../src/files-server/api';
import { LOOKUP_BURST, LOOKUPS_PER_SECOND, Throttle } from '../src/files-server/throttle';
import { FOLDER_BURST, FOLDERS_PER_SECOND } from '../src/files-server/folders';
import { nameProblem, PATH_MAX } from '../src/files-server/names';
import * as Rules from '../src/plugins/files/folders';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox } from './fake-dropbox';
import { onward } from '../api/dropbox/callback.js';
import { readyDb, seed } from '../src/seed';
import { distinctFolderName, folderName, folderOwner, jobFolderOf, jobFolderRequest, jobTemplate, linkJobFolders, putTemplate, saveJobFolder, seenJobFolder, subfolderStates, subfoldersFound, suggestFolders, whyNotFolderName, whyNotLinkJobFolders, whyNotSaveJobFolder, whyNotTemplate } from '../src/plugins/files/folders';
import type { FilesDb, FolderTemplate } from '../src/plugins/files/types';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};
const logs: string[] = [];
console.error = (...a: unknown[]) => void logs.push(format(...a));
console.info = (...a: unknown[]) => void logs.push(format(...a));

// ---------- One company, one connected Dropbox with Jobs and Customers chosen ----------
const A = 'company-a';
const sb: FakeSupabase = new FakeSupabase((fn, a) =>
  fn === 'company_team' ? [...sb.roles].filter(([k]) => k.startsWith(`${a?.company}:`)).map(([k, role]) => ({ user_id: k.split(':')[1], email: `${k.split(':')[1]}@example.com`, role, since: '2026-11-01', pending: false, expires_at: null })) : null);
const members: Record<string, { company: string; role: 'owner' | 'admin' | 'member' }> = { admin: { company: A, role: 'admin' }, member: { company: A, role: 'member' }, other: { company: A, role: 'member' } };
for (const [who, m] of Object.entries(members)) sb.roles.set(`${m.company}:u-${who}`, m.role);
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  const m = members[who];
  sb.by = m ? `u-${who}` : null;
  sb.companies = m ? [{ id: m.company, name: m.company, created_at: '2026-11-01' }] : [];
  return { sb: sb.client, claims: m ? { sub: `u-${who}`, email: `u-${who}@example.com` } : undefined };
};

const dbx = new FakeDropbox();
dbx.pageSize = 2000; // Dropbox's own page, as list_folder is asked for
const office = dbx.add({
  account_id: 'dbid:AAFolders', name: 'Office Files', email: 'files@example.com', rootNs: '7001', homeNs: '7001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:jobs', path: '/Jobs' },
    { tag: 'folder', id: 'id:customers', path: '/Customers' },
    { tag: 'folder', id: 'id:private', path: '/Private' },
    // made by hand before BuildTrack: a different case, and two of the five subfolders
    { tag: 'folder', id: 'id:elm', path: '/Jobs/1448 elm street' },
    { tag: 'folder', id: 'id:elm-plans', path: '/Jobs/1448 elm street/plans' },
    { tag: 'folder', id: 'id:elm-photos', path: '/Jobs/1448 elm street/Photos' },
    { tag: 'file', id: 'id:elm-a101', path: '/Jobs/1448 elm street/plans/A101.pdf', size: 10 },
    // a file where a job's folder would go
    { tag: 'file', id: 'id:pine-file', path: '/Jobs/315 Pine Street', size: 3 },
    { tag: 'folder', id: 'id:ridge-old', path: '/Jobs/697 Ridge - Remodel' },
  ],
});

const env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
let clock = Date.parse('2026-11-29T12:00:00Z');
dbx.now = () => clock;
let throttle = new Throttle();
let lookups = new Throttle(LOOKUP_BURST, LOOKUPS_PER_SECOND);
let folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);
const deps = () => ({ signIn, fetch: dbx.fetch, now: () => clock, sleep: async () => {}, throttle, lookups, folders });
const replies: string[] = [];

async function ask(who: string, body: Record<string, unknown>) {
  clock += 2000;
  const res = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers: { authorization: `Bearer tok-${who}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, deps());
  const text = await res.text();
  replies.push(text);
  return { status: res.status, body: JSON.parse(text) as any };
}
const at = (path: string) => office.items.filter((i) => i.path.toLowerCase() === path.toLowerCase());
const under = (path: string) => office.items.filter((i) => i.path.toLowerCase().startsWith(`${path.toLowerCase()}/`) && i.path.slice(path.length + 1).indexOf('/') < 0);
const routesSince = (n: number) => dbx.calls.slice(n).map((c) => c.route);
const SUBS = ['Plans', 'Photos', 'Contracts', 'Invoices', 'Bids'];
const wanted = (ids: Record<string, string> = {}) => SUBS.map((name) => ({ key: name.toLowerCase(), name, ...(ids[name.toLowerCase()] ? { id: ids[name.toLowerCase()] } : {}) }));

{
  const start = await ask('admin', { op: 'start' });
  const back = dbx.authorize(start.body.url, office.account_id);
  if (!('redirect' in back)) throw new Error(back.error);
  const page = new URL(onward(back.redirect));
  await ask('admin', { op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  const roots = await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs', customers: 'id:customers' } });
  check(roots.status === 200 && roots.body.connection.roots.jobs.id === 'id:jobs', 'connected, with Jobs and Customers chosen');
}

// ---------- A new job: its folder and the template's subfolders, made by a member ----------
let lincoln: JobFolderReply;
{
  const before = dbx.calls.length;
  const r = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', subfolders: wanted() });
  const routes = routesSince(before);
  lincoln = r.body;
  check(r.status === 200 && r.body.made === true && r.body.folder.path === '/Jobs/2243 Lincoln Way', `a member makes a new job's folder inside Jobs (${r.status} ${JSON.stringify(r.body.folder ?? r.body)})`);
  check(SUBS.every((n) => at(`/Jobs/2243 Lincoln Way/${n}`).length === 1) && under('/Jobs/2243 Lincoln Way').length === 5, 'with Plans, Photos, Contracts, Invoices and Bids inside it, and nothing else');
  check(r.body.subfolders.map((s: any) => s.key).join() === 'plans,photos,contracts,invoices,bids' && r.body.subfolders.every((s: any) => s.made && s.folder.id.startsWith('id:')), 'the reply gives each subfolder\'s Dropbox id by its template key');
  const creates = dbx.calls.slice(before).filter((c) => c.route === 'files/create_folder_v2');
  check(creates.length === 6 && creates.every((c) => JSON.parse(c.body).autorename === false), `six folders made, each without autorename (${creates.length})`);
  check(routes.length === 13, `13 Dropbox calls with two chosen folders and five subfolders: Jobs, the name, the folder made, the folder and both chosen folders again, 5, both chosen folders; no listing of a folder just made (${routes.join(', ')})`);
  check(routes.every((x) => ['files/get_metadata', 'files/create_folder_v2'].includes(x)), 'only lookups and create_folder_v2: nothing moved, renamed or deleted');
}

// ---------- Twice: the same folder, nothing made ----------
{
  const before = dbx.calls.length;
  const ids = Object.fromEntries(lincoln.subfolders.map((s) => [s.key, s.folder.id]));
  const again = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', folder: lincoln.folder.id, subfolders: wanted(ids) });
  const routes = routesSince(before);
  check(again.status === 200 && again.body.made === false && again.body.folder.id === lincoln.folder.id && again.body.subfolders.every((s: any) => !s.made && s.folder.id === ids[s.key]), 'run again with the stored ids: the same folder and subfolders, none made');
  check(routes.length === 6 && !routes.includes('files/create_folder_v2'), `6 Dropbox calls, none a write (${routes.join(', ')})`);
  const byName = await ask('other', { op: 'jobFolder', name: '2243 Lincoln Way', subfolders: wanted() });
  check(byName.status === 200 && byName.body.made === false && byName.body.folder.id === lincoln.folder.id && byName.body.subfolders.every((s: any) => s.folder.id === ids[s.key]), 'run again with no stored id (another person\'s browser): adopted by name, the same ids');
  check(at('/Jobs/2243 Lincoln Way').length === 1 && !office.items.some((i) => /2243 Lincoln Way \(\d+\)/.test(i.path)) && under('/Jobs/2243 Lincoln Way').length === 5, 'Dropbox still has one folder with five subfolders, and no numbered copy');
}

// ---------- A folder made by hand, half the subfolders there: adopted and filled in ----------
{
  const before = dbx.calls.length;
  const r = await ask('member', { op: 'jobFolder', name: '1448 Elm Street', subfolders: wanted() });
  check(r.status === 200 && r.body.made === false && r.body.folder.id === 'id:elm', `the folder already in Dropbox (another case) is adopted, none made (${JSON.stringify(r.body.folder)})`);
  const subs = Object.fromEntries(r.body.subfolders.map((s: any) => [s.key, s]));
  check(subs.plans.folder.id === 'id:elm-plans' && !subs.plans.made && subs.photos.folder.id === 'id:elm-photos' && !subs.photos.made, 'its plans (lower case) and Photos are kept, by name');
  check(subs.contracts.made && subs.invoices.made && subs.bids.made && under('/Jobs/1448 elm street').length === 5, 'Contracts, Invoices and Bids are filled in');
  check(at('/Jobs/1448 elm street/plans/A101.pdf').length === 1, 'what was in it is untouched');
  check(routesSince(before).filter((x) => x === 'files/create_folder_v2').length === 3, 'three folders made, no more');
}

// ---------- Someone made it a moment ago: their folder is the answer ----------
{
  let raced = false;
  dbx.intercept = (c) => {
    if (c.route === 'files/create_folder_v2' && !raced && JSON.parse(c.body).path === '/Jobs/538 Market Street') {
      raced = true; // the other person's request got there first
      office.items.push({ tag: 'folder', id: 'id:market-theirs', path: '/Jobs/538 Market Street' }, { tag: 'folder', id: 'id:market-plans', path: '/Jobs/538 Market Street/Plans' });
    }
    return undefined;
  };
  const r = await ask('member', { op: 'jobFolder', name: '538 Market Street', subfolders: wanted() });
  dbx.intercept = undefined;
  check(raced && r.status === 200 && r.body.folder.id === 'id:market-theirs' && r.body.made === false, `a conflict on create adopts the folder the other person made (${JSON.stringify(r.body.folder ?? r.body)})`);
  check(r.body.subfolders.find((s: any) => s.key === 'plans').folder.id === 'id:market-plans' && at('/Jobs/538 Market Street').length === 1 && under('/Jobs/538 Market Street').length === 5, 'and its Plans, with the other four made beside it: one folder, five subfolders');
  check(!logs.some((l) => /create_folder_v2 answered 409/.test(l)) && logs.filter((l) => /someone else made a moment ago/.test(l)).length === 1, `a folder adopted after a conflict is one count line for the request, not an error line per folder (${logs.filter((l) => /create_folder|moment ago/.test(l)).join(' | ')})`);
}

// ---------- Another job's folder is never adopted ----------
{
  const before = dbx.calls.length;
  const r = await ask('member', { op: 'jobFolder', name: '538 Market Street', others: ['id:market-theirs'], subfolders: wanted() });
  check(r.status === 409 && r.body.error === 'other_jobs_folder' && /538 Market Street/.test(r.body.error_description), `a folder found by name that is already another job's is refused (${r.status} ${r.body.error_description})`);
  check(!routesSince(before).includes('files/create_folder_v2') && !routesSince(before).includes('files/list_folder'), 'before anything is listed or made in it');
  const stored = await ask('member', { op: 'jobFolder', name: 'x', folder: 'id:market-theirs', others: ['id:market-theirs'], subfolders: wanted() });
  check(stored.status === 409 && stored.body.error === 'other_jobs_folder', 'and so is one chosen by id');
}

// ---------- A folder whose name differs only by spaces at its ends is the same folder ----------
{
  office.items.push({ tag: 'folder', id: 'id:mesa', path: '/Jobs/2200 Mesa Street' }, { tag: 'folder', id: 'id:mesa-photos', path: '/Jobs/2200 Mesa Street/Photos ' }, { tag: 'folder', id: 'id:mesa-plans', path: '/Jobs/2200 Mesa Street/ Plans' });
  const r = await ask('member', { op: 'jobFolder', name: '2200 Mesa Street', subfolders: wanted() });
  const subs = Object.fromEntries(r.body.subfolders.map((x: any) => [x.key, x.folder.id]));
  check(r.status === 200 && subs.photos === 'id:mesa-photos' && subs.plans === 'id:mesa-plans' && !at('/Jobs/2200 Mesa Street/Photos').length && !at('/Jobs/2200 Mesa Street/Plans').length, 'hand-made “Photos ” and “ Plans” are adopted, not made again beside them');
}

// ---------- Jobs renamed between the lookup and the write ----------
{
  const before = new Set(office.items.map((i) => i.id));
  let done = false;
  dbx.intercept = (c) => {
    if (!done && c.route === 'files/create_folder_v2' && JSON.parse(c.body).path === '/Jobs/Window') {
      done = true;
      for (const i of office.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Jobs Moved');
    }
    return undefined;
  };
  const r = await ask('member', { op: 'jobFolder', name: 'Window', subfolders: wanted() });
  dbx.intercept = undefined;
  const outside = office.items.filter((i) => !before.has(i.id) && !i.path.startsWith('/Jobs Moved'));
  check(r.status === 404 && r.body.error === 'outside', `refused as outside (${r.status})`);
  check(outside.filter((i) => i.path !== '/Jobs').length === 1 && !outside.some((i) => i.path.startsWith('/Jobs/Window/')), `the job's folder is checked by id before any subfolder: one folder made outside, as with New folder (${outside.map((i) => i.path).join(', ')})`);
  for (const i of office.items) if (i.path === '/Jobs' || i.path.startsWith('/Jobs/')) i.path = i.path.replace(/^\/Jobs/, '/Stray Jobs');
  for (const i of office.items) if (i.path.startsWith('/Jobs Moved')) i.path = i.path.replace(/^\/Jobs Moved/, '/Jobs');
  const n = dbx.calls.length;
  await ask('member', { op: 'jobFolder', name: 'x', folder: 'id:elm', subfolders: wanted() });
  const first = dbx.calls.slice(n).filter((c) => c.route === 'files/get_metadata').map((c) => JSON.parse(c.body).path);
  check(first[0] === 'id:elm' && first.slice(1, 3).sort().join() === 'id:customers,id:jobs', `a stored id is read before the chosen folders (${first.slice(0, 3).join(', ')})`);
}

// ---------- Two people at once ----------
{
  const [one, two] = await Promise.all([
    ask('member', { op: 'jobFolder', name: '40 Oak Avenue', subfolders: wanted() }),
    ask('other', { op: 'jobFolder', name: '40 Oak Avenue', subfolders: wanted() }),
  ]);
  const ids = (r: any) => JSON.stringify([r.body.folder.id, ...r.body.subfolders.map((s: any) => s.folder.id)]);
  check(one.status === 200 && two.status === 200 && ids(one) === ids(two), `two people making the same job's folder at once get the same folder and subfolders (${one.status}, ${two.status})`);
  check(at('/Jobs/40 Oak Avenue').length === 1 && under('/Jobs/40 Oak Avenue').length === 5 && !office.items.some((i) => /Oak Avenue.*\(\d+\)/.test(i.path)), 'Dropbox has one folder with five subfolders, and no numbered copy');
}

// ---------- Renamed and moved in Dropbox by hand: kept by id ----------
{
  const ids = Object.fromEntries(lincoln.subfolders.map((s) => [s.key, s.folder.id]));
  const plans = office.items.find((i) => i.id === ids.plans)!;
  plans.path = '/Jobs/2243 Lincoln Way/Drawings';
  const r = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', folder: lincoln.folder.id, subfolders: wanted(ids) });
  const p = r.body.subfolders.find((s: any) => s.key === 'plans');
  check(r.status === 200 && p.folder.id === ids.plans && p.folder.name === 'Drawings' && !p.made && !at('/Jobs/2243 Lincoln Way/Plans').length, 'Plans renamed Drawings in Dropbox keeps its id, and no new Plans is made');
  // the job's folder renamed and moved deeper inside Jobs
  for (const i of office.items) if (i.path.startsWith('/Jobs/2243 Lincoln Way')) i.path = i.path.replace('/Jobs/2243 Lincoln Way', '/Jobs/2026/2243 Lincoln - Remodel');
  office.items.push({ tag: 'folder', id: 'id:y2026', path: '/Jobs/2026' });
  const moved = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', folder: lincoln.folder.id, subfolders: wanted(ids) });
  check(moved.status === 200 && moved.body.folder.id === lincoln.folder.id && moved.body.folder.path === '/Jobs/2026/2243 Lincoln - Remodel' && moved.body.made === false, `a job folder renamed and moved inside the chosen folders keeps working by id (${moved.body.folder?.path})`);
  check(!at('/Jobs/2243 Lincoln Way').length, 'and nothing is made at the template name');
}

// ---------- Moved out of the chosen folders: refused, nothing made ----------
{
  const before = dbx.calls.length;
  for (const i of office.items) if (i.path.startsWith('/Jobs/2026/2243 Lincoln - Remodel')) i.path = i.path.replace('/Jobs/2026/2243 Lincoln - Remodel', '/Private/2243 Lincoln');
  const r = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', folder: lincoln.folder.id, subfolders: wanted() });
  check(r.status === 404 && r.body.error === 'outside' && !/Private/.test(JSON.stringify(r.body)), `a job folder moved outside the chosen folders is refused as outside, saying nothing of where it is (${r.status})`);
  check(!routesSince(before).includes('files/create_folder_v2') && !at('/Jobs/2243 Lincoln Way').length, 'and no folder is made in its place');
  const fresh = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', subfolders: wanted() });
  check(fresh.status === 200 && fresh.body.made === true && fresh.body.folder.id !== lincoln.folder.id, 'asked without the stored id (the person chose to make a new one), a new folder is made in Jobs');
  const elsewhere = await ask('member', { op: 'jobFolder', name: 'x', folder: 'id:private', subfolders: wanted() });
  check(elsewhere.status === 404 && elsewhere.body.error === 'outside', 'a stored id that was never inside the chosen folders is refused the same way');
  const items = office.items.length, n = dbx.calls.length;
  const chosen = await ask('member', { op: 'jobFolder', name: 'x', folder: 'id:jobs', subfolders: wanted() });
  check(chosen.status === 404 && chosen.body.error === 'outside' && chosen.body.error_description === elsewhere.body.error_description && office.items.length === items && !routesSince(n).includes('files/create_folder_v2') && !routesSince(n).includes('files/list_folder'),
    `a stored id that is a chosen folder itself (Jobs) is refused the same way, and nothing is listed or made in it (${chosen.status}, ${routesSince(n).join(', ')})`);
}

// ---------- What can't be made ----------
{
  const before = office.items.length;
  const file = await ask('member', { op: 'jobFolder', name: '315 Pine Street', subfolders: wanted() });
  check(file.status === 409 && file.body.error === 'file_in_the_way' && office.items.length === before, `a file where the folder goes: refused with a reason, nothing made (${file.body.error_description})`);
  const bad = await ask('member', { op: 'jobFolder', name: '77 Juniper Street', subfolders: [...wanted(), { key: 'x', name: 'a/b' }] });
  check(bad.status === 400 && bad.body.error === 'unwritable' && !at('/Jobs/77 Juniper Street').length, 'a subfolder name Dropbox can\'t take stops the request before anything is written');
  const dots = await ask('member', { op: 'jobFolder', name: '..', subfolders: [] });
  check(dots.status === 400 && office.items.length === before, '".." as a job folder\'s name is refused');
  const twice = await ask('member', { op: 'jobFolder', name: '77 Juniper Street', subfolders: [{ key: 'a', name: 'Plans' }, { key: 'b', name: 'plans' }] });
  check(twice.status === 400 && twice.body.error === 'invalid_request', 'two subfolders with one name are refused');
  const many = await ask('member', { op: 'jobFolder', name: '77 Juniper Street', subfolders: Array.from({ length: 21 }, (_, i) => ({ key: `k${i}`, name: `F${i}` })) });
  check(many.status === 400 && !at('/Jobs/77 Juniper Street').length, 'more than 20 subfolders are refused, which bounds the Dropbox calls one request can make');
  const path = await ask('member', { op: 'jobFolder', name: 'x', folder: 'id:jobs/../private', subfolders: [] });
  check(path.status === 400, 'a stored folder is named only by its id, never a path');
}

// ---------- The person's allowance ----------
{
  throttle = new Throttle(1, 0.0001);
  const first = await ask('member', { op: 'jobFolder', name: '40 Oak Avenue', subfolders: wanted() });
  const second = await ask('member', { op: 'jobFolder', name: '40 Oak Avenue', subfolders: wanted() });
  check(first.status === 200 && second.status === 429 && second.body.error === 'too_many_requests', 'making a job\'s folder counts against the person\'s allowance');
  throttle = new Throttle();
}

// ---------- The folders it makes come out of the person's allowance for folders ----------
{
  folders = new Throttle(3, 0.0001);
  const before = dbx.calls.length;
  const short = await ask('member', { op: 'jobFolder', name: '739 Bay Road', subfolders: wanted() });
  check(short.status === 429 && short.body.error === 'too_many_requests' && /Try again in/.test(short.body.error_description), `six folders to make with three left in the allowance: refused, saying when to try again (${short.status})`);
  check(!routesSince(before).includes('files/create_folder_v2') && !at('/Jobs/739 Bay Road').length, 'and nothing is made');
  const done = await ask('member', { op: 'jobFolder', name: '40 Oak Avenue', subfolders: wanted() });
  check(done.status === 200, 'a folder with nothing left to make costs none of it');
  folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);

  // a member looping new job names with twenty subfolders each, a request every two seconds for three minutes
  const subs = Array.from({ length: 20 }, (_, i) => ({ key: `s${i}`, name: `Sub ${i}` }));
  const minute: number[] = [];
  let made = 0, refused = 0;
  for (let i = 0; i < 90; i++) {
    const n = dbx.calls.length;
    const r = await ask('member', { op: 'jobFolder', name: `Loop ${i}`, subfolders: subs });
    if (r.status === 200) made++;
    else if (r.status === 429) refused++;
    if (i >= 60) minute.push(dbx.calls.length - n);
  }
  const calls = minute.reduce((a, b) => a + b, 0);
  check(made > 0 && refused > 0 && calls <= 800, `a loop making folders stays within about 800 Dropbox calls a minute: ${calls} in its third minute (${made} made, ${refused} refused)`);
  check(office.items.filter((i) => /^\/Jobs\/Loop \d+$/.test(i.path)).length === made && office.items.filter((i) => /^\/Jobs\/Loop \d+\/Sub \d+$/.test(i.path)).length === made * 20, 'a refused request made nothing: every folder made has all twenty subfolders');
}

// ---------- How many folders a looping member can make, and a normal burst ----------
{
  const subs = Array.from({ length: 20 }, (_, i) => ({ key: `s${i}`, name: `Sub ${i}` }));
  clock += 3600_000;
  throttle = new Throttle(); lookups = new Throttle(LOOKUP_BURST, LOOKUPS_PER_SECOND); folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);
  // an owner makes folders for six new jobs in a minute, twenty subfolders each
  const burst: number[] = [];
  // one after another as fast as they click (each request here is 2 seconds after the last): 6 × (the job's folder + 20)
  for (let i = 0; i < 6; i++) burst.push((await ask('admin', { op: 'jobFolder', name: `New job ${i}`, subfolders: subs })).status);
  check(burst.every((x) => x === 200) && FOLDER_BURST === 6 * 21, `an owner making six new jobs' folders with twenty subfolders each, one straight after another, is never refused (${burst.join(', ')}; FOLDER_BURST ${FOLDER_BURST})`);
  // a member looping new names, one request every 2 seconds, for five minutes
  const perMinute: number[] = [], callsPerMinute: number[] = [];
  for (let m = 0; m < 5; m++) {
    const items = office.items.length, calls = dbx.calls.length;
    for (let i = 0; i < 30; i++) await ask('member', { op: 'jobFolder', name: `Loop2 ${m}-${i}`, subfolders: subs });
    perMinute.push(office.items.length - items);
    callsPerMinute.push(dbx.calls.length - calls);
  }
  // New folder, looped the same way
  const mk: number[] = [];
  const mkItems = office.items.length;
  for (let i = 0; i < 150; i++) mk.push((await ask('other', { op: 'mkdir', folder: 'id:jobs', name: `Mk ${i}` })).status);
  const mkPerMinute = (office.items.length - mkItems) / 5;
  check(perMinute.slice(1).every((x) => x <= 42), `a looping member makes about what New folder allows: folders a minute ${perMinute.join(', ')} (New folder looped: ${mkPerMinute} a minute); Dropbox calls a minute ${callsPerMinute.join(', ')}`);
  check(callsPerMinute.every((x) => x <= 800), 'and stays within about 800 Dropbox calls a minute');
}

check(!dbx.deleteCalls.length && !dbx.calls.some((c) => /move|delete|copy/.test(c.route)), 'nothing asked Dropbox to move, copy or delete');
const tokens = dbx.issued();
check(replies.every((r) => !tokens.some((t) => r.includes(t))) && !logs.some((l) => tokens.some((t) => l.includes(t))), 'no reply and no log line holds a Dropbox token');

// ---------- The rules: the template, saving what was found, matching ----------
const db = seed() as FilesDb;
const t = jobTemplate(db)!;
const job = (id: string) => db.jobs.find((j) => j.id === id)!;
{
  check(t.name === '{address}' && t.subfolders.map((s) => s.name).join() === SUBS.join(), 'the sample data has a job folder template: {address}, with Plans, Photos, Contracts, Invoices and Bids');
  check(folderName(t, job('j12')) === '2243 Lincoln Way', 'its name for 2243 Lincoln is “2243 Lincoln Way”');
  const old = readyDb({ jobs: db.jobs, people: [], accounts: [] }) as FilesDb;
  check(Array.isArray(old.recordFolders) && !old.recordFolders.length && jobTemplate(old)?.name === '{address}', 'data saved before job folders loads with no job folders and the starter template');
  const two: FolderTemplate = { ...t, name: '{year} {name}' };
  check(folderName(two, job('j12')) === '2026 2243 Lincoln - Remodel' && folderName({ name: '{address} {year}' }, { ...job('j12'), start: '' }) === '2243 Lincoln Way', 'placeholders fill in, and an empty one leaves no stray space');
  check(/\{number\} isn't/.test(whyNotTemplate({ ...t, name: '{number} {address}' })), 'an unknown placeholder is refused, naming the ones there are');
  check(/can't contain \//.test(whyNotTemplate({ ...t, name: '{name}' }, { ...job('j12'), name: 'A/B' })), 'a job whose name makes a folder name Dropbox can\'t take is reported');
  check(/two subfolders called/.test(whyNotTemplate({ ...t, subfolders: [...t.subfolders, { id: 'x', name: 'plans', holds: '' }] })), 'two subfolders with one name are refused');
  const changed = putTemplate(db, { ...t, name: '{name}' });
  check(jobTemplate(changed)?.name === '{name}' && putTemplate(changed, jobTemplate(changed)!) === changed, 'saving the template changes it, and saving it unchanged writes nothing');

  const reply: JobFolderReply = { folder: { id: 'id:f', name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' }, made: true, subfolders: t.subfolders.map((s) => ({ key: s.id, folder: { id: `id:${s.id}`, name: s.name, path: `/Jobs/2243 Lincoln Way/${s.name}` }, made: true })) };
  const saved = saveJobFolder(db, job('j12'), reply);
  const rf = jobFolderOf(saved, job('j12'))!;
  check(rf.id === 'dropbox|jobs:j12' && rf.folderId === 'id:f' && rf.lastPath === '/Jobs/2243 Lincoln Way' && rf.subfolders.plans === 'id:plans', 'what was made is saved as the job\'s folder: ids, and the path it was seen at');
  check(saveJobFolder(saved, job('j12'), { ...reply, made: false, subfolders: reply.subfolders.map((s) => ({ ...s, made: false })) }) === saved, 'the same answer saved again (by this person or another) writes nothing');
  const req = jobFolderRequest(t, job('j12'), rf);
  check(req.folder === 'id:f' && req.subfolders.every((s) => s.id === `id:${s.key}`) && !jobFolderRequest(t, job('j12'), rf, true).folder, 'the next request names the folder and subfolders by their ids; a fresh one by the name only');
  const renamed = { ...job('j12'), name: 'Lincoln Way remodel', address: '2245 Lincoln Way' };
  check(jobFolderRequest(t, renamed, rf).folder === 'id:f', 'a job renamed in BuildTrack keeps its folder by id');

  const listing = [
    { kind: 'folder' as const, id: 'id:plans', name: 'Drawings', path: '/Jobs/2026/2243 Lincoln Way/Drawings', root: 'jobs' as const },
    { kind: 'folder' as const, id: 'id:photos', name: 'Photos', path: '/Jobs/2026/2243 Lincoln Way/Photos', root: 'jobs' as const },
    { kind: 'folder' as const, id: 'id:new-bids', name: 'BIDS', path: '/Jobs/2026/2243 Lincoln Way/BIDS', root: 'jobs' as const },
  ];
  const states = subfolderStates(t, rf, listing);
  const by = (k: string) => states.find((s) => s.sub.id === k)!;
  check(by('plans').state === 'renamed' && by('plans').folder?.name === 'Drawings' && by('photos').state === 'there' && by('contracts').state === 'missing' && by('bids').state === 'there', 'the tab reports Plans renamed Drawings (kept by id), Photos there, Contracts missing, Bids found by name');
  const seen = seenJobFolder(saved, job('j12'), t, { id: 'id:f', name: '2243 Lincoln Way', path: '/Jobs/2026/2243 Lincoln Way' }, listing);
  const after = jobFolderOf(seen, job('j12'))!;
  check(after.lastPath === '/Jobs/2026/2243 Lincoln Way' && after.subfolders.plans === 'id:plans' && after.subfolders.bids === 'id:new-bids' && after.subfolders.contracts === 'id:contracts', 'a listing moves lastPath to where the folder is now, adopts Bids by name, and keeps the others');
  check(seenJobFolder(seen, job('j12'), t, { id: 'id:f', name: '', path: '/Jobs/2026/2243 Lincoln Way' }, listing) === seen, 'the same listing seen again writes nothing');
  const made = saveJobFolder(seen, job('j12'), { ...reply, folder: { id: 'id:g', name: 'n', path: '/Jobs/n' }, subfolders: [] });
  check(JSON.stringify(jobFolderOf(made, job('j12'))!.subfolders) === '{}', 'a new folder made in place of one moved out keeps none of the old subfolder ids');

  // matching existing jobs to folders already in Jobs
  const folders = [
    { id: 'id:m1', name: '2243 Lincoln - Remodel', path: '/Jobs/2243 Lincoln - Remodel' },
    { id: 'id:m2', name: '1448 Elm Street', path: '/Jobs/1448 Elm Street' },
    { id: 'id:m3', name: '538 market', path: '/Jobs/538 market' },
    { id: 'id:m4', name: '40 Oak Avenue old', path: '/Jobs/40 Oak Avenue old' },
    { id: 'id:m5', name: '40 Oak Avenue new', path: '/Jobs/40 Oak Avenue new' },
    { id: 'id:m6', name: 'Unrelated', path: '/Jobs/Unrelated' },
  ];
  const s = suggestFolders(db, t, folders);
  const sug = (id: string) => s.find((x) => x.job.id === id)!;
  check(sug('j12').folder?.id === 'id:m1' && sug('j12').reason === 'name', 'a folder named as the job is suggested for it');
  check(sug('j11').folder?.id === 'id:m2' && sug('j11').reason === 'template', 'a folder with the template\'s name for the job is suggested');
  check(sug('j8').folder?.id === 'id:m3' && sug('j8').reason === 'address', 'a folder starting with the job\'s house number and street is suggested');
  check(!sug('j6').folder, 'two folders that fit one job as well as each other: no suggestion, the person picks');
  check(s.length === db.jobs.length && !s.some((x) => x.folder?.id === 'id:m6') && s.findIndex((x) => !x.folder) > s.findLastIndex((x) => x.folder), 'every job without a folder is listed, suggestions first, and nothing is suggested for a folder that fits no job');
  const linked = linkJobFolders(db, [{ job: job('j12'), folder: folders[0] }, { job: job('j11'), folder: folders[1] }]);
  check(jobFolderOf(linked, job('j12'))?.folderId === 'id:m1' && jobFolderOf(linked, job('j11'))?.folderId === 'id:m2' && linked.recordFolders.length === 2, 'accepting links each job to its folder, in one change');
  check(!suggestFolders(linked, t, folders).some((x) => x.job.id === 'j12' || x.folder?.id === 'id:m1'), 'a linked job and its folder are not offered again');
  check(/has a folder already/.test(whyNotLinkJobFolders(linked, [{ job: job('j12'), folder: folders[5] }])) && /chosen for two jobs/.test(whyNotLinkJobFolders(db, [{ job: job('j1'), folder: folders[5] }, { job: job('j2'), folder: folders[5] }])), 'a job with a folder, or one folder for two jobs, is refused');
  check(linkJobFolders(linked, [{ job: job('j12'), folder: folders[5] }]) === linked, 'and nothing is written');
}

// ---------- Two jobs never share a folder ----------
{
  const lincoln = job('j12');
  const twin = { ...lincoln, id: 'j12b', name: '2243 Lincoln - Kitchen', address: '2243 Lincoln Way' };
  const both = { ...db, jobs: [...db.jobs, twin] } as FilesDb;
  const reply = (id: string): JobFolderReply => ({ folder: { id, name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' }, made: false, subfolders: [] });
  const first = saveJobFolder(both, lincoln, reply('id:lw'));
  check(folderOwner(first, 'id:lw')?.id === 'j12', 'a folder\'s job is found by its id');
  check(/2243 Lincoln - Remodel/.test(whyNotSaveJobFolder(first, twin, reply('id:lw'))) && saveJobFolder(first, twin, reply('id:lw')) === first, 'Make folder for a second job that the template names the same never links the first job\'s folder: it says which job has it, and writes nothing');
  const pick = { id: 'id:lw', name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' };
  check(/already the folder of 2243 Lincoln - Remodel/.test(whyNotLinkJobFolders(first, [{ job: twin, folder: pick }])) && linkJobFolders(first, [{ job: twin, folder: pick }]) === first, 'Use this folder, picking a folder and the bulk list refuse it the same way, naming the job');
  check(jobFolderRequest(t, twin, undefined, false, { others: ['id:lw'] }).others?.join() === 'id:lw', 'a request names the folders other jobs have, so the server refuses one before writing');
  const distinct = distinctFolderName(first, t, twin, ['2243 Lincoln Way']);
  check(distinct === '2243 Lincoln Way - 2243 Lincoln - Kitchen', `the folder offered instead adds the job's own name (${distinct})`);
  const sameName = { ...twin, name: '2243 Lincoln Way' };
  check(distinctFolderName(first, t, sameName, ['2243 Lincoln Way']) === `2243 Lincoln Way - ${sameName.start}`, 'and its start date when its name adds nothing');
  check(jobFolderRequest(t, twin, undefined, false, { name: distinct }).name === distinct, 'and is asked for by that name');

  // a name that would take the folder's path past Dropbox's limit: the job's own name is shortened, and kept distinct
  const ok = (f: () => boolean) => { try { return f(); } catch (e) { console.log(`  · ${e}`); return false; } };
  const long = { ...twin, name: 'Kitchen, two baths and the back porch for the Hendersons, phase two of three, with the new garage and the studio over it, as agreed at the site in the spring with everyone there and signed' };
  const deep = '/Jobs/Active clients/Residential/2026/North of the river';
  const own = Rules.distinctFolderName(first, t, long, ['2243 Lincoln Way'], deep);
  check(ok(() => !!own && `${deep}/${own}`.length <= PATH_MAX && own.startsWith('2243 Lincoln Way - Kitchen, two baths') && own.endsWith('…') && !nameProblem(own)),
    `a suffix that would pass Dropbox's ${PATH_MAX} characters is shortened to fit (${`${deep}/${own}`.length}: “${own}”)`);
  const longer = { ...long, id: 'j12c', name: `${long.name} B` };
  const second = Rules.distinctFolderName(first, t, longer, ['2243 Lincoln Way', own], deep);
  check(ok(() => !!second && second !== own && `${deep}/${second}`.length <= PATH_MAX), `two long names that shorten alike still get different folders (“${second}”)`);
  const deeper = `/${'Clients '.repeat(30).trim()}`;
  check(ok(() => Rules.distinctFolderName(first, t, long, [], deeper) === '' && /shorter/.test(Rules.whyNoDistinctName(first, t, long, [], deeper))),
    `a Jobs folder so deep that no suffix fits: no Make button, and what to shorten (${ok(() => !!Rules.whyNoDistinctName) ? Rules.whyNoDistinctName(first, t, long, [], deeper) : 'none'})`);
}

// ---------- Link existing jobs: what was saved, when the data changed while the folders were read ----------
{
  const ok = (f: () => boolean) => { try { return f(); } catch (e) { console.log(`  · ${e}`); return false; } };
  const f = (id: string, name: string) => ({ id, name, path: `/Jobs/${name}` });
  const pairs = [{ job: job('j12'), folder: f('id:k1', '2243 Lincoln Way') }, { job: job('j11'), folder: f('id:k2', '1448 Elm Street') }, { job: job('j8'), folder: f('id:k3', '538 Market') }];
  // while the dialog read the chosen folders, someone else linked 2243 Lincoln to another folder, and 538 Market's folder to another job
  const meanwhile = linkJobFolders(linkJobFolders(db, [{ job: job('j12'), folder: f('id:k9', 'Lincoln') }]), [{ job: job('j1'), folder: pairs[2].folder }]);
  check(linkJobFolders(meanwhile, pairs) === meanwhile, 'the batch as the dialog chose it is refused whole by the data as it is now');
  const done = ok(() => !!Rules.linkExistingJobs) ? Rules.linkExistingJobs(meanwhile, pairs) : undefined;
  check(ok(() => done!.linked.map((p) => p.job.id).join() === 'j11' && jobFolderOf(done!.db, job('j11'))?.folderId === 'id:k2' && jobFolderOf(done!.db, job('j12'))?.folderId === 'id:k9' && done!.refused.length === 2),
    `Link saves the jobs it still can and none it can't (${done?.linked.map((p) => p.job.name).join(', ')} linked; ${done?.refused.map((r) => r.why).join(' ')})`);
  const said = done && Rules.linkReport(done, ['Old Barn: Dropbox can\'t be reached right now.']);
  check(ok(() => /^Linked 1 job\./.test(said!.problem) && /2243 Lincoln - Remodel has a folder already/.test(said!.problem) && /538 Market.*already the folder of/.test(said!.problem) && /Old Barn/.test(said!.problem)),
    `it says what was linked and why each other one wasn't (“${said?.problem}”)`);
  const none = ok(() => !!Rules.linkExistingJobs) ? Rules.linkExistingJobs(meanwhile, [pairs[0]]) : undefined;
  check(ok(() => none!.db === meanwhile && /^Nothing was linked/.test(Rules.linkReport(none!, []).problem)), `when nothing could be saved it says so, not “Linked” (“${none && Rules.linkReport(none, []).problem}”)`);
  const all = ok(() => !!Rules.linkExistingJobs) ? Rules.linkExistingJobs(db, pairs) : undefined;
  check(ok(() => all!.linked.length === 3 && Rules.linkReport(all!, []).problem === '' && /^Linked 3 jobs\./.test(Rules.linkReport(all!, []).note)), 'and when everything was saved it says how many');
}

// ---------- Subfolders found when a job is linked, so a template rename follows them ----------
{
  const entries = [
    { kind: 'folder' as const, id: 'id:x-plans', name: 'plans ', path: '/Jobs/X/plans ', root: 'jobs' as const },
    { kind: 'folder' as const, id: 'id:x-photos', name: 'Photos', path: '/Jobs/X/Photos', root: 'jobs' as const },
    { kind: 'file' as const, id: 'id:x-bids', name: 'Bids', path: '/Jobs/X/Bids', root: 'jobs' as const, size: 1, modified: '', thumbnail: false },
  ];
  const found = subfoldersFound(t, entries);
  check(JSON.stringify(found) === JSON.stringify({ plans: 'id:x-plans', photos: 'id:x-photos' }), `the template's subfolders found by name in a folder's listing (${JSON.stringify(found)})`);
  const x = { id: 'id:x', name: 'X', path: '/Jobs/X' };
  const linked = linkJobFolders(db, [{ job: job('j1'), folder: x, subfolders: found }]);
  check(jobFolderOf(linked, job('j1'))?.subfolders.plans === 'id:x-plans', 'linking stores them');
  const renamed = putTemplate(linked, { ...t, subfolders: t.subfolders.map((f) => (f.id === 'plans' ? { ...f, name: 'Drawings' } : f)) });
  const req = jobFolderRequest(jobTemplate(renamed)!, job('j1'), jobFolderOf(renamed, job('j1')));
  check(req.subfolders.find((w) => w.key === 'plans')?.id === 'id:x-plans', 'so Plans renamed Drawings in the template asks for the folder by its id, not for a new Drawings');
}

// ---------- Names ----------
{
  const hidden = ['a\u200Bb', 'a\u200Cb', 'a\u200Db', 'a\u2060b', '\uFEFFplan.pdf', 'soft\u00ADhyphen.pdf', '\u200B', 'x\u200D'];
  check(hidden.every((n) => /invisible/.test(nameProblem(n) ?? '')), `zero-width and invisible characters are refused with a reason (${hidden.filter((n) => !/invisible/.test(nameProblem(n) ?? '')).map((n) => JSON.stringify(n)).join(', ') || 'all'})`);
  const fine = ['👨‍👩‍👧 family.jpg', '🏳️‍🌈 flag.png', '👩🏽‍💻 desk.jpg', '2243 Lincoln Way', 'Planos – ñ.pdf', '图纸.pdf'];
  check(fine.every((n) => !nameProblem(n)), `ordinary names and emoji joined with a zero-width joiner are taken (${fine.filter((n) => nameProblem(n)).join(', ') || 'all'})`);
  check(/\{address\}/.test(whyNotFolderName(t, { ...job('j12'), address: '' })) && whyNotFolderName(t, job('j12')) === '', 'a job whose template name comes out empty says what to fill in');
  const sub = putTemplate(db, { ...t, subfolders: [...t.subfolders, { id: 'new-1', name: 'Permits', holds: '' }, { id: 'new-2', name: 'Plans 2', holds: '' }] });
  check(jobTemplate(sub)!.subfolders.slice(-2).map((f) => f.id).join() === 'permits,plans-2', 'a new template subfolder gets its id from its name when it is saved');
}

// ---------- Joiners where a script spells with them, and the other invisible characters ----------
{
  const ZWNJ = '\u200C', ZWJ = '\u200D', VS16 = '\uFE0F';
  const spelled: [string, string][] = [
    ['Persian خانه‌ها (houses)', `خانه${ZWNJ}ها`],
    ['Persian می‌خواهم (I want)', `می${ZWNJ}خواهم`],
    ['Sinhala ශ්‍රී (Sri)', `ශ්${ZWJ}රී`],
    ['Hindi half form क्‍ष', `क्${ZWJ}ष`],
    ['Hindi visible virama क्‌ष', `क्${ZWNJ}ष`],
    ['Malayalam കാര്‍ത്തിക (chillu inside a word)', `കാര്${ZWJ}ത്തിക`],
    ['Malayalam ക്‌ക (no conjunct)', `ക്${ZWNJ}ക`],
    ['Persian in a file name', `2243 Lincoln - خانه${ZWNJ}ها.pdf`],
  ];
  const takenBad = spelled.filter(([, n]) => nameProblem(n));
  check(!takenBad.length, `joiners between two letters of a script that spells with them are taken (${takenBad.map(([w]) => w).join(', ') || spelled.map(([w]) => w).join(', ')})`);
  const stray: [string, string][] = [
    ['at the start', `${ZWNJ}خانه`], ['at the end', `خانه${ZWNJ}`], ['at the end of a Malayalam word (old chillu)', `ന്${ZWJ}`], ['doubled', `خانه${ZWNJ}${ZWNJ}ها`],
    ['between Latin letters (German Auf‌lage)', `Auf${ZWNJ}lage`], ['Persian letter then Latin', `خانه${ZWNJ}a`], ['Latin then Devanagari', `a${ZWJ}क`], ['before a space', `خانه${ZWNJ} ها`], ['after a space', `خانه ${ZWNJ}ها`],
    ['before a dot', `خانه${ZWNJ}.pdf`], ['between two scripts that use them', `क्${ZWJ}ര`], ['between digits', `1${ZWNJ}2`], ['© ZWJ ™', `Smith ©${ZWJ}™`], ['emoji ZWJ ©', `👩${ZWJ}©`], ['© ZWJ emoji', `©${ZWJ}👩`],
  ];
  const strayTaken = stray.filter(([, n]) => !/invisible/.test(nameProblem(n) ?? ''));
  check(!strayTaken.length, `joiners anywhere else are refused (${strayTaken.map(([w]) => w).join(', ') || stray.map(([w]) => w).join(', ')})`);
  const hidden: [string, string][] = [['U+200E', '\u200E'], ['U+200F', '\u200F'], ['U+061C', '\u061C'], ['U+2061', '\u2061'], ['U+2062', '\u2062'], ['U+2063', '\u2063'], ['U+2064', '\u2064'], ['U+034F', '\u034F'], ['U+180E', '\u180E'], ['U+3164', '\u3164'], ['U+E0000', '\u{E0000}'], ['U+E0041', '\u{E0041}'], ['U+E007F', '\u{E007F}'], ['U+FE0F', VS16]];
  const passing = hidden.filter(([, c]) => [`Pl${c}ans`, `${c}Plans`, `plan${c}.pdf`].some((n) => !nameProblem(n)));
  check(!passing.length, `the other invisible characters are refused, at the start, inside and before an extension (${passing.map(([w]) => w).join(', ') || 'all'})`);
  const emoji: [string, string][] = [['❤️ with its selector', `Job ❤${VS16}`], ['🏳️‍🌈', `🏳${VS16}${ZWJ}🌈`], ['👩‍⚕️', `👩${ZWJ}⚕${VS16} nurse.jpg`], ['👁️‍🗨️', `👁${VS16}${ZWJ}🗨${VS16}`], ['🧑‍🦰', `🧑${ZWJ}🦰`], ['keycap #️⃣', `#${VS16}\u20E3 Lot`], ['©️ as an emoji', `©${VS16} 2026`]];
  const emojiBad = emoji.filter(([, n]) => nameProblem(n));
  check(!emojiBad.length, `emoji with their selector and joiners are still taken (${emojiBad.map(([w]) => w).join(', ') || 'all'})`);
  const lone: [string, string][] = [['after a letter', `Plans${VS16}`], ['after a digit', `Lot 1${VS16}`], ['doubled after an emoji', `❤${VS16}${VS16}`]];
  const loneTaken = lone.filter(([, n]) => !nameProblem(n));
  check(!loneTaken.length, `a variation selector that doesn't follow an emoji is refused (${loneTaken.map(([w]) => w).join(', ') || 'all'})`);
}

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
