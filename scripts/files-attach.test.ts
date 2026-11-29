// Attachments that go to the job's Dropbox folder (F11): the rules that pick the folder
// (src/plugins/files/folders.ts), the upload into it through the real Files service on
// scripts/fake-dropbox.ts and scripts/fake-supabase.ts, and the fallback that keeps every file
// (src/components/attach.ts): with no target, or when sending fails, the file is stored in
// BuildTrack as before and the note says where it is.
// Run with `node scripts/agent-test.mjs scripts/files-attach.test.ts` (part of `npm run test:agent`).
import { createHash, randomBytes } from 'node:crypto';
import { format } from 'node:util';
import { handleFilesRequest, type FilesEnv } from '../src/files-server/http';
import type { JobFolderReply, ListReply } from '../src/files-server/api';
import { Throttle } from '../src/files-server/throttle';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox } from './fake-dropbox';
import { onward } from '../api/dropbox/callback.js';
import { readyDb, seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import billsBase from '../src/plugins/bills/base';
import { jobTemplate, linkJobFolders, putTemplate, saveJobFolder, savedWords, uploadFolder, uploadPlan, uploadsTo, uploadSubfolder, whyNotUploaded } from '../src/plugins/files/folders';
import { fileEntries, linkedFile } from '../src/plugins/files/files';
import { attachFile, changeAttachments, withAdded, withoutOne } from '../src/components/attach';
import { editBill } from '../src/core/money-out/bills';
import { editBid, editPackage } from '../src/plugins/bids/bids';
import { nameProblem } from '../src/files-server/names';
import { NEW } from '../src/plugins/files/folders';
import type { FilesDb, FolderTemplate } from '../src/plugins/files/types';
import type { StoredFile } from '../src/data';
import type { UploadTarget } from '../src/plugins/sdk';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};
const logs: string[] = [];
console.error = (...a: unknown[]) => void logs.push(format(...a));

// ---------- One company, one connected Dropbox with Jobs chosen ----------
const A = 'company-a';
const sb: FakeSupabase = new FakeSupabase((fn, a) =>
  fn === 'company_team' ? [...sb.roles].filter(([k]) => k.startsWith(`${a?.company}:`)).map(([k, role]) => ({ user_id: k.split(':')[1], email: `${k.split(':')[1]}@example.com`, role, since: '2026-11-01', pending: false, expires_at: null })) : null);
const members: Record<string, { company: string; role: 'owner' | 'admin' | 'member' }> = { admin: { company: A, role: 'admin' }, member: { company: A, role: 'member' } };
for (const [who, m] of Object.entries(members)) sb.roles.set(`${m.company}:u-${who}`, m.role);
const signIn = async (token: string) => {
  const who = token.replace(/^tok-/, '');
  const m = members[who];
  sb.by = m ? `u-${who}` : null;
  sb.companies = m ? [{ id: m.company, name: m.company, created_at: '2026-11-01' }] : [];
  return { sb: sb.client, claims: m ? { sub: `u-${who}`, email: `u-${who}@example.com` } : undefined };
};

const dbx = new FakeDropbox();
dbx.pageSize = 2000;
const office = dbx.add({
  account_id: 'dbid:AAAttach', name: 'Office Files', email: 'files@example.com', rootNs: '8001', homeNs: '8001', homePath: '',
  items: [
    { tag: 'folder', id: 'id:jobs', path: '/Jobs' },
    { tag: 'folder', id: 'id:private', path: '/Private' },
    // a job folder made by hand before BuildTrack, with Invoices but no Bids
    { tag: 'folder', id: 'id:elm', path: '/Jobs/1448 Elm - Full Remodel' },
    { tag: 'folder', id: 'id:elm-invoices', path: '/Jobs/1448 Elm - Full Remodel/invoices' },
  ],
});

