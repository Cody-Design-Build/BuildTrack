// Two people tag and link the same file at the same moment, through the real sync (diffRecords,
// writeChanges and save_records on PGlite, every migration applied) and the Files plugin's own
// rules. Both load the same data, change it, and save before seeing each other's change.
// Run with `node scripts/agent-test.mjs scripts/files-race.test.ts` (part of `npm run test:agent`).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { diffRecords, loadRecords, writeChanges, type AnyDb, type Sorts } from '../src/records';
import { NOTABLE, seed } from '../src/seed';
import { linkFiles, storedSubject, tagFiles, unlinkFiles } from '../src/plugins/files/files';
import type { FilesDb } from '../src/plugins/files/types';

let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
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
const ana = clientFor(ANA), ben = clientFor(BEN);

// the sample data with one bill holding a file
const base = seed() as FilesDb;
const bill = base.bills[0];
const plans = { fileId: 'f-plans', name: 'A-201 Floor Plan.pdf', type: 'application/pdf', size: 8_400_000, uploaded: '2026-11-28T10:00:00' };
const start: FilesDb = { ...base, bills: base.bills.map((b) => (b.id === bill.id ? { ...b, attachments: [plans] } : b)) };
const file = storedSubject(plans);
const [jobA, jobB] = start.jobs.filter((j) => j.id !== bill.jobId);

async function race(from: FilesDb, edits: [(d: FilesDb) => FilesDb, (d: FilesDb) => FilesDb]): Promise<FilesDb> {
  await pg.exec(`delete from public.records`);
  await writeChanges(ana, company, diffRecords({}, from as unknown as AnyDb, new Map(), 'setup'), { id: crypto.randomUUID(), description: 'setup' } as any);
  const [sa, sb]: Sorts[] = [new Map(), new Map()];
  const [da, db] = [await loadRecords(ana, company, sa), await loadRecords(ben, company, sb)];
  const [na, nb] = [edits[0](da as unknown as FilesDb), edits[1](db as unknown as FilesDb)];
  await Promise.all([
    writeChanges(ana, company, diffRecords(da, na as unknown as AnyDb, sa, 'ana'), { id: crypto.randomUUID(), description: 'ana' } as any),
    writeChanges(ben, company, diffRecords(db, nb as unknown as AnyDb, sb, 'ben'), { id: crypto.randomUUID(), description: 'ben' } as any),
  ]);
  return (await loadRecords(ana, company, new Map())) as unknown as FilesDb;
}
const toA = { collection: 'jobs', id: jobA.id }, toB = { collection: 'jobs', id: jobB.id };

let end = await race(start, [(d) => linkFiles(d, NOTABLE, [file], toA), (d) => linkFiles(d, NOTABLE, [file], toB)]);
check(end.fileLinks.length === 2 && end.fileRefs.length === 1, `two people link one untagged file to two jobs at once: both links kept (${end.fileLinks.length} of 2), one FileRef`);

const linked = linkFiles(start, NOTABLE, [file], toA);
end = await race(linked, [(d) => linkFiles(d, NOTABLE, [file], toB), (d) => linkFiles(d, NOTABLE, [file], { collection: 'people', id: d.people[0].id })]);
check(end.fileLinks.length === 3, `two people add a link each to a file that has one: all three kept (${end.fileLinks.length} of 3)`);

end = await race(start, [(d) => linkFiles(d, NOTABLE, [file], toA), (d) => linkFiles(d, NOTABLE, [file], toA)]);
check(end.fileLinks.length === 1, 'two people make the same link at once: one record');

end = await race(start, [(d) => tagFiles(d, [file], ['tag-plans']), (d) => tagFiles(d, [file], ['tag-permit'])]);
const kept = end.fileRefs[0]?.tags.length ?? 0;
check(kept === 1, `two people tag one file at once: ${kept} of 2 tags kept, the accepted clash (rare, shows, one click to redo)`);

end = await race(linked, [(d) => unlinkFiles(d, NOTABLE, [file.id], toA), (d) => linkFiles(d, NOTABLE, [file], toB)]);
check(end.fileLinks.length === 1 && end.fileLinks[0].to.id === jobB.id, `one person unlinks the last link while another links the file elsewhere: the new link is kept (FileRef ${end.fileRefs.length ? 'kept' : 'gone, and the page still lists the link'})`);

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll passed');
