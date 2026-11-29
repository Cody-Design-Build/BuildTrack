// Two people tag, untag, link and unlink the same file at the same moment, through the real sync
// (diffRecords, writeChanges and save_records on PGlite, every migration applied) and the Files
// plugin's own rules. Both load the same data and change it, then each saves without seeing the
// other's change. Every pair runs twice, once with each person's save landing last, and every
// annotation either person made must be there afterwards: in the data, and on the Files page.
// Run with `node scripts/agent-test.mjs scripts/files-race.test.ts` (part of `npm run test:agent`).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { diffRecords, loadRecords, writeChanges, type AnyDb, type Sorts } from '../src/records';
import { NOTABLE, seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { changeToUndo, planUndo } from '../src/core/history/undo';
import type { ResolvedEntry } from '../src/core/history/source';
import type { Db } from '../src/data';
import * as F from '../src/plugins/files/files';
import * as JF from '../src/plugins/files/folders';
import { folderCheck, ignoreFinding } from '../src/plugins/files/check';
import type { FileRef, FilesDb } from '../src/plugins/files/types';
import type { FileChange } from '../src/files-server/api';
import type { RecordRef } from '../src/core/notes/types';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};

const pg = new PGlite();
await pg.exec(readFileSync('supabase/tests/mock-supabase.sql', 'utf8'));
for (const f of readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
const ANA = '11111111-1111-1111-1111-111111111111', BEN = '22222222-2222-2222-2222-222222222222';
await pg.exec(`insert into auth.users (id, email) values ('${ANA}','ana@example.com'), ('${BEN}','ben@example.com')`);
const company = (await pg.query<{ id: string }>(`insert into public.companies (name) values ('A') returning id`)).rows[0].id;
await pg.exec(`insert into public.company_members values ('${company}','${ANA}','owner', now()), ('${company}','${BEN}','member', now())`);

// A Supabase client for one person: save_records and the records read run on PGlite as them, one at a time.
let queue = Promise.resolve() as Promise<unknown>;
const clientFor = (uid: string): any => {
  const run = (sql: string, params: unknown[]) => (queue = queue.then(async () => {
    await pg.exec(`reset role; select set_config('test.uid', '${uid}', false), set_config('test.email', 'x@example.com', false); set role authenticated;`);
    try { return (await pg.query(sql, params)).rows; } finally { await pg.exec('reset role'); }
  })) as Promise<unknown[]>;
  return {
    rpc: async (_fn: string, a: any) => {
      try { await run(`select public.save_records($1, $2, $3, $4)`, [a.company, a.change, JSON.stringify(a.upserts), JSON.stringify(a.deletes)]); return { error: null }; }
      catch (e: any) { return { error: { message: e.message } }; }
    },
    from: () => {
      const q: any = { select: () => q, eq: () => q, order: () => q, range: async () => ({ data: await run(`select collection, id, data, sort from public.records where company_id = $1 order by collection, sort, id`, [company]), error: null }) };
      return q;
    },
  };
};
const people = { ana: clientFor(ANA), ben: clientFor(BEN) };

// the sample data with one bill holding two files
const base = seed() as FilesDb;
const bill = base.bills[0];
const plans = { fileId: 'f-plans', name: 'A-201 Floor Plan.pdf', type: 'application/pdf', size: 8_400_000, uploaded: '2026-11-28T10:00:00' };
const coi = { fileId: 'f-coi', name: 'COI.pdf', type: 'application/pdf', size: 90_000, uploaded: '2026-11-28T10:00:00' };
const start: FilesDb = { ...base, bills: base.bills.map((b) => (b.id === bill.id ? { ...b, attachments: [plans, coi] } : b)) };
const file = F.storedSubject(plans), other = F.storedSubject(coi);
const [jobA, jobB] = start.jobs.filter((j) => j.id !== bill.jobId);
const A: RecordRef = { collection: 'jobs', id: jobA.id }, B: RecordRef = { collection: 'jobs', id: jobB.id }, P: RecordRef = { collection: 'people', id: start.people[0].id };

// The rules as the page calls them. No rule stamps a time on a record, so nothing depends on when
// each save happens; the order of the two saves is what each pair varies.
const tag = (d: FilesDb, tagId: string, files = [file]) => F.tagFiles(d, files, [tagId]);
const untag = (d: FilesDb, tagId: string, files = [file]) => F.untagFiles(d, files, [tagId]);
const link = (d: FilesDb, to: RecordRef, files = [file]) => F.linkFiles(d, NOTABLE, files, to);
const unlink = (d: FilesDb, to: RecordRef, files = [file]) => F.unlinkFiles(d, NOTABLE, files, to);

/** What the Files page shows for a file: its tags' ids and the records it's linked to, each sorted. */
function shown(d: FilesDb, fileId = plans.fileId) {
  const uses = PLUGIN_BASES.flatMap((p) => p.fileUses?.(d as unknown as Db) ?? []);
  const e = F.fileEntries(d, NOTABLE, uses).find((x) => x.file.fileId === fileId);
  return { tags: (e?.tags.map((t) => t.id) ?? []).sort(), links: (e?.places.filter((p) => p.link).map((p) => `${p.record.collection}:${p.record.id}`) ?? []).sort() };
}
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const ids = (refs: RecordRef[]) => refs.map((r) => `${r.collection}:${r.id}`);

/** Saves `from` as the only data, then both people load it; `first` saves, then `second`, neither having seen the other's. */
async function race(from: FilesDb, first: ['ana' | 'ben', (d: FilesDb) => FilesDb], second: ['ana' | 'ben', (d: FilesDb) => FilesDb]) {
  await pg.exec(`delete from public.records`);
  await writeChanges(people.ana, company, diffRecords({}, from as unknown as AnyDb, new Map(), 'setup'), { id: crypto.randomUUID(), description: 'setup' });
  const sorts: Sorts[] = [new Map(), new Map()];
  const loaded = [await loadRecords(people[first[0]], company, sorts[0]), await loadRecords(people[second[0]], company, sorts[1])];
  const changeIds: string[] = [];
  for (const [i, [who, edit]] of [first, second].entries()) {
    const id = crypto.randomUUID();
    changeIds.push(id);
    const next = edit(loaded[i] as unknown as FilesDb) as unknown as AnyDb;
    await writeChanges(people[who], company, diffRecords(loaded[i], next, sorts[i], who), { id, description: who });
  }
  const end = (await loadRecords(people.ana, company, new Map())) as unknown as FilesDb;
  fileRecords += end.fileRefs.length;
  return { end, changeIds };
}
let fileRecords = 0;

/** Runs the pair both ways round; `expect` checks the data afterwards, either way. */
async function pair(what: string, from: FilesDb, ana: (d: FilesDb) => FilesDb, ben: (d: FilesDb) => FilesDb, expect: (end: FilesDb) => [boolean, string]) {
  for (const [label, order] of [['Ben saves last', [['ana', ana], ['ben', ben]]], ['Ana saves last', [['ben', ben], ['ana', ana]]]] as const) {
    const { end } = await race(from, order[0] as ['ana', typeof ana], order[1] as ['ben', typeof ben]);
    const [ok, detail] = expect(end);
    check(ok, `${what}, ${label}: ${detail}`);
  }
}

const expectShown = (tags: string[], links: RecordRef[]) => (end: FilesDb): [boolean, string] => {
  const s = shown(end);
  return [same(s.tags, tags) && same(s.links, ids(links)), `tags [${s.tags.join(', ')}], links [${s.links.join(', ')}]`];
};

// starting points
const tagged = tag(start, 'tag-plans');
const linkedA = link(start, A);
const taggedLinkedAB = link(link(tagged, A), B);

await pair('Ana tags Plans, Ben tags Permit', start, (d) => tag(d, 'tag-plans'), (d) => tag(d, 'tag-permit'), expectShown(['tag-plans', 'tag-permit'], []));
await pair('both tag Plans', start, (d) => tag(d, 'tag-plans'), (d) => tag(d, 'tag-plans'), expectShown(['tag-plans'], []));
await pair('Ana tags Permit, Ben links to job A (file tagged Plans)', tagged, (d) => tag(d, 'tag-permit'), (d) => link(d, A), expectShown(['tag-plans', 'tag-permit'], [A]));
await pair('Ana tags Plans, Ben links to job A (file with nothing yet)', start, (d) => tag(d, 'tag-plans'), (d) => link(d, A), expectShown(['tag-plans'], [A]));
await pair('Ana tags Permit, Ben unlinks job A (file tagged Plans, linked to A and B)', taggedLinkedAB, (d) => tag(d, 'tag-permit'), (d) => unlink(d, A), expectShown(['tag-plans', 'tag-permit'], [B]));
await pair('Ana links to job A, Ben to job B', start, (d) => link(d, A), (d) => link(d, B), expectShown([], [A, B]));
await pair('Ana links to job B, Ben to a person (file linked to A)', linkedA, (d) => link(d, B), (d) => link(d, P), expectShown([], [A, B, P]));
await pair('both link to job A', start, (d) => link(d, A), (d) => link(d, A), expectShown([], [A]));
await pair("Ana untags the file's only tag, Ben links it to job A", tagged, (d) => untag(d, 'tag-plans'), (d) => link(d, A), expectShown([], [A]));
await pair("Ana unlinks the file's only link, Ben tags it Plans", linkedA, (d) => unlink(d, A), (d) => tag(d, 'tag-plans'), expectShown(['tag-plans'], []));
await pair('Ana tags COI, Ben tags A-201 (two files)', start, (d) => tag(d, 'tag-insurance', [other]), (d) => tag(d, 'tag-plans'), (end) => {
  const [a, b] = [shown(end, coi.fileId), shown(end)];
  return [same(a.tags, ['tag-insurance']) && same(b.tags, ['tag-plans']), `COI [${a.tags}], A-201 [${b.tags}]`];
});

// Deleting a tag while someone tags a file with it: the tag is gone (the deletion holds), the other
// person's tagging is kept in the data and listed nowhere, and undoing the deletion brings it back.
for (const ben of [false, true]) {
  const del = (d: FilesDb) => F.removeTag(d, 'tag-permit');
  const add = (d: FilesDb) => tag(d, 'tag-permit');
  const { end, changeIds } = await race(tagged, ben ? ['ben', add] : ['ana', del], ben ? ['ana', del] : ['ben', add]);
  const s = shown(end);
  const gone = !end.fileTags.some((t) => t.id === 'tag-permit');
  const rows = (await pg.query<any>(`select * from public.record_history where change_id = $1`, [changeIds[ben ? 1 : 0]])).rows;
  const entries = rows.map((r): ResolvedEntry => ({ seq: Number(r.seq), collection: r.collection, recordId: r.record_id, op: r.op, before: r.before, after: r.after, at: r.at, by: r.by, clientId: null, changeId: r.change_id, description: r.description, context: null, who: { name: 'Ana' }, via: { kind: 'person' } }));
  const plan = planUndo(end as unknown as Db, changeToUndo(entries, end as unknown as Db)!, { accountId: ANA, admin: true }, { skipConflicts: false });
  const back = shown(plan.next as unknown as FilesDb);
  check(gone && same(s.tags, ['tag-plans']) && !plan.conflicts.length && same(back.tags, ['tag-plans', 'tag-permit']),
    `Ana deletes the tag Permit while Ben tags the file Permit, ${ben ? 'Ana' : 'Ben'} saves last: Permit is gone and the file shows [${s.tags}]; undoing the deletion (${plan.conflicts.length} conflicts) shows [${back.tags}]`);
}

// A file's tagging undoes on its own after the same files were linked: issue 1 of the review.
{
  const three = [file, other];
  const { end, changeIds } = await race(start, ['ana', (d) => tag(d, 'tag-permit', three)], ['ben', (d) => d]);
  await writeChanges(people.ben, company, diffRecords(end as unknown as AnyDb, link(end, A, three) as unknown as AnyDb, new Map(), 'ben'), { id: crypto.randomUUID(), description: 'link' });
  const now = (await loadRecords(people.ana, company, new Map())) as unknown as FilesDb;
  const rows = (await pg.query<any>(`select * from public.record_history where change_id = $1`, [changeIds[0]])).rows;
  const entries = rows.map((r): ResolvedEntry => ({ seq: Number(r.seq), collection: r.collection, recordId: r.record_id, op: r.op, before: r.before, after: r.after, at: r.at, by: r.by, clientId: null, changeId: r.change_id, description: r.description, context: null, who: { name: 'Ana' }, via: { kind: 'person' } }));
  const plan = planUndo(now as unknown as Db, changeToUndo(entries, now as unknown as Db)!, { accountId: ANA, admin: true }, { skipConflicts: false });
  const after = [shown(plan.next as unknown as FilesDb), shown(plan.next as unknown as FilesDb, coi.fileId)];
  check(!plan.conflicts.length && after.every((s) => !s.tags.length && same(s.links, ids([A]))),
    `tag two files, then link the same two to a job: undoing the tagging has ${plan.conflicts.length} conflicts and leaves both files linked to job A and untagged`);
}

const tagLinkRecords = fileRecords;

// Fresh names: two people open Files at the same moment and both apply what Dropbox says (the
// Files service's `changes`), each without seeing the other's save. Both write the same facts, so
// either way round the data ends the same; whoever loads afterwards and applies them again writes
// nothing. Then a missing file is relinked to the one in its place, and that change undoes as one.
{
  const dbx = (id: string, name: string, path: string): F.FileSubject => ({ id: F.dropboxRefId(id), name, ref: { id: F.dropboxRefId(id), name, path, size: 1000, modified: '2026-11-12T09:30:00Z' } });
  const a101 = dbx('id:a101', 'A101.pdf', '/Jobs/2243 Lincoln/Plans/A101.pdf');
  const annotated = link(tag(start, 'tag-plans', [a101]), A, [a101]);
  const renamed: FileChange[] = [{ kind: 'seen', file: { kind: 'file', id: 'id:a101', name: 'A101 rev B.pdf', path: '/Jobs/2243 Lincoln/Plans/A101 rev B.pdf', root: 'jobs', size: 1100, modified: '2026-11-29T09:00:00Z', thumbnail: false } }];
  const apply = (d: FilesDb) => F.applyChanges(d, renamed);
  for (const order of [['ana', 'ben'], ['ben', 'ana']] as const) {
    const { end } = await race(annotated, [order[0], apply], [order[1], apply]);
    const ref = end.fileRefs.find((r) => r.id === 'dropbox:id:a101');
    const again = diffRecords(end as unknown as AnyDb, F.applyChanges(end, renamed) as unknown as AnyDb, new Map(), 'ana');
    check(ref?.name === 'A101 rev B.pdf' && ref.size === 1100 && shown(end, 'dropbox:id:a101').tags.join() === 'tag-plans' && again.upserts.length === 0 && again.deletes.length === 0,
      `both apply the same rename, ${order[1] === 'ana' ? 'Ana' : 'Ben'} saves last: the fileRef reads ${ref?.name}, the tag stays, and applying it again writes ${again.upserts.length + again.deletes.length} records`);
  }
  // relink: the file went missing and a new one with its name is in its folder
  const gone = F.applyChanges(annotated, [{ kind: 'gone', id: 'id:a101', since: '2026-11-29T10:00:00.000Z', candidate: renamed[0].kind === 'seen' ? { ...renamed[0].file, id: 'id:a101-new', name: 'A101.pdf', path: '/Jobs/2243 Lincoln/Plans/A101.pdf' } : undefined }]);
  const to: FileRef = { id: F.dropboxRefId('id:a101-new'), name: 'A101.pdf', path: '/Jobs/2243 Lincoln/Plans/A101.pdf', size: 1200, modified: '2026-11-29T11:00:00Z' };
  const { end, changeIds } = await race(gone, ['ana', (d) => F.relinkFile(d, 'dropbox:id:a101', to)], ['ben', (d) => d]);
  const moved = shown(end, 'dropbox:id:a101-new');
  const left = [...end.fileTaggings, ...end.fileLinks, ...end.fileRefs].filter((r) => r.id.startsWith('dropbox:id:a101|') || r.id === 'dropbox:id:a101');
  const rows = (await pg.query<any>(`select * from public.record_history where change_id = $1`, [changeIds[0]])).rows;
  const entries = rows.map((r): ResolvedEntry => ({ seq: Number(r.seq), collection: r.collection, recordId: r.record_id, op: r.op, before: r.before, after: r.after, at: r.at, by: r.by, clientId: null, changeId: r.change_id, description: r.description, context: null, who: { name: 'Ana' }, via: { kind: 'person' } }));
  check(moved.tags.join() === 'tag-plans' && same(moved.links, ids([A])) && !left.length && rows.length === 6,
    `relinking saves as one change (${rows.length} records: a tagging, a link and a fileRef out, three in): the new file has the tag and the link, and nothing is left under the old id`);
  const plan = planUndo(end as unknown as Db, changeToUndo(entries, end as unknown as Db)!, { accountId: ANA, admin: true }, { skipConflicts: false });
  const back = plan.next as unknown as FilesDb;
  check(!plan.conflicts.length && shown(back, 'dropbox:id:a101').tags.join() === 'tag-plans' && same(shown(back, 'dropbox:id:a101').links, ids([A])) && !!back.fileRefs.find((r) => r.id === 'dropbox:id:a101')?.missing && !shown(back, 'dropbox:id:a101-new').tags.length,
    `undoing the relink (${plan.conflicts.length} conflicts) puts the tag, the link and the missing fileRef back on the old id`);

  // Ana relinks while Ben, who loaded before, tags or links the old file: Ben's record lands on the
  // old id, which has no fileRef any more. The next `changes` reports the old id gone (the app sends
  // it with no path, so with no candidate), and the row must read like any other missing file.
  const ben: [string, (d: FilesDb) => FilesDb][] = [['tags the old file Permit', (d) => tag(d, 'tag-permit', [a101])], ['links the old file to job B', (d) => link(d, B, [a101])]];
  for (const [what, edit] of ben) for (const order of [['ana', 'ben'], ['ben', 'ana']] as const) {
    const relink = (d: FilesDb) => F.relinkFile(d, 'dropbox:id:a101', to);
    const { end } = await race(gone, order[0] === 'ana' ? ['ana', relink] : ['ben', edit], order[0] === 'ana' ? ['ben', edit] : ['ana', relink]);
    const told = F.applyChanges(end, [{ kind: 'gone', id: 'id:a101', since: '2026-11-29T12:00:00.000Z' }]);
    const ref = told.fileRefs.find((r) => r.id === 'dropbox:id:a101');
    const entry = F.fileEntries(told, NOTABLE, []).find((e) => e.ref === 'dropbox:id:a101');
    const offered = F.whyNotRelink(told, 'dropbox:id:a101', to);
    const after = F.relinkFile(told, 'dropbox:id:a101', to);
    const stranded = [...after.fileTaggings, ...after.fileLinks].filter((x) => x.file === 'dropbox:id:a101').length;
    const onNew = shown(after, 'dropbox:id:a101-new');
    check(entry?.file.name === 'A101.pdf' && ref?.missing?.since === '2026-11-29T10:00:00.000Z' && ref.missing.candidate === 'id:a101-new' && offered === '' && !stranded
      && (what.includes('Permit') ? onNew.tags.includes('tag-permit') : onNew.links.includes(`jobs:${B.id}`)),
      `Ben ${what} while Ana relinks, ${order[1] === 'ana' ? 'Ana' : 'Ben'} saves last: the row reads ${entry?.file.name}, missing since ${ref?.missing?.since} with the new file as the candidate (${offered || 'relink offered'}), and relinking moves Ben's change too (new file: tags [${onNew.tags}], links [${onNew.links}])`);
  }
}

// Two jobs at one address (the template names their folders the same), and two people press Make
// folder on them at the same moment. Each browser's list of other jobs' folders is stale, so the
// Files service makes the folder for one and hands the same folder to the other, and both links are
// saved: different record ids, so the sync keeps both. That isn't prevented (the sync has no
// transactions). Both jobs' Files tabs say so, one job keeps the folder by a rule both browsers
// agree on, and only the other is offered a folder of its own, made when someone presses it. Then
// no two jobs' records point at one folder.
{
  const t = JF.jobTemplate(start)!;
  const twin = { ...jobB, address: jobA.address };
  const twins: FilesDb = { ...start, jobs: start.jobs.map((j) => (j.id === twin.id ? twin : j)) };
  const name = JF.folderName(t, jobA);
  const reply = (id: string, made: boolean) => ({ folder: { id, name, path: `/Jobs/${name}` }, made, subfolders: t.subfolders.map((s) => ({ key: s.id, folder: { id: `${id}-${s.id}`, name: s.name, path: `/Jobs/${name}/${s.name}` }, made })) });
  const sharing = (d: FilesDb) => {
    const linked = d.recordFolders.filter((f) => f.of.collection === 'jobs').map((f) => f.folderId);
    return linked.length - new Set(linked).size;
  };
  const tab = (d: FilesDb, job: typeof jobA) => {
    const share = JF.folderShare(d, job);
    return folderCheck(JF.jobFolderOf(d, job), t, { state: 'listed', folder: reply('id:shared', false).folder, root: 'jobs', entries: [], ...(share ? { sharedWith: share.other.name, keepsShared: share.keeps } : {}) }, []).find((f) => f.kind === 'shared');
  };
  const lower = jobA.id < twin.id ? jobA : twin;
  const at = '2026-11-29T10:00:00.000Z', later = '2026-11-29T10:00:00.001Z';
  const cases: [string, [string, string], typeof jobA][] = [['Ana a moment before Ben', [at, later], jobA], ['Ben a moment before Ana', [later, at], twin], ['at the same millisecond', [at, at], lower]];
  for (const [when, [anaAt, benAt], keeps] of cases) for (const order of [['ana', 'ben'], ['ben', 'ana']] as const) {
    const label = `${when}, ${order[1] === 'ana' ? 'Ana' : 'Ben'} saves last`;
    const save = { ana: (d: FilesDb) => JF.saveJobFolder(d, jobA, reply('id:shared', true), anaAt), ben: (d: FilesDb) => JF.saveJobFolder(d, twin, reply('id:shared', false), benAt) };
    const { end } = await race(twins, [order[0], save[order[0]]], [order[1], save[order[1]]]);
    check(sharing(end) === 1, `${label}: both links are saved, one folder for two jobs (the race isn't prevented)`);
    const other = keeps.id === jobA.id ? twin : jobA;
    const [mine, theirs] = [tab(end, keeps), tab(end, other)];
    check(mine?.kind === 'shared' && mine.with === other.name && mine.keeps === true && theirs?.kind === 'shared' && theirs.with === keeps.name && theirs.keeps === false,
      `${label}: both Files tabs say so and name the other job; ${keeps.name} keeps the folder (${mine && 'keeps' in mine ? mine.keeps : '?'} / ${theirs && 'keeps' in theirs ? theirs.keeps : '?'})`);
    check(!!theirs && ignoreFinding(end, other, theirs) === end, `${label}: it can't be ignored`);
    check(!JF.otherJobsFolders(end, keeps).includes('id:shared') && JF.otherJobsFolders(end, other).includes('id:shared') && JF.folderOwner(end, 'id:shared')?.id === keeps.id,
      `${label}: ${keeps.name} can still make its missing folders in it; ${other.name}'s requests name it as another job's`);
    // the way out, on the other job's tab: a folder of its own, named with its own name, made only when pressed
    const own = JF.distinctFolderName(end, t, other, [name], '/Jobs');
    const req = JF.jobFolderRequest(t, other, JF.jobFolderOf(end, other), true, { others: JF.otherJobsFolders(end, other), name: own });
    check(own === `${name} - ${other.name}` && req.name === own && !req.folder && !!req.others?.includes('id:shared'), `${label}: the way out asks for “${own}”, never the shared folder`);
    const made = { folder: { id: 'id:own', name: own, path: `/Jobs/${own}` }, made: true, subfolders: [] };
    const after = (await race(end, [order[1], (d) => JF.saveJobFolder(d, other, made)], [order[0], (d) => d])).end;
    check(sharing(after) === 0 && JF.jobFolderOf(after, keeps)?.folderId === 'id:shared' && JF.jobFolderOf(after, other)?.folderId === 'id:own' && !tab(after, keeps) && !tab(after, other),
      `${label}: after the way out no two records point at one folder (${after.recordFolders.map((f) => `${f.of.id}→${f.folderId}`).join(', ')}), ${keeps.name}'s link is untouched, and neither tab reports it`);
  }
  // links saved before they were timed (shared before #99): the lower job id keeps it, in every browser
  const old = (job: typeof jobA) => ({ id: JF.recordFolderId({ collection: 'jobs', id: job.id }), of: { collection: 'jobs', id: job.id }, provider: 'dropbox' as const, folderId: 'id:shared', lastPath: `/Jobs/${name}`, subfolders: {} });
  for (const recs of [[old(jobA), old(twin)], [old(twin), old(jobA)]]) {
    const d: FilesDb = { ...twins, recordFolders: recs };
    check(JF.folderOwner(d, 'id:shared')?.id === lower.id && JF.folderShare(d, lower)?.keeps === true && JF.folderShare(d, lower.id === jobA.id ? twin : jobA)?.keeps === false, `untimed links, in either order: ${lower.name} (the lower job id) keeps the folder`);
  }
  const mixed: FilesDb = { ...twins, recordFolders: [{ ...old(lower), linked: at }, old(lower.id === jobA.id ? twin : jobA)] };
  check(JF.folderShare(mixed, lower)?.keeps === false, 'a timed link and an untimed one: the untimed one was linked before links were timed, so it keeps the folder');
}

check(tagLinkRecords === 0, `no tag or link change wrote a file record (${tagLinkRecords} after all the races)`);

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
