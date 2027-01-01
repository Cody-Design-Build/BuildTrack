import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, creator, other } from './surface-fixture.mjs';

const role = randomUUID(), unrelated = randomUUID();
const query = async (sql, args = []) => (await db.query(sql,args)).rows;
async function as(sql, args=[company], user=creator, client='') {
  await query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false)",[user,client]);
  await db.exec('set role authenticated');
  try { return await query(sql,args); } finally { await db.exec('reset role'); }
}
const grant = (resource,action) => query('insert into permissions.grants(company_id,role_id,resource,action) values ($1,$2,$3,$4)',[company,role,resource,action]);
const projection = async (user,client) => (await as('select public.scoped_jobs($1) jobs,public.scoped_accounts($1) accounts',[company],user,client))[0];
const visible = async () => (await as('select id from public.records where company_id=$1 order by id')).map(r=>r.id);
const save = (...items) => as("select public.save_records_v2($1,'{}',$2)",[company,JSON.stringify(items)]);
const job = (id,patch={}) => ({id,collection:'jobs',data:{id,name:'Changed',...patch}});
const task = jobId => ({id:'task',collection:'tasks',data:{id:'task',jobId,done:true}});
await query('insert into permissions.enforcement values ($1)',[company]);
await query("insert into permissions.roles values ($1,$2,'Site Manager'),($1,$3,'Other')",[company,role,unrelated]);
await query('insert into permissions.assignments values ($1,$2,$4),($1,$3,$4)',[company,role,unrelated,creator]);
for (const [kind,id,fields] of [
  ['accounts','a',{name:'Vendor',taxId:'sample',taxIdType:'EIN',bankRoutingNumber:'sample',bankAccountNumber:'sample'}],
  ['jobs','first',{name:'First',total:120,projectedCost:80}],['jobs','second',{name:'Other',total:900}],
  ['budgets','b',{jobId:'first'}],['budgets','other',{jobId:'second'}],
  ['budgetLines','line',{budgetId:'b'}],['budgetLines','hidden',{budgetId:'other',jobId:'first'}],
  ['tasks','task',{jobId:'first'}],['tasks','private',{jobId:'first',privateFor:'someone'}],
  ['tasks','outside',{jobId:'second'}],['notes','note',{about:[{collection:'jobs',id:'first'}]}],
  ['notes','mixed',{about:[{collection:'jobs',id:'first'},{collection:'jobs',id:'second'}]}],
]) await query('insert into public.records(company_id,collection,id,data) values ($1,$2,$3,$4)',[company,kind,id,{id,...fields}]);
await query("insert into permissions.role_jobs(company_id,role_id,job_id) values ($1,$2,'first'),($1,$3,'second')",[company,role,unrelated]);
for (const resource of ['jobs','budgets','budgetLines','tasks','notes']) await grant(resource,'read_assigned');
for (const resource of ['jobs','tasks']) await grant(resource,'update_assigned');
await grant('accounts','read');
await grant('history','read');
assert.deepEqual(await visible(),['b','line','note','task']);
const projected = await projection();
assert.deepEqual(projected.jobs.map(r=>r.data),[{id:'first',name:'First'}]);
assert.deepEqual(projected.accounts.map(r=>r.data),[{id:'a',name:'Vendor'}]);
for (const denied of [await projection(other),await projection(creator,'oauth')])
  assert.deepEqual(denied,{jobs:[],accounts:[]});
assert.deepEqual(await as('select * from public.record_history where company_id=$1'),[]);
await assert.rejects(save(job('second')),/Job access denied/);
await assert.rejects(save(job('first',{total:120})),/Financial update denied/);
await assert.rejects(save(job('first'),task('second')),/row-level security/);
assert.equal((await projection()).jobs[0].data.name,'First');
await save(job('first'),task('first'));
const current = async () => (await query("select data from public.records where id='first'"))[0].data;
assert.deepEqual(await current(),{id:'first',name:'Changed',total:120,projectedCost:80});
await grant('jobs.financials','read');
await grant('accounts.sensitive','read');
assert.equal((await projection()).accounts[0].data.taxId,'sample');
assert.equal((await projection()).jobs[0].data.total,120);
await assert.rejects(save(job('first',{total:150})),/Financial update denied/);
assert.deepEqual(await as("update public.records set data='{}' where company_id=$1 and id='first' returning id"),[]);
await grant('jobs.financials','update');
await save(job('first',{total:150}));
assert.equal((await current()).total,150);
assert.equal((await current()).projectedCost,80);
await grant('jobs','read');
assert.equal((await projection()).jobs.length,2);
await assert.rejects(save(job('second')),/Job update denied/);
await query('delete from permissions.role_jobs where role_id=$1',[role]);
await assert.rejects(save(job('first')),/Job update denied/);
assert.deepEqual(await visible(),['a','first','second']);
await db.close();
console.log('PASS job-scoped reads, parent checks, field projection, protected edits and revocation');
