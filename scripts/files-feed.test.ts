// Fresh names end to end: the Files service's `changes` (src/files-server/feed.ts) on the fake
// Dropbox's change feed (scripts/fake-dropbox.ts), and the Files plugin's applyChanges and
// relinkFile (src/plugins/files/files.ts) applied to what it answers, as the app does. Dropbox's
// side is staged the way people change it: rename, move, move out, delete, restore, save anew.
// Run with `node scripts/agent-test.mjs scripts/files-feed.test.ts` (part of `npm run test:agent`).
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import { FEED_PAGES, LOOKUPS_MAX, forgetCursors } from '../src/files-server/feed';
import { WATCHED_MAX, type DropboxFile, type FileChange } from '../src/files-server/api';
import { givenDescription } from '../src/core/history/described';
import * as F from '../src/plugins/files/files';
import type { FileRef, FilesDb } from '../src/plugins/files/types';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox } from './fake-dropbox';
import { onward } from '../api/dropbox/callback.js';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};
const logs: string[] = [];
console.error = (...a: unknown[]) => void logs.push(format(...a));
const showLogs = () => process.stdout.write(logs.join('\n') + '\n');

// ---------- A company, connected to a Dropbox with Jobs and Customers chosen ----------
const COMPANY = 'company-a';
const sb = new FakeSupabase((fn) => (fn === 'company_team' ? [] : null));
for (const who of ['owner', 'member']) sb.roles.set(`${COMPANY}:u-${who}`, who as 'owner' | 'member');
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  sb.by = `u-${who}`;
  sb.companies = [{ id: COMPANY, name: 'A', created_at: '2026-11-01' }];
  return { sb: sb.client, claims: { sub: `u-${who}`, email: `${who}@example.com` } };
};
const dbx = new FakeDropbox();
dbx.pageSize = 2;
const acct = dbx.add({
  account_id: 'dbid:AAOffice', name: 'Acme Office', email: 'office@example.com', rootNs: '1001', homeNs: '1001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:jobs', path: '/Jobs' }, { tag: 'folder', id: 'id:lincoln', path: '/Jobs/Lincoln' }, { tag: 'folder', id: 'id:plans', path: '/Jobs/Lincoln/Plans' },
    { tag: 'folder', id: 'id:elm', path: '/Jobs/Elm' }, { tag: 'folder', id: 'id:cust', path: '/Customers' }, { tag: 'folder', id: 'id:harper', path: '/Customers/Harper' },
    { tag: 'folder', id: 'id:private', path: '/Private' },
    { tag: 'file', id: 'id:a101', path: '/Jobs/Lincoln/Plans/A101.pdf', size: 2_400_000, modified: '2026-11-12T09:30:00Z' },
    { tag: 'file', id: 'id:a201', path: '/Jobs/Lincoln/Plans/A201.pdf', size: 3_100_000, modified: '2026-11-12T09:31:00Z' },
    { tag: 'file', id: 'id:permit', path: '/Jobs/Lincoln/Permit.pdf', size: 190_000, modified: '2026-10-21T11:05:00Z' },
    { tag: 'file', id: 'id:photo', path: '/Jobs/Elm/Site 01.jpg', size: 2_000_000, modified: '2026-11-11T15:00:00Z' },
    { tag: 'file', id: 'id:scope', path: '/Jobs/Elm/Scope.docx', size: 64_000, modified: '2026-09-30T08:00:00Z' },
    { tag: 'file', id: 'id:contract', path: '/Customers/Harper/Contract.pdf', size: 412_000, modified: '2026-10-02T16:20:00Z' },
    { tag: 'file', id: 'id:payroll', path: '/Private/payroll 2026.pdf', size: 99_000 },
  ],
});
const env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: Buffer.alloc(32, 9).toString('base64') };
let clock = Date.parse('2026-11-29T12:00:00Z');
const tick = () => (clock += 61_000);
const taken: string[] = [];
const replies: string[] = [];
async function ask(who: string, body: unknown) {
  const res = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', {
    method: 'POST', headers: { authorization: `Bearer tok-${who}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env, { signIn, fetch: dbx.fetch, now: () => clock, sleep: async () => {}, throttle: { take: (w) => (taken.push(w), 0) } });
  const text = await res.text();
  replies.push(text);
  return { status: res.status, body: JSON.parse(text) as any };
}
{
  const start = await ask('owner', { op: 'start' });
  const page = new URL(onward((dbx.authorize(start.body.url, acct.account_id) as { redirect: string }).redirect));
  await ask('owner', { op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  const roots = await ask('owner', { op: 'roots', roots: { jobs: 'id:jobs', customers: 'id:cust' } });
  if (roots.status !== 200) showLogs();
  check(roots.status === 200 && !!roots.body.connection?.roots.customers, `connected, with Jobs and Customers chosen (${roots.status} ${JSON.stringify(roots.body).slice(0, 300)})`);
}

// ---------- The app's data: five Dropbox files tagged, two linked ----------
const fact = async (id: string): Promise<DropboxFile> => (await ask('member', { op: 'file', id })).body.entry;
let db = { fileTags: [{ id: 'tag-plans', name: 'Plans', color: 'blue', description: '' }], fileTaggings: [], fileLinks: [], fileRefs: [] } as unknown as FilesDb;
const subject = (f: DropboxFile) => ({ id: F.dropboxRefId(f.id), name: f.name, ref: F.refOf(f) });
for (const id of ['id:a101', 'id:a201', 'id:permit', 'id:photo', 'id:scope', 'id:contract']) db = F.tagFiles(db, [subject(await fact(id))], ['tag-plans']);
db = { ...db, fileLinks: ['id:scope', 'id:a101'].map((id) => ({ id: F.linkId(F.dropboxRefId(id), { collection: 'jobs', id: 'j1' }), file: F.dropboxRefId(id), to: { collection: 'jobs', id: 'j1' } })) };
const refOf = (id: string): FileRef | undefined => db.fileRefs.find((r) => r.id === F.dropboxRefId(id));
const routes = (from: number) => dbx.calls.slice(from).map((c) => c.route);
const metadataOf = (from: number) => dbx.calls.slice(from).filter((c) => c.route === 'files/get_metadata').map((c) => JSON.parse(c.body).path as string);
/** What the app does when Files opens: ask with every watched file, and apply the answer. */
async function refresh(first: string[] = []) {
  const from = dbx.calls.length;
  const r = await ask('member', { op: 'changes', refs: F.watchedFiles(db, first) });
  const before = db;
  if (r.status === 200) db = F.applyChanges(db, r.body.changes);
  return { ...r, from, wrote: db !== before, before };
}
const changeOf = (r: { body: { changes: FileChange[] } }, id: string) => r.body.changes.find((c) => (c.kind === 'seen' ? c.file.id : c.id) === id);

// ---------- Cold start: fresh cursors, then every file looked up by id ----------
{
  const r = await refresh();
  const looked = metadataOf(r.from);
  check(r.status === 200 && routes(r.from).filter((x) => x === 'files/list_folder/get_latest_cursor').length === 2 && !routes(r.from).includes('files/list_folder/continue'),
    'a cold instance starts one recursive cursor per chosen folder (get_latest_cursor) and reads no changes');
  check(['id:a101', 'id:a201', 'id:permit', 'id:photo', 'id:scope', 'id:contract'].every((id) => looked.includes(id)) && r.body.changes.length === 6 && r.body.changes.every((c: FileChange) => c.kind === 'seen'),
    `and looks up each watched file by id: ${r.body.changes.length} seen`);
  const lc = dbx.calls.slice(r.from).find((c) => c.route === 'files/list_folder/get_latest_cursor')!;
  check(JSON.stringify(JSON.parse(lc.body)) === JSON.stringify({ path: 'id:jobs', recursive: true }) || JSON.stringify(JSON.parse(lc.body)) === JSON.stringify({ path: 'id:cust', recursive: true }), `get_latest_cursor is sent exactly {path, recursive: true} (${lc.body})`);
  check(!r.wrote, 'nothing changed, so applying the answer writes nothing');
  check(taken.length > 0 && taken.at(-1) === `${COMPANY}:u-member`, 'changes counts against the person\'s throttle, once per request');
  const again = await refresh();
  check(!routes(again.from).some((x) => x.startsWith('files/list_folder')) && metadataOf(again.from).every((p) => p === 'id:jobs' || p === 'id:cust'),
    `asked again within a minute: the feed isn't read and no file is looked up again (only the chosen folders: ${metadataOf(again.from).join(', ')})`);
}

// ---------- Rename ----------
{
  dbx.rename(acct, '/Jobs/Lincoln/Plans/A101.pdf', 'A101 rev B.pdf');
  tick();
  const r = await refresh();
  const c = changeOf(r, 'id:a101');
  check(routes(r.from).filter((x) => x === 'files/list_folder/continue').length === 2 && !metadataOf(r.from).includes('id:a101'),
    'a minute on, the feed is read (one continue per chosen folder) and the renamed file needs no lookup: the feed carries its id');
  check(c?.kind === 'seen' && c.file.name === 'A101 rev B.pdf' && refOf('id:a101')?.name === 'A101 rev B.pdf' && refOf('id:a101')?.path === '/Jobs/Lincoln/Plans/A101 rev B.pdf',
    `renamed in Dropbox: its fileRef has the new name and path (${refOf('id:a101')?.path})`);
  check(db.fileTaggings === r.before.fileTaggings && db.fileLinks === r.before.fileLinks && givenDescription(db) === 'Updated the Dropbox details of A101 rev B.pdf', 'tags and links are untouched, and History reads "Updated the Dropbox details of A101 rev B.pdf"');
}

// ---------- Move within the chosen folders, from one to another, and a folder renamed ----------
{
  dbx.move(acct, '/Jobs/Elm/Site 01.jpg', '/Customers/Harper/Site 01.jpg');
  tick();
  await refresh();
  check(refOf('id:photo')?.path === '/Customers/Harper/Site 01.jpg' && !refOf('id:photo')?.missing, `moved from Jobs to Customers: the new path (${refOf('id:photo')?.path})`);
  dbx.rename(acct, '/Jobs/Lincoln', '2243 Lincoln');
  tick();
  const r = await refresh();
  check(refOf('id:a201')?.path === '/Jobs/2243 Lincoln/Plans/A201.pdf' && refOf('id:permit')?.path === '/Jobs/2243 Lincoln/Permit.pdf' && !r.body.changes.some((c: FileChange) => c.kind === 'gone'),
    'a folder renamed: every watched file in it gets its new path, none is called missing');
}

// ---------- Moved out of the chosen folders: gone, and nothing about where ----------
{
  dbx.move(acct, '/Customers/Harper/Contract.pdf', '/Private/Contract (signed).pdf');
  tick();
  const r = await refresh();
  const c = changeOf(r, 'id:contract');
  const text = replies.at(-1)!;
  check(c?.kind === 'gone' && !c.candidate && metadataOf(r.from).includes('id:contract'), 'moved out: the feed shows only a deletion, the lookup by id finds it outside, and it is reported gone');
  check(!/Private|signed/.test(text) && Object.keys(c!).sort().join() === 'id,kind,since', `the reply says nothing about where it went (${JSON.stringify(c)})`);
  check(!metadataOf(r.from).some((p) => p.startsWith('/Private')), 'and no Dropbox call names a path outside the chosen folders');
  check(!!refOf('id:contract')?.missing && refOf('id:contract')?.path === '/Customers/Harper/Contract.pdf' && db.fileTaggings.some((t) => t.file === 'dropbox:id:contract'),
    'its fileRef is marked missing and keeps where it was last seen; its tag stays');
  dbx.move(acct, '/Private/Contract (signed).pdf', '/Customers/Harper/Contract.pdf');
  tick();
  await refresh();
  check(!refOf('id:contract')?.missing, 'moved back in: the mark clears');
}

// ---------- Deleted, then restored ----------
let since = '';
{
  dbx.remove(acct, '/Jobs/2243 Lincoln/Permit.pdf');
  tick();
  const r = await refresh();
  since = refOf('id:permit')?.missing?.since ?? '';
  check(changeOf(r, 'id:permit')?.kind === 'gone' && since === new Date(clock).toISOString() && metadataOf(r.from).includes('id:permit'), `deleted: looked up by id first, then marked missing since ${since}`);
  tick();
  const quiet = await refresh();
  check(!quiet.wrote && refOf('id:permit')?.missing?.since === since, 'a later refresh writes nothing and keeps when it went missing');
  dbx.restore(acct, 'id:permit');
  tick();
  const back = await refresh();
  check(changeOf(back, 'id:permit')?.kind === 'seen' && !refOf('id:permit')?.missing && refOf('id:permit')?.path === '/Jobs/2243 Lincoln/Permit.pdf', 'restored in Dropbox: seen in the feed, and the mark clears');
}

// ---------- A folder deleted: one deletion for everything in it ----------
{
  dbx.remove(acct, '/Jobs/2243 Lincoln/Plans');
  tick();
  const r = await refresh();
  check(['id:a101', 'id:a201'].every((id) => changeOf(r, id)?.kind === 'gone' && !!refOf(id)?.missing), 'a folder deleted: both watched files in it are looked up and marked missing');
  dbx.restore(acct, 'id:plans');
  tick();
  await refresh();
  check(['id:a101', 'id:a201'].every((id) => !refOf(id)?.missing), 'and restored, both come back');
}

// ---------- Deleted, then a new file made with the same name: "Is this the same file?" ----------
{
  dbx.remove(acct, '/Jobs/2243 Lincoln/Plans/A201.pdf');
  tick();
  await refresh();
  const first = refOf('id:a201')?.missing;
  acct.items.push({ tag: 'file', id: 'id:a201-new', path: '/Jobs/2243 Lincoln/Plans/A201.pdf', size: 3_200_000, modified: '2026-11-29T08:00:00Z' });
  tick();
  const r = await refresh();
  const c = changeOf(r, 'id:a201');
  check(!!first && !first.candidate && c?.kind === 'gone' && c.candidate?.id === 'id:a201-new' && refOf('id:a201')?.missing?.candidate === 'id:a201-new' && refOf('id:a201')?.missing?.since === first.since,
    'deleted, then a new file with its name made in its folder: still missing (since unchanged), with the new file as the candidate');
}

// ---------- Saved anew (same name, same folder, new id), and relinked ----------
{
  dbx.replace(acct, '/Jobs/Elm/Scope.docx', 'id:scope-v2', { size: 70_000, modified: '2026-11-29T09:00:00Z' });
  tick();
  const r = await refresh();
  const c = changeOf(r, 'id:scope');
  check(c?.kind === 'gone' && c.candidate?.id === 'id:scope-v2' && c.candidate.name === 'Scope.docx', 'replaced by a file with the same name: gone, with that file as the candidate');
  check(!F.whyNotRelink(db, 'dropbox:id:scope', F.refOf(c!.kind === 'gone' ? c.candidate! : (undefined as never))), 'and it may be relinked');
  const to = F.refOf((c as Extract<FileChange, { kind: 'gone' }>).candidate!);
  const before = db;
  db = F.relinkFile(db, 'dropbox:id:scope', to);
  const old = (x: { id: string; file?: string }) => x.id.startsWith('dropbox:id:scope|') || x.id === 'dropbox:id:scope' || x.file === 'dropbox:id:scope';
  check(db.fileTaggings.some((t) => t.id === 'dropbox:id:scope-v2|tag:tag-plans') && db.fileLinks.some((l) => l.id === 'dropbox:id:scope-v2|jobs:j1') && refOf('id:scope-v2')?.size === 70_000,
    'relinking moves its tag and its link to the new id, and keeps the new file\'s facts');
  check(![...db.fileTaggings, ...db.fileLinks, ...db.fileRefs].some(old), 'and leaves no tagging, link or fileRef for the old id');
  check(db.fileTaggings.length === before.fileTaggings.length && db.fileLinks.length === before.fileLinks.length, 'no tag or link is lost or doubled');
  check(givenDescription(db) === 'Moved the tags and links of “Scope.docx” to the file now in its place in /Jobs/Elm', `History reads "${givenDescription(db)}"`);
  check(F.relinkFile(db, 'dropbox:id:scope', to) === db, 'relinking again changes nothing');
  check(F.whyNotRelink(before, 'dropbox:id:scope', { ...to, name: 'Other.docx' }) !== '' && F.whyNotRelink(before, 'dropbox:id:scope', { ...to, path: '/Jobs/Other/Scope.docx' }) !== '' && F.whyNotRelink(before, 'dropbox:id:a101', to) !== '',
    'a file with another name, in another folder, or for a file that isn\'t missing is refused');
  tick();
  const next = await refresh();
  const watched = F.watchedFiles(db).map((f) => f.id);
  check(next.status === 200 && watched.includes('id:scope-v2') && !watched.includes('id:scope'), 'the app now asks about the new id, not the old one');
}

// ---------- A forged request: a file and a path outside the chosen folders ----------
{
  const r = await ask('member', { op: 'changes', refs: [{ id: 'id:payroll', path: '/Private/payroll 2026.pdf' }] });
  const from = dbx.calls.length;
  forgetCursors();
  const cold = await ask('member', { op: 'changes', refs: [{ id: 'id:payroll', path: '/Private/payroll 2026.pdf' }] });
  check(r.status === 200 && changeOf(cold, 'id:payroll')?.kind === 'gone' && !changeOf(cold, 'id:payroll')?.candidate && !JSON.stringify(cold.body).includes('payroll 2026'),
    'a file outside the chosen folders is reported gone, exactly as a deleted one, with nothing about it');
  check(!metadataOf(from).some((p) => p.startsWith('/')), `a path sent from outside the chosen folders is never asked about (${metadataOf(from).join(', ')})`);
}

// ---------- An expired cursor (409 reset) ----------
{
  forgetCursors();
  await refresh(); // a fresh cursor, every file checked
  dbx.expireCursors();
  dbx.rename(acct, '/Customers/Harper/Site 01.jpg', 'Kitchen demo.jpg');
  tick();
  const r = await refresh();
  check(r.status === 200 && routes(r.from).includes('files/list_folder/continue') && routes(r.from).filter((x) => x === 'files/list_folder/get_latest_cursor').length === 2,
    'an expired cursor: continue answers reset, and each folder starts over from a fresh cursor');
  check(refOf('id:photo')?.name === 'Kitchen demo.jpg' && metadataOf(r.from).includes('id:photo'), 'and every watched file is looked up by id again, so the rename made before it is found');
}

// ---------- More changes than one request reads ----------
{
  for (let n = 1; n <= 30; n++) acct.items.push({ tag: 'file', id: `id:bulk${n}`, path: `/Jobs/Elm/bulk ${String(n).padStart(2, '0')}.pdf` });
  dbx.rename(acct, '/Jobs/Elm/Scope.docx', 'zz Scope.docx');
  const per: number[] = [];
  const more: boolean[] = [];
  for (let i = 0; i < 5; i++) {
    tick();
    const r = await refresh();
    per.push(routes(r.from).filter((x) => x === 'files/list_folder/continue').length);
    more.push(r.body.more);
    if (!r.body.more) break;
  }
  // 32 entries in Jobs (1 deletion, 31 files) at 2 a page is 16 pages; Customers has none
  check(per[0] === FEED_PAGES + 1 && more.slice(0, -1).every(Boolean) && more.at(-1) === false && per.reduce((a, b) => a + b) === 16 + more.length,
    `a feed of 16 pages is read ${FEED_PAGES} pages a request and continued next time (continue calls per request: ${per.join(', ')}; more: ${more.join(', ')})`);
  check(refOf('id:scope-v2')?.name === 'zz Scope.docx', 'and the rename in it is applied');
}

// ---------- More files than one request looks up ----------
{
  forgetCursors();
  const ghosts = Array.from({ length: LOOKUPS_MAX + 50 }, (_, n) => ({ id: `id:ghost${n}`, path: '' }));
  const from = dbx.calls.length;
  const r = await ask('member', { op: 'changes', refs: ghosts });
  const first = metadataOf(from).filter((p) => p.startsWith('id:ghost')).length;
  const mid = dbx.calls.length;
  const r2 = await ask('member', { op: 'changes', refs: ghosts });
  const second = metadataOf(mid).filter((p) => p.startsWith('id:ghost')).length;
  check(first === LOOKUPS_MAX && r.body.more === true && second === 50 && r2.body.more === false, `${ghosts.length} unchecked files: ${first} looked up, then the other ${second} by the next request`);
}

// ---------- A chosen folder that can't be reached: nothing is called gone ----------
{
  forgetCursors();
  const saved = acct.items;
  acct.items = acct.items.filter((i) => i.id !== 'id:cust');
  const r = await refresh();
  check(r.status === 200 && !r.body.changes.some((c: FileChange) => c.kind === 'gone') && !refOf('id:photo')?.missing, 'with Customers unreachable, its files are not marked missing');
  acct.items = saved;
}

// ---------- applyChanges: twice, and two people at once ----------
{
  const facts = (id: string, name: string, path: string): DropboxFile => ({ kind: 'file', id, name, path, root: 'jobs', size: 1, modified: '2026-11-29T00:00:00Z', thumbnail: false });
  const changes: FileChange[] = [{ kind: 'seen', file: facts('id:a101', 'Renamed.pdf', '/Jobs/Renamed.pdf') }, { kind: 'gone', id: 'id:a201', since: '2026-11-29T10:00:00.000Z' }];
  const once = F.applyChanges(db, changes);
  check(once !== db && F.applyChanges(once, changes) === once, 'applyChanges run twice changes nothing the second time');
  const later: FileChange[] = [{ kind: 'gone', id: 'id:a201', since: '2026-11-29T10:05:00.000Z' }];
  check(F.applyChanges(once, later) === once, 'the same file found gone again, at another time, writes nothing (two people refreshing converge)');
  check(F.applyChanges(once, [{ kind: 'seen', file: facts('id:nobody', 'x.pdf', '/Jobs/x.pdf') }, { kind: 'gone', id: 'id:nobody2', since: 'x' }]) === once, 'a file with no tag or link gets no fileRef');
  check(once.fileTaggings === db.fileTaggings && once.fileLinks === db.fileLinks, 'applyChanges never touches tags or links');
}

// ---------- The request ----------
{
  const bad = [
    { op: 'changes' }, { op: 'changes', refs: 'id:a101' }, { op: 'changes', refs: [{ id: '/Jobs/x.pdf', path: '' }] }, { op: 'changes', refs: [{ id: 'id:x/../y', path: '' }] },
    { op: 'changes', refs: [{ id: 'id:a101', path: 'Jobs/x.pdf' }] }, { op: 'changes', refs: [{ id: 'id:a101', path: 7 }] },
    { op: 'changes', refs: Array.from({ length: WATCHED_MAX + 1 }, () => ({ id: 'id:a101', path: '' })) },
  ];
  let refused = 0;
  for (const body of bad) if ((await ask('member', body)).status === 400) refused++;
  check(refused === bad.length, `malformed requests are refused before anything runs (${refused} of ${bad.length})`);
  const extra = await ask('member', { op: 'changes', refs: [{ id: 'id:a101', path: '', secret: 'x' }], cursor: 'mine' });
  check(extra.status === 200, 'fields the operation doesn\'t take are dropped, not used (no cursor can be sent)');
  check(!replies.some((t) => /cursor\.|sl\.access|refresh\./.test(t)) && !logs.some((l) => /cursor\.[\w-]{10}/.test(l)), 'no reply holds a cursor or a token, and no log line a cursor');
  const allowed = new Set(['oauth2/token', '/oauth2/token', 'users/get_current_account', 'files/get_metadata', 'files/list_folder/get_latest_cursor', 'files/list_folder/continue']);
  const used = [...new Set(dbx.calls.map((c) => c.route))].filter((r) => !allowed.has(r));
  check(used.length === 0 && dbx.deleteCalls.length === 0, `the feed uses only get_metadata, get_latest_cursor and continue (others: ${used.join(', ') || 'none'})`);
}

// ---------- Perf: applyChanges on 2,000 fileRefs and 500 changes ----------
{
  let big = { ...db, fileRefs: [] as FileRef[], fileTaggings: [] as FilesDb['fileTaggings'] } as FilesDb;
  const refs: FileRef[] = [];
  for (let n = 0; n < 2000; n++) refs.push({ id: `dropbox:id:p${n}`, name: `P${n}.pdf`, path: `/Jobs/J${n % 40}/P${n}.pdf`, size: n, modified: '2026-11-01T00:00:00Z' });
  big = { ...big, fileRefs: refs, fileTaggings: refs.map((r) => ({ id: F.taggingId(r.id, 'tag-plans'), file: r.id, tag: 'tag-plans' })) };
  const changes: FileChange[] = Array.from({ length: 500 }, (_, n) => (n % 2
    ? { kind: 'seen', file: { kind: 'file', id: `id:p${n * 4}`, name: `Q${n}.pdf`, path: `/Jobs/Q/Q${n}.pdf`, root: 'jobs', size: n, modified: '2026-11-02T00:00:00Z', thumbnail: false } }
    : { kind: 'gone', id: `id:p${n * 4}`, since: '2026-11-29T00:00:00.000Z' }));
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    F.applyChanges(big, changes);
    times.push(performance.now() - t);
  }
  const median = times.sort((a, b) => a - b)[2];
  check(median < 50, `applyChanges on 2,000 fileRefs and 500 changes: median ${median.toFixed(1)} ms of 5 (limit 50 ms)`);
}

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
