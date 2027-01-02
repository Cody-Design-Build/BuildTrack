import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { db, company, owner, admin, creator, editor } from './surface-fixture.mjs';

const query = async (sql, args=[company]) => (await db.query(sql,args)).rows;
const sql = readFileSync(new URL('../operations/permission-review.sql',import.meta.url),'utf8')
  .replace(":'company'", '$1');
const review = async () => new Map((await query(sql)).map(row => [row.user_id,row]));
for (const table of ['permissions.enforcement','permissions.roles','permissions.grants',
  'permissions.assignments','permissions.collections','plaid_private.feeds',
  'plaid_private.accounts','plaid_private.transactions']) {
  assert.deepEqual(await query('select 1 from '+table,[]),[],table);
}
// Include new private tables automatically, even when fixtures contain no rows.
assert.deepEqual(await query(`
  select n.nspname, c.relname, r.rolname
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  cross join pg_roles r
  where n.nspname in ('permissions','plaid_private')
    and c.relkind in ('r','p','v','m','f')
    and r.rolname in ('anon','authenticated','service_role')
    and has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
`,[]),[]);
const pm=randomUUID(), finance=randomUUID();
await query("insert into permissions.roles values ($1,$2,'Project Manager'),($1,$3,'Financial Editor')",
  [company,pm,finance]);
await query('insert into permissions.assignments values ($1,$2,$4),($1,$2,$5),($1,$3,$5)',
  [company,pm,finance,creator,editor]);
await query(`insert into permissions.grants(company_id,role_id,resource,action) values
  ($1,$2,'jobs','read_assigned'),($1,$3,'jobs.financials','read'),
  ($1,$3,'banking.accounts','read'),($1,$3,'banking.transactions','read')`,[company,pm,finance]);
await query("insert into public.records(company_id,collection,id,data) values ($1,'jobs','one','{\"id\":\"one\",\"total\":42}')");
const staged=await review();
assert.equal(staged.size,4);
assert.equal(staged.get(admin).grant_count,0);
assert.equal(staged.get(creator).empty_job_scope,true);
assert.equal(staged.get(editor).paired_bank_grants,true);
assert.deepEqual(staged.get(editor).roles,['Financial Editor','Project Manager']);
assert.equal(staged.get(owner).confirmed_owner_present,true);
assert.equal(staged.get(owner).enforced,false);
await query("insert into permissions.role_jobs(company_id,role_id,job_id) values ($1,$2,'one')",[company,pm]);
await query('update public.company_members set workspace_enabled=true where company_id=$1');
for (const user of [creator,editor,admin,owner]) await query('insert into auth.sessions values ($1,$2)',[user,user]);

async function session(user) {
  await query("select set_config('test.uid',$1,false),set_config('test.session_id',$1,false)",[user]);
  await db.exec('set role authenticated');
  try {
    return (await query(`select public.record_access_mode($1) restricted,
      public.banking_access($1) bank, public.scoped_jobs($1) jobs,
      exists(select from public.records where company_id=$1 and collection='jobs') raw`))[0];
  } finally { await db.exec('reset role'); }
}
assert.equal((await session(editor)).bank,'denied');
await query('insert into permissions.enforcement values ($1)');
assert.equal((await review()).get(creator).empty_job_scope,false);
assert.equal((await review()).get(editor).enforced,true);
assert.equal((await session(owner)).raw,true);
assert.equal((await session(admin)).raw,false);
assert.deepEqual((await session(creator)).jobs[0].data,{id:'one'});
assert.equal((await session(creator)).bank,'denied');
assert.equal((await session(editor)).bank,'reader');
assert.equal((await session(editor)).jobs[0].data.total,42);
await query('delete from permissions.assignments where company_id=$1 and role_id=$2',[company,finance]);
assert.equal((await session(editor)).bank,'denied');
assert.deepEqual((await session(editor)).jobs[0].data,{id:'one'});
await query('delete from permissions.enforcement where company_id=$1');
assert.equal((await session(admin)).raw,true);
assert.equal((await review()).get(editor).enforced,false);
assert.deepEqual((await review()).get(editor).roles,['Project Manager']);
await query('update auth.users set email_confirmed_at=null where id=$1',[owner]);
assert.equal((await review()).get(admin).confirmed_owner_present,false);
await db.close();
console.log('PASS empty installation, operator review, activation, overlapping roles, revocation and recovery');
