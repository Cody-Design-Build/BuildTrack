import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const dir = new URL('../migrations/', import.meta.url);
await db.exec(readFileSync(new URL('./mock-supabase.sql', import.meta.url), 'utf8'));
for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()) {
  if (file.endsWith('_universal_links.sql')) {
    for (const [collection, data] of Object.entries({
      jobs: { id: 'j' },
      projects: { id: 'p' },
      people: { id: 'a' },
      accounts: { id: 'b' },
      jobLinks: { id: 'one', jobId: 'j', partyId: 'a', role: 'Customer' },
      projectLinks: { id: 'one', projectId: 'p', partyId: 'b', role: 'Designer' },
      memberships: { id: 'one', personId: 'a', accountId: 'b', title: 'Owner', primary: true },
    }))
      await db.query('insert into public.records(company_id,collection,id,data,sort) select id,$1,$2,$3,17 from public.companies limit 1', [
        collection,
        data.id,
        JSON.stringify(data),
      ]);
  }
  await db.exec(readFileSync(new URL(file, dir), 'utf8'));
}
const rows = (await db.query("select * from public.records where collection='links' order by id")).rows;
assert.equal(rows.length, 3);
assert.equal(rows[0].data.properties.role, 'Customer');
assert.equal(rows[1].data.properties.primary, true);
assert.equal(rows[2].data.to.collection, 'accounts');
assert.ok(rows.every((r) => r.sort === 17));
await db.exec("delete from public.records where collection='links' and id='jobLinks:one'");
const last = (await db.query('select * from public.record_history order by seq desc limit 1')).rows[0];
assert.equal(last.collection, 'jobLinks');
assert.equal(last.before.partyId, 'a');
assert.equal(last.record_id, 'one');
await assert.rejects(db.exec("update public.records set collection='memberships' where collection='links'"));
const add = (id,job) => db.query("insert into public.records(company_id,collection,id,data) values ($1,'links',$2,$3)",[rows[0].company_id,id,JSON.stringify({id,type:'related',from:{collection:'jobs',id:job},to:{collection:'projects',id:'p'}})]);
await assert.rejects(add('[missing]','missing'));
await add('[present]','j');
await db.exec("delete from public.records where collection='jobs' and id='j'");
assert.equal((await db.query("select from public.records where id='[present]'")).rows.length,0);
await db.close();
console.log('PASS populated universal link cutover and historical projections');
