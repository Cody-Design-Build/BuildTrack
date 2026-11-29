// The folder check end to end: what doesn't fit a job's folder (src/plugins/files/check.ts), the
// company's check through /api/files (`check`, src/files-server/check.ts) on scripts/fake-supabase.ts
// and scripts/fake-dropbox.ts, each fix applied and the check run again, ignoring, and what it costs
// in Dropbox calls. Run with `node scripts/agent-test.mjs scripts/files-check.test.ts` (part of
// `npm run test:agent`).
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import { CHECK_MAX, type CheckReply, type FolderLook } from '../src/files-server/api';
import { LOOKUP_BURST, LOOKUPS_PER_SECOND, Throttle } from '../src/files-server/throttle';
import { CHECK_BURST, CHECK_PER_SECOND } from '../src/files-server/check';
import { FOLDER_BURST, FOLDERS_PER_SECOND } from '../src/files-server/folders';
import { givenDescription } from '../src/core/history/described';
import { readyDb } from '../src/seed';
import type { Job } from '../src/data';
import { folderCheck, ignoreFinding, ignoredKeys, readFolders, sharedWith, suggestSubfolder, summary, unignoreFinding, useAsSubfolder, whyNotUseAs, type Finding, type Listing } from '../src/plugins/files/check';
import { folderName, folderOwner, jobFolderOf, jobFolderRequest, jobTemplate, linkJobFolders, saveJobFolder, suggestFolders } from '../src/plugins/files/folders';
import { sameName } from '../src/files-server/names';
import type { Folder } from '../src/files-server/api';
import { relinkFile } from '../src/plugins/files/files';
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

