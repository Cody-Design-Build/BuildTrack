import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, creator, owner, admin, other } from './surface-fixture.mjs';

const role = randomUUID();
const query = async (sql, args = []) => (await db.query(sql, args)).rows;
async function as(user, sql, args = [], client = '') {
  await query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false)", [user, client]);
  await db.exec('set role authenticated');
  try { return await query(sql, args); }
  finally { await db.exec('reset role'); }
}
const list = 'select id from public.records where company_id=$1 order by id';
const grant = (kind, action) => query('insert into permissions.grants(company_id,role_id,resource,action) values ($1,$2,$3,$4)', [company,role,kind,action]);
const save = (changes, deletes = []) => as(creator, "select public.save_records_v2($1,'{}',$2,$3)", [company, JSON.stringify(changes), JSON.stringify(deletes)]);
const job = (id, name) => ({ collection:'jobs', id, data:{id,name} });
await query(`insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','j','{"id":"j"}'),($1,'bills','b','{"id":"b"}'),
  ($1,'tasks','t','{"id":"t","privateFor":"another"}'),
  ($1,'$schema','collections','["jobs","bills"]'),($1,'$meta','plugins','{}'),
  ($1,'future','unknown','{}')`,[company]);
await query("insert into storage.objects(bucket_id,name) values ('files',$1)", [company+'/snapshot']);
await query("insert into public.share_links(company_id,token_hash,target_kind,target_id) values ($1,repeat('a',64),'invoice','i')",[company]);
assert.equal((await as(creator,list,[company])).length,6);
await query("update public.company_members set workspace_enabled=true where user_id=$1",[creator]);
await query("insert into auth.sessions values ('sample',$1)",[creator]);
await query("select set_config('test.session_id','sample',false)");
const workspace = 'select * from public.workspace_access()';
const delegation = 'select * from public.agent_delegation_access()';
assert.equal((await as(creator,workspace)).length,1);
assert.equal((await as(creator,delegation,[],'external')).length,1);
await query('insert into permissions.enforcement values ($1)',[company]);
assert.deepEqual(await as(creator,workspace),[]);
assert.deepEqual(await as(creator,delegation,[],'external'),[]);
assert.equal((await as(owner,list,[company])).length,6);
assert.deepEqual(await as(other,list,[company]),[]);
assert.deepEqual(await as(admin,list,[company]),[{id:'plugins'}]);
await query("insert into permissions.roles values ($1,$2,'Project Manager')",[company,role]);
await query('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
await grant('jobs','read');
await grant('jobs.financials','read');
await grant('tasks','read');
assert.deepEqual(await as(creator,list,[company]),[{id:'j'},{id:'plugins'}]);
assert.deepEqual(await as(creator,list,[company],'external'),[]);
for (const table of ['public.record_history','storage.objects','public.share_links']) {
  assert.deepEqual(await as(creator,'select * from '+table),[]);
  assert.ok((await as(owner,'select * from '+table)).length);
}
await grant('history','read');
assert.deepEqual(await as(creator,'select collection from public.record_history'),[{collection:'jobs'}]);
await assert.rejects(save([job('j','denied')]),/Job update denied/);
await grant('jobs','update');
await save([job('j','ok')]);
await assert.rejects(save([job('new','denied')]),/Create permission/);
await assert.rejects(save([job('j','rollback'),{collection:'bills',id:'b',data:{id:'b'}}]),/row-level security/);
await assert.rejects(save([job('j','rollback')],[{collection:'bills',id:'b'}]),/Delete permission/);
assert.deepEqual(await as(creator,"update public.records set id='moved' where id='j' returning id"),[]);
assert.deepEqual(await as(creator,"delete from public.records where id='j' returning id"),[]);
assert.equal((await query("select data from public.records where id='j'"))[0].data.name,'ok');
await grant('tasks','create');
const task = { collection:'tasks', id:'shared', data:{id:'shared',name:'Shared'} };
await save([task]);
await assert.rejects(save([task]), /row-level security/);
await assert.rejects(save([{ ...task, data:{...task.data,privateFor:'someone'} }]), /row-level security/);
await grant('jobs','create');
await save([job('new','allowed')]);
await query('delete from permissions.assignments where role_id=$1',[role]);
assert.deepEqual(await as(creator,list,[company]),[{id:'plugins'}]);
await assert.rejects(save([job('j','stale')]),/Job access denied/);
await query('delete from permissions.enforcement where company_id=$1',[company]);
assert.equal((await as(creator,list,[company])).length,8);
await db.close();
console.log('PASS staged company enforcement, restricted reads, writes, rollback and revocation');