const env: FilesEnv = { supabaseUrl: 'https://db.test', supabaseKey: 'publishable', dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
let clock = Date.parse('2026-11-29T12:00:00Z');
dbx.now = () => clock;
const deps = { signIn, fetch: dbx.fetch, now: () => clock, sleep: async () => {}, throttle: new Throttle(), lookups: new Throttle(10_000, 100) };

async function ask(who: string, body: Record<string, unknown>) {
  clock += 2000;
  const res = await handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers: { authorization: `Bearer tok-${who}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, deps);
  return { status: res.status, body: JSON.parse(await res.text()) as any };
}
/** Dropbox's content hash of a file under 4 MiB: SHA-256 of its one block's SHA-256. */
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');

/** What the browser does for a small file (src/plugins/files/transfer.ts): a link, the POST, then the saved file. */
async function upload(who: string, folder: string, name: string, bytes: Uint8Array) {
  const start = await ask(who, { op: 'upload', folder, name, size: bytes.length });
  if (start.status !== 200) return start;
  await dbx.fetch(start.body.url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes as Uint8Array<ArrayBuffer> });
  return ask(who, { op: 'uploaded', folder, name, hash: hashOf(bytes) });
}
const list = async (folder: string): Promise<ListReply> => {
  const r = await ask('member', { op: 'list', folder });
  if (r.status !== 200) throw Object.assign(new Error(r.body.error_description), { code: r.body.error });
  return r.body;
};
const at = (path: string) => office.items.filter((i) => i.path === path);

{
  const start = await ask('admin', { op: 'start' });
  const back = dbx.authorize(start.body.url, office.account_id);
  if (!('redirect' in back)) throw new Error(back.error);
  const page = new URL(onward(back.redirect));
  await ask('admin', { op: 'finish', code: page.searchParams.get('code'), state: page.searchParams.get('state') });
  const roots = await ask('admin', { op: 'roots', roots: { jobs: 'id:jobs' } });
  check(roots.status === 200, 'connected, with Jobs chosen');
}

// ---------- Which subfolder each kind of record's attachments go to: company data ----------
const db0 = seed() as FilesDb;
const t = jobTemplate(db0)!;
const job = (id: string) => db0.jobs.find((j) => j.id === id)!;
{
  check(JSON.stringify(uploadsTo(t)) === JSON.stringify({ bills: 'invoices', bidPackages: 'bids', bids: 'bids' }), 'the starter template sends bills to Invoices, and bid packages and bids to Bids, by subfolder id');
  check(uploadSubfolder(t, 'bills')?.name === 'Invoices' && uploadSubfolder(t, 'bids')?.name === 'Bids' && uploadSubfolder(t, 'budgets') === undefined, 'a kind the template names gets its subfolder; a kind it doesn\'t goes to the job\'s folder itself');
  const renamed: FolderTemplate = { ...t, subfolders: t.subfolders.map((s) => (s.id === 'invoices' ? { ...s, name: 'Payables' } : s)) };
  check(uploadSubfolder(renamed, 'bills')?.name === 'Payables', 'renaming Invoices in the template keeps bills going to it: the choice is by the subfolder\'s id');
  const kinds = PLUGIN_BASES.flatMap((p) => p.attachmentKinds ?? []);
  check(['bills', 'bidPackages', 'bids'].every((c) => kinds.some((k) => k.collection === c)) && !kinds.some((k) => k.collection === 'budgets'), 'bills, bid packages and bids say they take attachments; proposals (whose signed copy is always stored by BuildTrack) don\'t');
  check(Object.keys(uploadsTo(t)).every((c) => kinds.some((k) => k.collection === c)), 'every kind in the starter template is one a plugin declares');

  // a template saved before this change has no `uploads`
  const { uploads: _, ...before } = t as FolderTemplate & { uploads?: unknown };
  const old = readyDb({ ...db0, folderTemplates: [before] } as unknown as FilesDb) as FilesDb;
  check(jobTemplate(old)!.uploads === undefined && uploadSubfolder(jobTemplate(old), 'bills')?.id === 'invoices', 'a template saved before attachments went to Dropbox loads, and sends bills to its Invoices as the starter one does');
  const noInvoices: FolderTemplate = { ...before, subfolders: before.subfolders.filter((s) => s.id !== 'invoices') };
  check(uploadSubfolder(noInvoices, 'bills') === undefined && uploadSubfolder(noInvoices, 'bids')?.id === 'bids', 'an old template without Invoices sends bills to the job\'s folder, and still bids to Bids');
  check(uploadSubfolder({ ...t, uploads: {} }, 'bills') === undefined, 'a template whose company chose nothing for bills sends them to the job\'s folder');
  check(uploadSubfolder({ ...t, uploads: { bills: 'gone' } }, 'bills') === undefined, 'a choice naming a subfolder no longer in the template goes to the job\'s folder');

  const saved = putTemplate(db0, { ...t, uploads: { bills: 'contracts', bids: 'nowhere' } });
  check(JSON.stringify(jobTemplate(saved)!.uploads) === JSON.stringify({ bills: 'contracts' }), 'saving the template keeps choices for its subfolders and drops any for a subfolder it doesn\'t have');
  const dropped = putTemplate(saved, { ...jobTemplate(saved)!, subfolders: jobTemplate(saved)!.subfolders.filter((s) => s.id !== 'contracts') });
  check(JSON.stringify(jobTemplate(dropped)!.uploads) === '{}', 'removing a subfolder from the template removes the choice that sent a kind there');
  check(putTemplate(old, jobTemplate(old)!) === old, 'saving an old template unchanged writes nothing, and adds no `uploads`');
}

// ---------- Where an attachment goes: decided from the stored folder, never by making one ----------
let db = db0;
let lincoln: JobFolderReply;
{
  const before = dbx.calls.length;
  check(uploadPlan(db, 'bills', 'j12') === undefined, 'a job with no folder has nowhere in Dropbox: its attachments are stored as before');
  check(uploadPlan(db, 'bills', '') === undefined, 'a record with no job has nowhere in Dropbox');
  check(dbx.calls.length === before && !office.items.some((i) => i.path.startsWith('/Jobs/2243')), 'deciding that asks Dropbox nothing and makes no folder');

  const made = await ask('member', { op: 'jobFolder', name: '2243 Lincoln Way', subfolders: t.subfolders.map((s) => ({ key: s.id, name: s.name })) });
  lincoln = made.body;
  db = saveJobFolder(db, job('j12'), lincoln);
  const plan = uploadPlan(db, 'bills', 'j12')!;
  const invoices = lincoln.subfolders.find((s) => s.key === 'invoices')!.folder;
  check(plan.folder === invoices.id && plan.where === '/Jobs/2243 Lincoln Way/Invoices', 'a bill on a job with a folder goes to the Invoices id stored for it');
  check(uploadPlan(db, 'bids', 'j12')!.folder === lincoln.subfolders.find((s) => s.key === 'bids')!.folder.id && uploadPlan(db, 'bidPackages', 'j12')!.where.endsWith('/Bids'), 'a bid and a bid package go to Bids');
  check(uploadPlan(db, 'notes', 'j12')!.folder === lincoln.folder.id && uploadPlan(db, 'notes', 'j12')!.where === '/Jobs/2243 Lincoln Way', 'a kind without a subfolder goes to the job\'s folder itself');

  // the upload, through the real service
  const bytes = new TextEncoder().encode('%PDF-1.7 vendor invoice 1042');
  const before2 = dbx.calls.length;
  const into = await uploadFolder(plan, list);
  check(into === invoices.id && dbx.calls.length === before2, 'with the subfolder\'s id stored, nothing is asked before the upload');
  const r = await upload('member', into, 'Invoice 1042.pdf', bytes);
  check(r.status === 200 && r.body.entry.path === '/Jobs/2243 Lincoln Way/Invoices/Invoice 1042.pdf' && at('/Jobs/2243 Lincoln Way/Invoices/Invoice 1042.pdf').length === 1, `a member's bill attachment is saved in the job's Invoices folder (${r.status} ${r.body.entry?.path ?? r.body.error})`);
  const file = linkedFile(r.body.entry);
  check(file.fileId === `dropbox:${r.body.entry.id}` && file.name === 'Invoice 1042.pdf' && file.size === bytes.length, 'the bill keeps it as a linked file, by its Dropbox id');
  const bill = db.bills.find((b) => b.jobId === 'j12')!;
  const withFile = { ...db, bills: db.bills.map((b) => (b.id === bill.id ? { ...b, attachments: [...b.attachments, file] } : b)) };
  const uses = billsBase.fileUses!(withFile).filter((u) => u.file.fileId === file.fileId);
  check(uses.length === 1 && uses[0].record.id === bill.id && uses[0].jobId === 'j12', 'the Files page lists it once, under the bill, on its job (fileUses/v1)');
  check(savedWords('Invoice 1042.pdf', r.body) === 'Invoice 1042.pdf is in Dropbox, in /Jobs/2243 Lincoln Way/Invoices.', 'the note says where it went');

  // the same name again, other contents: Dropbox's numbered name, never an overwrite
  const second = await upload('member', into, 'Invoice 1042.pdf', new TextEncoder().encode('%PDF-1.7 the corrected invoice'));
  check(second.status === 200 && second.body.renamed && /^Invoice 1042 \(\d+\)\.pdf$/.test(second.body.entry.name) && at('/Jobs/2243 Lincoln Way/Invoices/Invoice 1042.pdf').length === 1, 'a second file of that name is saved beside the first under Dropbox\'s numbered name');
  check(/is in Dropbox as “Invoice 1042 \(\d+\)\.pdf” in \/Jobs\/2243 Lincoln Way\/Invoices: a file called “Invoice 1042\.pdf” was already there\./.test(savedWords('Invoice 1042.pdf', second.body)), 'and the note names it');
}

// ---------- A subfolder BuildTrack has no id for yet ----------
{
  // linked from Settings → Link existing jobs: the job's folder, and no subfolder ids yet
  const elm = db.jobs.find((j) => j.id === 'j11')!;
  db = linkJobFolders(db, [{ job: elm, folder: { id: 'id:elm', name: '1448 Elm - Full Remodel', path: '/Jobs/1448 Elm - Full Remodel' } }]);
  const plan = uploadPlan(db, 'bills', 'j11')!;
  check(plan.folder === undefined && plan.where === '/Jobs/1448 Elm - Full Remodel/Invoices', 'a linked job\'s Invoices id isn\'t known yet');
  const before = dbx.calls.length;
  const into = await uploadFolder(plan, list);
  check(into === 'id:elm-invoices', 'its Invoices is found by name (any case) in one listing of the job\'s folder, and nothing is made');
  check(!dbx.calls.slice(before).some((c) => c.route === 'files/create_folder_v2'), 'no folder is made for an upload');
  const bids = await uploadFolder(uploadPlan(db, 'bids', 'j11')!, list);
  check(bids === 'id:elm', 'a subfolder that isn\'t in the job\'s folder: the upload goes to the job\'s folder itself, and nothing is made');
  const sub = uploadPlan(db, 'bids', 'j11')!.sub!;
  check(savedWords('Quote.pdf', { entry: { kind: 'file', id: 'id:q', name: 'Quote.pdf', path: '/Jobs/1448 Elm - Full Remodel/Quote.pdf', size: 1, modified: '', thumbnail: false } as any, renamed: false }, sub) === 'Quote.pdf is in Dropbox, in /Jobs/1448 Elm - Full Remodel. The job\'s folder has no Bids folder yet: make it from the job\'s Files tab.', 'and the note says which folder it was meant for and where to make it');
  check(!dbx.calls.some((c) => c.route === 'files/create_folder_v2' && /1448 Elm/.test(c.body ?? '')), 'nothing was made in the job folder');
}

// ---------- The job's folder moved out of the chosen folders ----------
{
  dbx.move(office, '/Jobs/2243 Lincoln Way', '/Private/2243 Lincoln Way');
  const plan = uploadPlan(db, 'bills', 'j12')!;
  const r = await upload('member', plan.folder!, 'Invoice 1043.pdf', new TextEncoder().encode('%PDF-1.7 1043'));
  check(r.status === 404 && r.body.error === 'outside' && !office.items.some((i) => i.path.endsWith('Invoice 1043.pdf')), 'an upload into a job folder moved out of the chosen folders is refused, and nothing is written');
  check(whyNotUploaded({ code: 'outside', message: r.body.error_description }, plan.where) === '/Jobs/2243 Lincoln Way/Invoices can no longer be found in the chosen Dropbox folders.', 'the note says the folder can no longer be found in the chosen folders: true whether it was moved out, deleted, or its stored id is stale');
  const linked = { ...plan, folder: undefined };
  let threw = '';
  await uploadFolder(linked, list).catch((e) => (threw = e.code));
  check(threw === 'outside', 'looking for a subfolder in a job folder moved out is refused too');
  dbx.move(office, '/Private/2243 Lincoln Way', '/Jobs/2243 Lincoln Way');
}

// ---------- What the person reads when Dropbox didn't take it ----------
{
  const where = '/Jobs/2243 Lincoln Way/Invoices';
  check(/damaged copy named “bill\.pdf” in \/Jobs\/2243 Lincoln Way\/Invoices: remove it in Dropbox\./.test(whyNotUploaded({ code: 'hash_mismatch', message: 'x', damaged: 'bill.pdf' }, where)), 'a damaged copy is named, with where it is, and nothing tells the person to upload again');
  check(/may have saved a damaged copy in \/Jobs/.test(whyNotUploaded({ code: 'hash_mismatch', message: 'x' }, where)), 'a damaged copy BuildTrack can\'t find: where to look');
  check(/couldn't confirm it reached \/Jobs\/2243 Lincoln Way\/Invoices\. If it did, it is in Dropbox as well\./.test(whyNotUploaded({ code: 'no_longer_chosen', message: 'x' }, where)) && /as well/.test(whyNotUploaded({ code: 'not_found_after_upload', message: 'x' }, where)), 'an upload BuildTrack can\'t confirm says the file may be in Dropbox as well');
  check(whyNotUploaded({ code: 'unavailable', message: 'Dropbox can\'t be reached right now. Try again in a minute.' }, where) === 'Dropbox can\'t be reached right now.', 'anything else gives the service\'s own sentence, without asking to try again (the file is kept in BuildTrack)');
}

// ---------- Adding a file: to the target, or stored as before, and never lost ----------
{
  const file = new File([new TextEncoder().encode('%PDF-1.7 x')], 'Invoice 7.pdf', { type: 'application/pdf' });
  const stored: string[] = [];
  const store = async (f: File): Promise<StoredFile> => (stored.push(f.name), { fileId: `f-${stored.length}`, name: f.name, type: f.type, size: f.size, uploaded: '2026-11-29T12:00' });
  const linked: StoredFile = { fileId: 'dropbox:id:x', name: 'Invoice 7.pdf', type: 'application/pdf', size: file.size, uploaded: '2026-11-29T12:00' };
  const ok: UploadTarget = { label: 'Dropbox', send: async (_f, onStatus) => (onStatus('Sending…'), { file: linked, saved: 'Invoice 7.pdf is in Dropbox, in /Jobs/x/Invoices.' }) };
  const failing = (why: string): UploadTarget => ({ label: 'Dropbox', send: async () => { throw new Error(why); } });

  const none = await attachFile(file, undefined, store);
  check(none.file.fileId === 'f-1' && !none.note && stored.length === 1, 'with nowhere to send it (no connection, no job folder, browser only), the file is stored in BuildTrack as before, with no note');
  const said: string[] = [];
  const sent = await attachFile(file, ok, store, (w) => said.push(w));
  check(sent.file === linked && stored.length === 1 && sent.note?.text === 'Invoice 7.pdf is in Dropbox, in /Jobs/x/Invoices.' && !sent.note.problem && said[0] === 'Sending…', 'sent to Dropbox, the record keeps the linked file and nothing is stored in BuildTrack');
  const fell = await attachFile(file, failing('/Jobs/x/Invoices isn\'t in the chosen Dropbox folders any more.'), store);
  check(fell.file.fileId === 'f-2' && stored.length === 2 && fell.note?.problem === true && fell.note.text === 'Invoice 7.pdf couldn\'t go to Dropbox. /Jobs/x/Invoices isn\'t in the chosen Dropbox folders any more. It\'s saved in BuildTrack instead.', 'when Dropbox doesn\'t take it, the file is stored in BuildTrack instead and the note says why and where it is');
  let both = '';
  await attachFile(file, failing('Dropbox can\'t be reached right now.'), async () => { throw new Error('The browser\'s storage is full.'); }).catch((e) => (both = e.message));
  check(both === 'Invoice 7.pdf couldn\'t go to Dropbox (Dropbox can\'t be reached right now.) or be saved in BuildTrack (The browser\'s storage is full.). It isn\'t attached: add it again.', 'when neither takes it, the person is told it isn\'t attached, so they still hold the only copy and know it');
}

// ---------- The same file twice: Dropbox gives back the file already there ----------
{
  const plan = uploadPlan(db, 'bills', 'j12')!;
  const bytes = new TextEncoder().encode('%PDF-1.7 the same lien release');
  const one = await upload('member', plan.folder!, 'Lien release.pdf', bytes);
  const two = await upload('member', plan.folder!, 'Lien release.pdf', bytes);
  check(one.status === 200 && two.status === 200 && one.body.entry.id === two.body.entry.id && !two.body.renamed, 'the same file uploaded twice into one folder comes back as the one file Dropbox already has (mode add)');
  const first = linkedFile(one.body.entry);
  const target: UploadTarget = { label: 'Dropbox', send: async () => ({ file: linkedFile(two.body.entry), saved: 'x' }) };
  const file = new File([bytes], 'Lien release.pdf', { type: 'application/pdf' });
  const store = async (): Promise<StoredFile> => { throw new Error('not stored'); };
  const again = await attachFile(file, target, store, () => {}, (id) => id === first.fileId);
  check(again.duplicate === true && again.note?.text === 'Lien release.pdf is already attached.' && !again.note.problem, 'attaching it again says it is already attached, and marks it so it isn\'t added a second time');
  const linkedBefore = await attachFile(file, target, store, () => {}, (id) => [first.fileId].includes(id));
  check(linkedBefore.duplicate === true, 'the same goes for a file already linked with Link from Files: one Dropbox id, one row');
  check(withAdded([first], [linkedFile(two.body.entry)]).length === 1 && withAdded([], [first, first]).length === 1, 'saving never adds a file the record already holds, nor the same file twice from one batch');
}

// ---------- Saving against the record as it is when the upload ends ----------
{
  const f = (id: string): StoredFile => ({ fileId: id, name: `${id}.pdf`, type: 'application/pdf', size: 1, uploaded: '2026-11-29T12:00' });
  const started = [f('a'), f('b')];
  // while c was on its way: a was removed here, d linked, e added in another tab
  const now = [f('b'), f('d'), f('e')];
  check(withAdded(now, [f('c')]).map((x) => x.fileId).join() === 'b,d,e,c', 'an upload that ends adds to the record as it is then: a removal, a link and another tab\'s file made meanwhile all stay');
  check(withAdded(started, []) === started, 'nothing added writes nothing');
  const twice = [f('x'), f('y'), f('x')];
  check(withoutOne(twice, 2, 'x').map((x) => x.fileId).join() === 'x,y' && withoutOne(twice, 0, 'x').map((x) => x.fileId).join() === 'y,x', 'Remove takes exactly one row, even when old data holds the same file twice');
  check(withoutOne([f('y'), f('x')], 2, 'x').map((x) => x.fileId).join() === 'y', 'a row that moved since it was drawn is still the one removed');
  check(withoutOne([f('y')], 0, 'x').map((x) => x.fileId).join() === 'y', 'a file already gone removes nothing else');
  const bill = db0.bills[0];
  const dup = { ...db0, bills: db0.bills.map((b) => (b.id === bill.id ? { ...b, attachments: [f('dropbox:id:dup'), f('dropbox:id:dup')] } : b)) } as FilesDb;
  const entry = fileEntries(dup, [], billsBase.fileUses!(dup)).find((e) => e.ref === 'dropbox:id:dup');
  check(entry?.places.length === 1, 'old data holding one file twice on a bill lists it on the bill once (no two rows with one key on the Files page or the bill\'s Files section)');
}

// ---------- A change that adds or removes nothing saves nothing ----------
{
  const f = (id: string): StoredFile => ({ fileId: id, name: `${id}.pdf`, type: 'application/pdf', size: 1, uploaded: '2026-11-29T12:00' });
  const base = { ...db0, bills: db0.bills.map((b, i) => (i === 0 ? { ...b, attachments: [f('a')] } : b)), bidPackages: db0.bidPackages.map((p, i) => (i === 0 ? { ...p, attachments: [f('a')] } : p)), bids: db0.bids.map((b, i) => (i === 0 ? { ...b, attachments: [f('a')] } : b)) };
  const bill = base.bills[0], pkg = base.bidPackages[0], bid = base.bids[0];
  const onBill = (change: (c: StoredFile[]) => StoredFile[]) => changeAttachments(base, base.bills.find((b) => b.id === bill.id)?.attachments, change, (next) => editBill(base, bill.id, () => ({ attachments: next })));
  const onPkg = (change: (c: StoredFile[]) => StoredFile[]) => changeAttachments(base, base.bidPackages.find((p) => p.id === pkg.id)?.attachments, change, (next) => editPackage(base, pkg.id, () => ({ attachments: next })));
  const onBid = (change: (c: StoredFile[]) => StoredFile[]) => changeAttachments(base, base.bids.find((b) => b.id === bid.id)?.attachments, change, (next) => editBid(base, bid.id, () => ({ attachments: next })));
  for (const [what, on] of [['bill', onBill], ['bid package', onPkg], ['bid', onBid]] as const) {
    check(on((c) => withAdded(c, [f('a')])) === base, `on a ${what}, an upload that ends with nothing new (the file already there) leaves the data as it was: no save, no new time, no History entry`);
    check(on((c) => withoutOne(c, 3, 'gone')) === base, `on a ${what}, removing a file already gone leaves the data as it was`);
    check(on((c) => withAdded(c, [f('b')])) !== base, `on a ${what}, a real change still saves`);
  }
  check(changeAttachments(base, undefined, (c) => [...c, f('b')], () => { throw new Error('saved'); }) === base, 'a record that is gone takes no change');
}

// ---------- Words ----------
{
  check(whyNotUploaded({ code: 'unavailable', message: 'The upload was cut off. Check the connection and try again.' }, 'x') === 'The upload was cut off. Check the connection.', 'a cut-off upload reads as the service says it, without asking to try again');
  check(whyNotUploaded({ message: 'Failed to fetch' }, 'x') === 'Failed to fetch.', 'every reason ends with a full stop');
  const zw = nameProblem('Invoice\u200B.pdf');
  check(!!zw && whyNotUploaded({ code: 'unwritable', message: zw }, 'x') === zw, `a name with a zero-width character is refused with its reason, which the note gives before saving it in BuildTrack (${zw})`);
  const t2 = jobTemplate(db0)!;
  const added = putTemplate(db0, { ...t2, subfolders: [...t2.subfolders, { id: `${NEW}x1`, name: 'Lien releases', holds: '' }], uploads: { ...uploadsTo(t2), bills: `${NEW}x1` } });
  const saved2 = jobTemplate(added)!;
  const newSub = saved2.subfolders.find((s2) => s2.name === 'Lien releases')!;
  check(!newSub.id.startsWith(NEW) && saved2.uploads?.bills === newSub.id, 'bills sent to a subfolder added in the same edit follow it to the id it is saved with');
}

check(!dbx.deleteCalls.length && !dbx.calls.some((c) => /move|delete|copy/.test(c.route)), 'nothing asked Dropbox to move, copy or delete');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