// ---------- One company, its Dropbox with Jobs and Customers chosen ----------
const A = 'company-a';
const sb = new FakeSupabase((fn) => (fn === 'company_team' ? [] : null));
for (const who of ['admin', 'member']) sb.roles.set(`${A}:u-${who}`, who === 'admin' ? 'admin' : 'member');
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  sb.by = `u-${who}`;
  sb.companies = [{ id: A, name: A, created_at: '2026-11-01' }];
  return { sb: sb.client, claims: { sub: `u-${who}`, email: `${who}@example.com` } };
};
const dbx = new FakeDropbox();
dbx.pageSize = 2000;
const file = (id: string, path: string) => ({ tag: 'file' as const, id, path, size: 1000, modified: '2026-11-01T00:00:00Z' });
const folder = (id: string, path: string) => ({ tag: 'folder' as const, id, path });
const office = dbx.add({
  account_id: 'dbid:AACheck', name: 'Office Files', email: 'files@example.com', rootNs: '7001', homeNs: '7001', homePath: '',
  items: [
    folder('id:jobs', '/Jobs'), folder('id:customers', '/Customers'), folder('id:private', '/Private'),
    // a folder that fits the template
    folder('id:lincoln', '/Jobs/2243 Lincoln Way'), ...['Plans', 'Photos', 'Contracts', 'Invoices', 'Bids'].map((n) => folder(`id:lincoln-${n.toLowerCase()}`, `/Jobs/2243 Lincoln Way/${n}`)),
    // one made by hand: Drawings for Plans, Permits beside them, three loose files
    folder('id:elm', '/Jobs/1448 Elm'), folder('id:elm-drawings', '/Jobs/1448 Elm/Drawings'), folder('id:elm-photos', '/Jobs/1448 Elm/Photos'), folder('id:elm-permits', '/Jobs/1448 Elm/Permits'),
    file('id:elm-a101', '/Jobs/1448 Elm/A101 Floor plan.pdf'), file('id:elm-site', '/Jobs/1448 Elm/Site 01.jpg'), file('id:elm-scope', '/Jobs/1448 Elm/Scope of work.docx'),
    file('id:elm-old', '/Jobs/1448 Elm/Photos/Before.jpg'),
    // a job's folder filed under the customer instead of in Jobs
    folder('id:harper', '/Customers/Harper'), folder('id:market', '/Customers/Harper/538 Market'),
    // a job's folder moved out of the chosen folders, with a private file beside it
    folder('id:secret', '/Private/697 Ridge'), file('id:payroll', '/Private/payroll.pdf'),
    // a folder that fits a job with none
    folder('id:hill', '/Jobs/344 Hill'),
  ],
});
const env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
let clock = Date.parse('2026-11-29T12:00:00Z');
dbx.now = () => clock;
let throttle = new Throttle();
let lookups = new Throttle(LOOKUP_BURST, LOOKUPS_PER_SECOND);
let folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);
let checks: Pick<Throttle, 'grant'> = new Throttle(CHECK_BURST, CHECK_PER_SECOND);
/** Every allowance full again, as for a person who hasn't asked for anything yet. */
const fresh = () => {
  throttle = new Throttle();
  lookups = new Throttle(LOOKUP_BURST, LOOKUPS_PER_SECOND);
  folders = new Throttle(FOLDER_BURST, FOLDERS_PER_SECOND);
  checks = new Throttle(CHECK_BURST, CHECK_PER_SECOND);
};
const replies: string[] = [];
async function ask(who: string, body: Record<string, unknown>) {
  const res = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers: { authorization: `Bearer tok-${who}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env,
    { signIn, fetch: dbx.fetch, now: () => clock, sleep: async () => {}, throttle, lookups, folders, checks });
  const text = await res.text();
  replies.push(text);
  return { status: res.status, body: JSON.parse(text) as any, retryAfter: Number(res.headers.get('retry-after')) || 0 };
}
const routesSince = (n: number) => dbx.calls.slice(n).map((c) => c.route);
{
  const start = await ask('admin', { op: 'start' });
  const back = dbx.authorize(start.body.url, office.account_id);
  if (!('redirect' in back)) throw new Error(back.error);
  const page = new URL(onward(back.redirect));
  await ask('admin', { op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  const roots = await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs', customers: 'id:customers' } });
  check(roots.status === 200, 'connected, with Jobs and Customers chosen');
}

// ---------- The company's data: six jobs, five with a folder linked ----------
const job = (id: string, name: string, address: string): Job => ({ id, name, address, status: 'In Progress', total: 0, projectedCost: 0, start: '2026-03-01', end: '2026-12-01', progress: 0 });
const JOBS = [job('j-lincoln', 'Lincoln', '2243 Lincoln Way'), job('j-elm', 'Elm', '1448 Elm'), job('j-market', 'Market', '538 Market'), job('j-ridge', 'Ridge', '697 Ridge'), job('j-gone', 'Gone', '12 Nowhere'), job('j-hill', 'Hill', '344 Hill'), job('j-new', 'New', '99 New Street')];
const J = Object.fromEntries(JOBS.map((j) => [j.id, j]));
let db = readyDb({ jobs: JOBS, people: [], accounts: [] }) as FilesDb;
const t = jobTemplate(db)!;
check(!!t && t.subfolders.map((s) => s.name).join() === 'Plans,Photos,Contracts,Invoices,Bids' && Array.isArray(db.folderIgnores) && !db.folderIgnores.length, 'data saved before the check loads with the sample template and an empty list of ignored findings');
db = linkJobFolders(db, [
  { job: J['j-lincoln'], folder: { id: 'id:lincoln', name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' } },
  { job: J['j-elm'], folder: { id: 'id:elm', name: '1448 Elm', path: '/Jobs/1448 Elm' } },
  { job: J['j-market'], folder: { id: 'id:market', name: '538 Market', path: '/Jobs/538 Market' } },
  { job: J['j-ridge'], folder: { id: 'id:secret', name: '697 Ridge', path: '/Jobs/697 Ridge' } },
  { job: J['j-gone'], folder: { id: 'id:nothing', name: '12 Nowhere', path: '/Jobs/12 Nowhere' } },
]);
// a linked file of Elm's that was deleted in Dropbox, with a file of the same name in its place
const missingRef: FileRef = { id: 'dropbox:id:elm-old-plan', name: 'A201.pdf', path: '/Jobs/1448 Elm/Drawings/A201.pdf', size: 5, modified: '2026-10-01T00:00:00Z', missing: { since: '2026-11-20T00:00:00Z', candidate: 'id:elm-a201-new' } };
db = { ...db, fileRefs: [missingRef], fileLinks: [{ id: `${missingRef.id}|jobs:j-elm`, file: missingRef.id, to: { collection: 'jobs', id: 'j-elm' } }] };
const refsOf = (d: FilesDb, jobId: string) => d.fileRefs.filter((r) => d.fileLinks.some((l) => l.file === r.id && l.to.collection === 'jobs' && l.to.id === jobId));

/** The company's check as the Files page runs it: every linked folder read through `check`, then each job's findings. */
async function companyCheck(d: FilesDb, who = 'member') {
  const looks = new Map<string, FolderLook>();
  const folders = d.recordFolders.filter((f) => f.of.collection === 'jobs').map((f) => f.folderId);
  let requests = 0, waited = 0;
  const askCheck = async (ids: string[]) => {
    requests++;
    clock += 500;
    const r = await ask(who, { op: 'check', folders: ids });
    if (r.status === 429) return { wait: r.retryAfter };
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    return r.body as CheckReply;
  };
  await readFolders(folders, askCheck, (got) => got.forEach((l) => looks.set(l.id, l)), () => true, async (ms) => void ((clock += ms), (waited += ms)));
  const inJobs = d.jobs.some((j) => !jobFolderOf(d, j)) ? (await ask(who, { op: 'list', folder: 'id:jobs' })).body.entries.filter((e: any) => e.kind === 'folder') : [];
  const suggestions = suggestFolders(d, t, inJobs);
  const findings = new Map<string, Finding[]>();
  for (const j of d.jobs) {
    const f = jobFolderOf(d, j);
    const look = f && looks.get(f.folderId);
    const named = inJobs.find((x: Folder) => sameName(x.name, folderName(t, j)));
    const owner = named && folderOwner(d, named.id);
    const taken = named && owner && owner.id !== j.id ? { folder: named, job: owner.name } : undefined;
    const listing: Listing = !f ? { state: 'none', suggestion: suggestions.find((s) => s.job.id === j.id)?.folder, taken }
      : look?.state === 'listed' ? { state: 'listed', folder: look.folder, root: look.root, entries: look.entries, more: look.more, sharedWith: sharedWith(d, j) } : { state: 'gone' };
    findings.set(j.id, folderCheck(f, t, listing, refsOf(d, j.id)));
  }
  return { findings, looks, requests, waited };
}
const kinds = (fs: Finding[]) => fs.map((f) => f.kind).join(',');

// ---------- One check per finding ----------
let run = await companyCheck(db);
{
  const f = run.findings;
  check(f.get('j-lincoln')!.length === 0, 'a folder that fits the template: nothing reported');
  const elm = f.get('j-elm')!;
  check(elm.filter((x) => x.kind === 'missing-subfolder').map((x) => (x as any).sub.name).join() === 'Plans,Contracts,Invoices,Bids', `template folders the job's folder doesn't have are reported missing (${summary(elm)})`);
  check(elm.filter((x) => x.kind === 'extra-folder').map((x) => (x as any).folder.name).sort().join() === 'Drawings,Permits', 'folders that aren\'t in the template are reported');
  const loose = elm.filter((x): x is Extract<Finding, { kind: 'loose-file' }> => x.kind === 'loose-file');
  const byName = Object.fromEntries(loose.map((x) => [x.file.name, x]));
  check(loose.length === 3 && !loose.some((x) => x.file.name === 'Before.jpg'), '3 loose files in the top folder; a file inside a subfolder is not loose');
  check(byName['A101 Floor plan.pdf'].suggest?.name === 'Plans' && byName['Site 01.jpg'].suggest?.name === 'Photos' && !byName['Scope of work.docx'].suggest,
    `each with a suggested subfolder where its name says so: plan → Plans, a photo → Photos, Scope of work → none (${loose.map((x) => `${x.file.name} → ${x.suggest?.name ?? '?'}`).join('; ')})`);
  check(byName['Site 01.jpg'].into?.id === 'id:elm-photos' && !byName['A101 Floor plan.pdf'].into, 'the suggestion names the Dropbox folder that holds it when there is one (Photos), and none when it is missing (Plans)');
  check(elm.some((x) => x.kind === 'missing-file' && x.ref.id === missingRef.id), 'a file linked to the job that is missing in Dropbox is reported');
  const market = f.get('j-market')!;
  check(kinds(market) === 'outside-jobs,missing-subfolder,missing-subfolder,missing-subfolder,missing-subfolder,missing-subfolder' && (market[0] as any).root === 'customers' && (market[0] as any).folder.path === '/Customers/Harper/538 Market',
    `a job folder outside the Jobs folder (in Customers) is reported with where it is (${summary(market)})`);
  check(kinds(f.get('j-ridge')!) === 'gone' && kinds(f.get('j-gone')!) === 'gone', 'a job folder moved out of the chosen folders, and one deleted, are both "not in the chosen folders"');
  check(kinds(f.get('j-hill')!) === 'no-folder' && (f.get('j-hill')![0] as any).suggestion?.id === 'id:hill' && kinds(f.get('j-new')!) === 'no-folder' && !(f.get('j-new')![0] as any).suggestion,
    'jobs without a folder are reported, with the folder in Jobs that fits when one does');
}

// ---------- Nothing outside the chosen folders is told ----------
{
  const out = (id: string) => {
    const from = dbx.calls.length;
    return ask('member', { op: 'check', folders: [id] }).then((r) => ({ r, calls: dbx.calls.slice(from).map((c) => `${c.route} ${c.body.split(id).join('ID')}`).join('\n'), text: replies.at(-1)!.split(id).join('ID') }));
  };
  const moved = await out('id:secret'), deleted = await out('id:nothing'), aFile = await out('id:payroll');
  check(moved.r.status === 200 && moved.text === deleted.text && moved.text === aFile.text && moved.calls === deleted.calls && moved.calls === aFile.calls,
    `a folder moved out, an id Dropbox doesn't have and a private file get the same answer after the same calls (${moved.text})`);
  check(!replies.some((x) => /Private|payroll\.pdf|697 Ridge/.test(x)), 'no reply names anything outside the chosen folders');
  // a job's folder is inside a chosen folder, never one: a stored id that is Jobs itself is refused the same way
  const routes = (calls: string) => calls.split('\n').map((c) => c.split(' ')[0]).join();
  const chosen = await out('id:jobs');
  check(chosen.r.status === 200 && chosen.text === moved.text && routes(chosen.calls) === routes(moved.calls),
    `a chosen folder asked about as a job's folder gets the same answer as one outside, after the same calls (${chosen.text}; ${routes(chosen.calls)})`);
  const inside = await out('id:market');
  check(inside.calls.split('\n').length === 4, `one folder inside costs its lookup, the two chosen folders and one page: 4 calls (${inside.calls.split('\n').map((c) => c.split(' ')[0]).join(', ')})`);
  const bad = [{ op: 'check' }, { op: 'check', folders: [] }, { op: 'check', folders: ['/Jobs/1448 Elm'] }, { op: 'check', folders: ['id:elm/../x'] }, { op: 'check', folders: Array.from({ length: CHECK_MAX + 1 }, (_, n) => `id:f${n}`) }];
  let refused = 0;
  for (const b of bad) if ((await ask('member', b)).status === 400) refused++;
  check(refused === bad.length, `malformed checks are refused before anything runs (${refused} of ${bad.length})`);
}

// ---------- Each fix, then the check again ----------
const elmFindings = () => run.findings.get('j-elm')!;
{
  // Drawings holds what the template calls Plans: BuildTrack keeps its id, nothing is renamed
  const plans = t.subfolders.find((s) => s.id === 'plans')!;
  const drawings = (elmFindings().find((x) => x.kind === 'extra-folder' && x.folder.name === 'Drawings') as any).folder;
  check(whyNotUseAs(db, J['j-elm'], plans, drawings, elmFindings()) === '' && /already/.test(whyNotUseAs(db, J['j-elm'], t.subfolders[1], drawings, elmFindings())), 'a folder can stand for a missing template folder, not for one the folder has');
  const before = dbx.calls.length;
  const used = useAsSubfolder(db, J['j-elm'], plans, drawings, elmFindings());
  check(used !== db && givenDescription(used) === 'Used “Drawings” as Plans in Elm\'s Dropbox folder' && dbx.calls.length === before, 'Use as Plans is one change in History, and asks nothing of Dropbox');
  db = used;
  run = await companyCheck(db);
  check(!elmFindings().some((x) => (x.kind === 'missing-subfolder' && x.sub.id === 'plans') || (x.kind === 'extra-folder' && x.folder.id === 'id:elm-drawings')), `run again: Plans is no longer missing and Drawings no longer extra (${summary(elmFindings())})`);
  check((elmFindings().find((x) => x.kind === 'loose-file' && x.file.name === 'A101 Floor plan.pdf') as any)?.into?.id === 'id:elm-drawings', 'and the plan is now suggested into Drawings, the folder that holds Plans');

  // Make missing folders: the Files service makes Contracts, Invoices and Bids, nothing else
  const madeFrom = dbx.calls.length;
  const made = await ask('member', jobFolderRequest(t, J['j-elm'], jobFolderOf(db, J['j-elm'])) as any);
  const writes = dbx.calls.slice(madeFrom).filter((c) => c.route === 'files/create_folder_v2').map((c) => JSON.parse(c.body).path);
  check(made.status === 200 && writes.join() === '/Jobs/1448 Elm/Contracts,/Jobs/1448 Elm/Invoices,/Jobs/1448 Elm/Bids', `Make missing folders makes only the three missing ones, Drawings standing for Plans (${writes.join(', ')})`);
  db = saveJobFolder(db, J['j-elm'], made.body);
  run = await companyCheck(db);
  check(!elmFindings().some((x) => x.kind === 'missing-subfolder'), 'run again: no template folder is missing');

  // a loose file: the person moves it in Dropbox, as the check says
  dbx.move(office, '/Jobs/1448 Elm/A101 Floor plan.pdf', '/Jobs/1448 Elm/Drawings/A101 Floor plan.pdf');
  run = await companyCheck(db);
  check(!elmFindings().some((x) => x.kind === 'loose-file' && x.file.name === 'A101 Floor plan.pdf') && elmFindings().filter((x) => x.kind === 'loose-file').length === 2, 'moved into Drawings in Dropbox: run again, it is no longer loose');

  // the folder outside Jobs: moved into Jobs in Dropbox; the job keeps its folder by id
  dbx.move(office, '/Customers/Harper/538 Market', '/Jobs/538 Market');
  run = await companyCheck(db);
  check(!run.findings.get('j-market')!.some((x) => x.kind === 'outside-jobs') && jobFolderOf(db, J['j-market'])!.folderId === 'id:market', 'moved into Jobs in Dropbox: run again, not reported, and the job kept its folder');

  // a job without a folder: Use this folder links the suggested one
  const hill = run.findings.get('j-hill')![0] as Extract<Finding, { kind: 'no-folder' }>;
  db = linkJobFolders(db, [{ job: J['j-hill'], folder: hill.suggestion! }]);
  run = await companyCheck(db);
  check(!run.findings.get('j-hill')!.some((x) => x.kind === 'no-folder'), 'linked to the folder that fits: run again, the job has its folder');

  // and Make folder for one with nothing that fits
  const fresh = await ask('member', jobFolderRequest(t, J['j-new']) as any);
  db = saveJobFolder(db, J['j-new'], fresh.body);
  run = await companyCheck(db);
  check(fresh.status === 200 && run.findings.get('j-new')!.length === 0, `made from the template: run again, nothing to report (${summary(run.findings.get('j-new')!) || 'clean'})`);

  // a job's folder not in the chosen folders: Make a new one in its place; the old one is untouched
  const gone = await ask('member', jobFolderRequest(t, J['j-ridge'], jobFolderOf(db, J['j-ridge']), true) as any);
  db = saveJobFolder(db, J['j-ridge'], gone.body);
  run = await companyCheck(db);
  check(gone.status === 200 && run.findings.get('j-ridge')!.length === 0 && office.items.some((i) => i.id === 'id:secret' && i.path === '/Private/697 Ridge'), 'Make a new folder for a job whose folder is gone: run again, clean, and the old folder is where it was');

  // a missing linked file with a file in its place: the same relink the file's panel offers
  const to: FileRef = { id: 'dropbox:id:elm-a201-new', name: 'A201.pdf', path: '/Jobs/1448 Elm/Drawings/A201.pdf', size: 6, modified: '2026-11-21T00:00:00Z' };
  db = relinkFile(db, missingRef.id, to);
  run = await companyCheck(db);
  check(!elmFindings().some((x) => x.kind === 'missing-file'), 'relinked to the file in its place: run again, no linked file is missing');
}

// ---------- Ignoring ----------
{
  const permits = elmFindings().find((x) => x.kind === 'extra-folder' && x.folder.name === 'Permits')!;
  const ignored = ignoreFinding(db, J['j-elm'], permits);
  check(givenDescription(ignored) === 'Ignored the folder “Permits” in Elm\'s folder check' && ignored.folderIgnores.length === 1 && ignoreFinding(ignored, J['j-elm'], permits) === ignored, 'Ignore is one change in History, and ignoring again writes nothing');
  check(ignored.recordFolders === db.recordFolders, 'ignoring leaves the job\'s folder record alone, so a listing rewriting it can\'t lose the ignore');
  // a reload: the data as the database or the browser hands it back
  const reloaded = readyDb(JSON.parse(JSON.stringify(ignored))) as FilesDb;
  run = await companyCheck(reloaded);
  check(ignoredKeys(reloaded, J['j-elm']).has(permits.key) && elmFindings().some((x) => x.key === permits.key), 'after a reload the finding is still ignored (the check still finds it; the page lists it under Ignored)');
  dbx.rename(office, '/Jobs/1448 Elm/Permits', 'Permit docs');
  run = await companyCheck(reloaded);
  check(elmFindings().some((x) => x.key === permits.key && x.kind === 'extra-folder' && x.folder.name === 'Permit docs') && ignoredKeys(reloaded, J['j-elm']).has(permits.key), 'renamed in Dropbox, it stays ignored: the finding is known by the folder\'s id');
  const back = unignoreFinding(reloaded, J['j-elm'], permits);
  check(!back.folderIgnores.length && /^Stopped ignoring/.test(givenDescription(back) ?? ''), 'Stop ignoring is one change, and puts it back');
  const noFolder: Finding = { kind: 'no-folder', key: 'no-folder' };
  const both = ignoreFinding(ignoreFinding(db, J['j-gone'], noFolder), J['j-elm'], permits);
  check(both.folderIgnores.length === 2 && ignoredKeys(both, J['j-gone']).has('no-folder') && !ignoredKeys(both, J['j-elm']).has('no-folder'), 'a job with no folder can be ignored too, and each job\'s ignores are its own');
  check(ignoreFinding(db, J['j-gone'], { kind: 'gone', key: 'gone' }) === db, 'a folder that is gone can\'t be ignored: it is fixed by making or linking a folder');
}

// ---------- What review found: partial listings, ignores, Use as, the allowance ----------
{
  // a folder the check read only in part: reported, and never counted as fitting
  dbx.pageSize = 2;
  const part = await ask('member', { op: 'check', folders: ['id:lincoln'] });
  dbx.pageSize = 2000;
  const look = part.body.folders[0];
  const partial = folderCheck(jobFolderOf(db, J['j-lincoln']), t, { state: 'listed', folder: look.folder, root: look.root, entries: look.entries, more: look.more }, []);
  check(look.more === true && partial.some((f) => f.kind === 'partial'), 'a folder with more than one page is reported as checked in part');
  check(ignoreFinding(db, J['j-lincoln'], { kind: 'partial', key: 'partial' }) === db, 'a partial check can\'t be ignored, so a job read in part never counts as fitting');

  // an ignore counts only for its own job, by the job it names
  const odd = job('j-elm|missing:plans', 'Odd', '1 Odd Street');
  const withOdd = { ...db, jobs: [...db.jobs, odd] };
  const hers = ignoreFinding(withOdd, odd, { kind: 'no-folder', key: 'no-folder' });
  check(!ignoredKeys(hers, J['j-elm']).has('missing:plans') && !ignoredKeys(hers, J['j-elm']).size, 'a job whose id starts with another job\'s id and "|" doesn\'t lend that job its ignores');
  const forged = { ...db, folderIgnores: [{ id: 'dropbox|jobs:j-elm|loose:id:x', of: { collection: 'jobs', id: 'j-market' }, finding: 'loose:id:x' }] };
  check(!ignoredKeys(forged, J['j-elm']).size && ignoredKeys(forged, J['j-market']).has('loose:id:x'), 'an ignore belongs to the job its record names, whatever its id says');

  // Use as: only a folder directly in this job's folder, not another job's, not a file, nothing outside
  const elmNow = run.findings.get('j-elm')!;
  const contracts = t.subfolders.find((s) => s.id === 'contracts')!;
  const missingContracts = [...elmNow.filter((f) => f.kind !== 'missing-subfolder'), { kind: 'missing-subfolder', key: 'missing:contracts', sub: contracts } as Finding];
  const tries = [
    { what: "another job's folder", folder: { id: 'id:lincoln', name: '2243 Lincoln Way', path: '/Jobs/2243 Lincoln Way' } },
    { what: 'a file', folder: { id: 'id:elm-site', name: 'Site 01.jpg', path: '/Jobs/1448 Elm/Site 01.jpg' } },
    { what: 'a folder outside', folder: { id: 'id:secret', name: '697 Ridge', path: '/Private/697 Ridge' } },
    { what: 'a folder deeper inside', folder: { id: 'id:elm-old', name: 'Before.jpg', path: '/Jobs/1448 Elm/Photos/Before.jpg' } },
  ];
  const refused = tries.filter((x) => useAsSubfolder(db, J['j-elm'], contracts, x.folder, missingContracts) === db && whyNotUseAs(db, J['j-elm'], contracts, x.folder, missingContracts) !== '');
  check(refused.length === tries.length, `Use as refuses ${tries.map((x) => x.what).join(', ')} (${refused.length} of ${tries.length})`);
  const nested = { ...db, recordFolders: [...db.recordFolders, { id: 'dropbox|jobs:j-hill2', of: { collection: 'jobs', id: 'j-hill2' }, provider: 'dropbox' as const, folderId: 'id:elm-permits', lastPath: '/Jobs/1448 Elm/Permits', subfolders: {} }], jobs: [...db.jobs, job('j-hill2', 'Hill 2', '2 Hill')] };
  const permitsNow = (elmNow.find((f) => f.kind === 'extra-folder' && f.folder.id === 'id:elm-permits') as any)?.folder ?? { id: 'id:elm-permits', name: 'Permit docs', path: '/Jobs/1448 Elm/Permit docs' };
  check(useAsSubfolder(nested, J['j-elm'], contracts, permitsNow, missingContracts) === nested, 'Use as refuses a folder in this job\'s folder that is another job\'s folder');

  // the allowance for check: an odd amount left loses nothing
  let left = 5;
  const asked: number[] = [];
  checks = { grant: (_w: string, _n: number, wanted: number) => (asked.push(wanted), Math.min(wanted, left)) };
  const odd5 = await ask('member', { op: 'check', folders: ['id:lincoln', 'id:elm', 'id:market', 'id:hill', 'id:bulk-none1', 'id:bulk-none2', 'id:bulk-none3'] });
  const read = odd5.body.folders.filter((f: FolderLook) => f.state !== 'later').length;
  check(read === 5 && asked[0] === 7, `with 5 left, a check of 7 folders reads 5 and leaves 2 for later: nothing granted goes unused (read ${read}, asked for ${asked[0]})`);
  fresh();
}

// ---------- What it never does ----------
{
  const writes = dbx.calls.filter((c) => !['files/get_metadata', 'files/list_folder', 'files/list_folder/continue', 'files/create_folder_v2', 'oauth2/token', '/oauth2/token', 'users/get_current_account'].includes(c.route));
  check(writes.length === 0 && dbx.deleteCalls.length === 0, `the check and its fixes only read, and make folders: nothing moved, copied, renamed or deleted (${[...new Set(writes.map((c) => c.route))].join(', ') || 'none other'})`);
  const server = readdirSync('src/files-server').map((f) => readFileSync(`src/files-server/${f}`, 'utf8')).join('\n');
  check(!/files\/(move|copy|delete)|move_v2|copy_v2|move_batch|copy_batch/.test(server), 'the Files service names no move, copy or delete route');
  const out = await ask('member', { op: 'jobFolder', name: '697 Ridge', folder: 'id:secret', subfolders: [{ key: 'plans', name: 'Plans' }] });
  check(out.status === 404 && out.body.error === 'outside' && !office.items.some((i) => i.path.startsWith('/Private/697 Ridge/')), 'a fix that would make folders in a folder outside the chosen ones is refused, and nothing is made there');
}

// ---------- What it costs ----------
const ME = 'company-a:u-member';
/** A company of `n` jobs, each linked to its own folder in Jobs with one loose file. */
function company(n: number) {
  for (let k = 0; k < n; k++) if (!office.items.some((i) => i.id === `id:bulk${k}`)) office.items.push(folder(`id:bulk${k}`, `/Jobs/Bulk ${k}`), file(`id:bulk${k}-loose`, `/Jobs/Bulk ${k}/loose.pdf`));
  const jobs = Array.from({ length: n }, (_, k) => job(`jb${k}`, `Bulk ${k}`, `Bulk ${k}`));
  const d = readyDb({ jobs, people: [], accounts: [] }) as FilesDb;
  return linkJobFolders(d, jobs.map((j, k) => ({ job: j, folder: { id: `id:bulk${k}`, name: j.name, path: `/Jobs/${j.name}` } })));
}
const measured: string[] = [];
{
  for (const n of [50, 200]) {
    fresh();
    const d = company(n);
    const from = dbx.calls.length, t0 = clock;
    const r = await companyCheck(d);
    const calls = dbx.calls.length - from;
    const seconds = Math.round((clock - t0) / 1000);
    measured.push(`${n} folders: ${r.requests} requests, ${calls} calls, ${seconds} s`);
    check(r.looks.size === n && [...r.looks.values()].every((l) => l.state === 'listed') && calls === 2 * n + 2 * r.requests,
      `a company of ${n} job folders, with two chosen folders: every folder read in ${r.requests} check requests, ${calls} Dropbox calls (2 a folder, 2 a request), ${seconds} s with the waits`);
    if (n === 50) check(r.requests === 5 && r.waited === 0 && seconds < 20, 'the 50 take 5 requests, no wait, under the plan\'s 20 s');
    if (n === 200) {
      check(seconds <= 30, `the 200 finish in about 20 s, waits included (${seconds} s)`);
      // the same person, straight after: fresh names, a job's folder and an upload are not slowed
      acct50: {
        const refs = Array.from({ length: 50 }, (_, k) => ({ id: `id:bulk${k}-loose`, path: `/Jobs/Bulk ${k}/loose.pdf` }));
        const ch = await ask('member', { op: 'changes', refs });
        const answered = ch.body.changes?.length ?? 0;
        const jf = await ask('member', { op: 'jobFolder', name: 'After Check', subfolders: [{ key: 'plans', name: 'Plans' }, { key: 'photos', name: 'Photos' }] });
        const up = await ask('member', { op: 'upload', folder: 'id:bulk0', name: 'after.pdf', size: 1000 });
        measured.push(`after the 200: changes answered ${answered} of 50, jobFolder ${jf.status}, upload ${up.status}`);
        check(answered === 50 && !ch.body.more && jf.status === 200 && up.status === 200,
          `right after that check, the same person's changes answers ${answered} of 50 files at once, jobFolder ${jf.status}, upload ${up.status}: the check draws on no allowance of theirs`);
        break acct50;
      }
    }
  }
}

// ---------- One member looping: held to what throttle.ts allows ----------
{
  // more chosen folders make every request dearer: Customers, Vendors and Company too
  office.items.push(folder('id:vendors', '/Vendors'), folder('id:company', '/Company'));
  const roots = async (r: Record<string, string>) => (await ask('admin', { op: 'roots', roots: r })).status;
  for (const [R, chosen] of [[2, { jobs: 'id:jobs', customers: 'id:customers' }], [4, { jobs: 'id:jobs', customers: 'id:customers', vendors: 'id:vendors', company: 'id:company' }]] as const) {
    check((await roots(chosen)) === 200, `${R} chosen folders`);
    for (const per of [1, 3, CHECK_MAX]) {
      fresh();
      const ids = Array.from({ length: per }, (_, n) => `id:bulk${n}`); // real folders: the dearest kind, two calls each
      const minute = async () => {
        const from = dbx.calls.length, t0 = clock;
        while (clock - t0 < 60_000) {
          const r = await ask('member', { op: 'check', folders: ids });
          clock += r.status === 429 ? 2000 : 100;
        }
        return dbx.calls.length - from;
      };
      const m = [await minute(), await minute(), await minute()];
      measured.push(`loop, ${R} chosen folders, ${per} a request: ${m.join(', ')} calls in minutes 1 to 3`);
      check(m[0] <= 1000 && m[1] <= 800 && m[2] <= 800, `a member looping check with ${R} chosen folders and ${per} folder${per === 1 ? '' : 's'} a request makes ${m.join(', ')} Dropbox calls in minutes 1, 2 and 3`);
    }
  }
  // with four chosen folders, one member alternating check and changes, each allowance used to the full
  {
    fresh();
    const ids = Array.from({ length: CHECK_MAX }, (_, n) => `id:bulk${n}`);
    let k = 0, n = 0;
    const minute = async () => {
      const from = dbx.calls.length, t0 = clock;
      while (clock - t0 < 60_000) {
        const body = k++ % 2 ? { op: 'check', folders: ids } : { op: 'changes', refs: Array.from({ length: 100 }, () => ({ id: `id:loop${n++}`, path: '' })) };
        const r = await ask('member', body);
        clock += r.status === 429 ? 2000 : 100;
      }
      return dbx.calls.length - from;
    };
    const m = [await minute(), await minute(), await minute()];
    measured.push(`loop of check and changes together, 4 chosen folders: ${m.join(', ')} calls in minutes 1 to 3`);
    check(m[1] <= 800 && m[2] <= 800, `a member alternating check and changes with 4 chosen folders makes ${m.join(', ')} Dropbox calls in minutes 1, 2 and 3: steady under the 800 a minute throttle.ts documents`);
  }
  await roots({ jobs: 'id:jobs', customers: 'id:customers' });
  console.log(measured.map((m) => `  · ${m}`).join('\n'));
}

// ---------- Perf: folderCheck on a folder of 2,000 entries ----------
{
  const entries = Array.from({ length: 2000 }, (_, n) => (n % 10 === 0
    ? { kind: 'folder' as const, id: `id:p${n}`, name: `Folder ${n}`, path: `/Jobs/Big/Folder ${n}`, root: 'jobs' as const }
    : { kind: 'file' as const, id: `id:p${n}`, name: `Site photo ${n}.jpg`, path: `/Jobs/Big/Site photo ${n}.jpg`, root: 'jobs' as const, size: 1, modified: '', thumbnail: true }));
  const rf = { id: 'dropbox|jobs:x', of: { collection: 'jobs', id: 'x' }, provider: 'dropbox' as const, folderId: 'id:big', lastPath: '/Jobs/Big', subfolders: {} };
  const listing: Listing = { state: 'listed', folder: { id: 'id:big', name: 'Big', path: '/Jobs/Big' }, root: 'jobs', entries };
  const times: number[] = [];
  let n = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    n = folderCheck(rf, t, listing, []).length;
    times.push(performance.now() - t0);
  }
  const median = times.sort((a, b) => a - b)[2];
  check(n === 2000 + 5 && median < 50, `folderCheck on 2,000 entries: ${n} findings, median ${median.toFixed(1)} ms of 5 (limit 50 ms)`);
  check(suggestSubfolder('Change order 3 signed.pdf', t)?.name === 'Contracts' && suggestSubfolder('Invoice 1042.pdf', t)?.name === 'Invoices' && suggestSubfolder('S101 Foundation.dwg', t)?.name === 'Plans' && suggestSubfolder('Notes.txt', t) === undefined,
    'suggestions read the template\'s own words: a change order → Contracts, an invoice → Invoices, a CAD file → Plans, notes → none');
}

if (logs.length) console.log(logs.slice(0, 5).join('\n'));
console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
