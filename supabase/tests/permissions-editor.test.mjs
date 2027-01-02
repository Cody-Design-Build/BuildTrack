import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, owner, admin, creator, other } from './surface-fixture.mjs';

const session = randomUUID();
await db.query('insert into auth.sessions values ($1,$2)', [session,owner]);
async function call(user, sql, args, client = '', sid = session) {
  await db.query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false),set_config('test.session_id',$3,false)",[user,client,sid]);
  await db.exec('set role authenticated');
  try { return (await db.query('select public.' + sql + ' result',args)).rows[0].result; }
  finally { await db.exec('reset role'); }
}
const state = (user=owner) => call(user,'permissions_state($1)',[company]);
const propose = (revision,change,user=owner) => call(user,'propose_permissions($1,$2,$3)',[company,revision,change],'oauth');
const apply = (id,client='',sid=session) => call(owner,'apply_permissions($1,$2)',[company,id],client,sid);
const secondOwner = randomUUID();
await db.query("insert into auth.users(id,email) values ($1,'second@example.org')",[secondOwner]);
await db.query("insert into public.company_members(company_id,user_id,role) values ($1,$2,'owner')",[company,secondOwner]);
await db.query("insert into auth.sessions values ('second',$1)",[secondOwner]);
const elsewhere = randomUUID();
await db.query("insert into public.companies(id) values ($1)",[elsewhere]);
await db.query(`insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','oak','{"id":"oak","name":"Oak","projectedCost":123}'),
  ($1,'tasks','task','{"id":"task","name":"Other"}'),
  ($2,'jobs','elm','{"id":"elm","name":"Elm"}')`,[company,elsewhere]);
const initial = await state();
assert.deepEqual(initial.jobs,[{id:'oak',name:'Oak'}]);
assert.equal(initial.enabled,false);
assert.deepEqual(initial.roles,[]);
const jobs = {resource:'jobs',action:'read',agent:'review'};
const role = {op:'save',name:'Project Manager',id:null,members:[creator],grants:[jobs]};
for (const user of [admin,creator,other]) {
  await assert.rejects(state(user),/owner/);
  await assert.rejects(propose(initial.revision,role,user),/owner/);
}
for (const invalid of [{jobIds:['elm']}, {jobIds:['task']}, {jobIds:['oak','oak']},
  {jobIds:[null]}, {jobIds:'oak'}, {members:[other]}, {members:[creator,creator]}, {grants:[jobs,jobs]},
  {grants:[{...jobs,action:'anything'}]}, {grants:[{...jobs,agent:'allow'}]}, {id:randomUUID()}, {name:''}]) {
  await assert.rejects(propose(initial.revision,{...role,...invalid}), /Invalid|Unknown/);
}
const discarded = await propose(initial.revision,role);
await assert.rejects(call(owner,'discard_permissions($1,$2)',[company,discarded],'oauth'),/owner/);
await call(owner,'discard_permissions($1,$2)',[company,discarded]);
await assert.rejects(apply(discarded), /missing/);
const first = await propose(initial.revision,role);
const stale = await propose(initial.revision,{...role,name:'Another'});
assert.deepEqual((await state()).roles,[]);
assert.deepEqual((await state()).proposals.find(p=>p.id===first).change,role);
assert.deepEqual((await state(secondOwner)).proposals,[]);
await assert.rejects(call(secondOwner,'apply_permissions($1,$2)',[company,first],'','second'),/missing/);
await db.exec('set role authenticated');
await assert.rejects(db.query('select * from permissions.proposals'),/permission denied/);
await db.exec('reset role');
await assert.rejects(apply(first,'oauth'),/directly/);
await assert.rejects(apply(first,'',randomUUID()),/directly/);
await assert.rejects(call(owner,'apply_permissions($1,$2)',[randomUUID(),first]), /missing/);
await apply(first);
await assert.rejects(apply(first),/missing/);
await assert.rejects(apply(stale),/changed/);
await assert.rejects(propose(initial.revision,role),/changed/);
const saved = await state();
assert.equal(saved.audit.length,3);
assert.ok(saved.audit.every(event=>event.actor===owner));
assert.equal(saved.proposals.length,0);
const id = saved.roles[0].id;
const updated = {...role,id,name:'Project Lead',members:[admin],grants:[{...jobs,agent:'disabled'}]};
await apply(await propose(saved.revision,updated));
const edited = await state();
assert.deepEqual({...edited.roles[0],op:'save'},{...updated,jobIds:[]});
const scoped = {...updated,jobIds:['oak']};
const replaced = await propose(edited.revision,scoped);
await db.query("delete from public.records where company_id=$1 and id='oak'",[company]);
await db.query(`insert into public.records(company_id,collection,id,data)
  values ($1,'jobs','oak','{"id":"oak","name":"Oak"}')`,[company]);
await assert.rejects(apply(replaced),/changed/);
const renamed = await propose((await state()).revision,scoped);
await db.query(`update public.records set data=data || '{"name":"Oak Street"}' where company_id=$1 and id='oak'`,[company]);
await assert.rejects(apply(renamed),/changed/);
await apply(await propose((await state()).revision,scoped));
assert.deepEqual((await state()).roles[0].jobIds,['oak']);
await apply(await propose((await state()).revision,{...updated,name:'Renamed'}));
assert.deepEqual((await state()).roles[0].jobIds,['oak'], 'omitted jobs preserved');
await apply(await propose((await state()).revision,{...updated,jobIds:[]}));
assert.deepEqual((await state()).roles[0].jobIds,[]);
await apply(await propose((await state()).revision,scoped));
await db.query("delete from public.records where company_id=$1 and id='oak'",[company]);
const cleared = await state();
assert.deepEqual(cleared.roles[0].jobIds,[]);
assert.equal(cleared.audit[0].entity,'role_jobs');
assert.equal(cleared.audit[0].operation,'DELETE');
const remove = {op:'delete',id};
const expired = await propose(cleared.revision,remove);
await db.query('update permissions.proposals set expires_at=now() where id=$1',[expired]);
await assert.rejects(apply(expired),/expired/);
const pending = await propose(cleared.revision,remove);
await db.query("update public.company_members set role='admin' where user_id=$1",[owner]);
await assert.rejects(apply(pending),/owner/);
await db.query("update public.company_members set role='owner' where user_id=$1",[owner]);
await apply(await propose((await state()).revision,remove));
assert.deepEqual((await state()).roles,[]);
await db.close();
console.log('PASS owner review, expiry, revocation, isolation, audit and role lifecycle');
