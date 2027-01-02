import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, creator, other } from './surface-fixture.mjs';

const role=randomUUID(), extra=randomUUID();
const run = (sql, args=[company]) => db.query(sql,args);
await run('insert into auth.sessions values ($1,$2)',[creator,creator]);
await run('update public.company_members set workspace_enabled=true where company_id=$1');
await run('insert into permissions.enforcement values ($1)');
await run("insert into permissions.roles values ($1,$2,'PM'),($1,$3,'Additional')",[company,role,extra]);
await run('insert into permissions.assignments values ($1,$2,$4),($1,$3,$4)',[company,role,extra,creator]);
await run(`insert into public.records(company_id,collection,id,data) values
 ($1,'jobs','j','{"id":"j","name":"Shop","total":900}'),
 ($1,'jobs','k','{"id":"k","name":"Other"}'),
 ($1,'tasks','t','{"id":"t","jobId":"j","name":"Measure","done":false,"description":"internal"}'),
 ($1,'tasks','p','{"id":"p","jobId":"j","name":"Private","privateFor":"someone"}'),
 ($1,'tasks','x','{"id":"x","jobId":"k","name":"Other"}')`);
await run("insert into permissions.role_jobs(company_id,role_id,job_id) values ($1,$2,'j')",[company,role]);
await run(`insert into permissions.grants values
 ($1,$2,'workspace.chat','use','disabled'),($1,$2,'jobs','read_assigned','automatic'),
 ($1,$2,'jobs','update_assigned','review'),($1,$2,'tasks','read_assigned','review'),
 ($1,$2,'tasks','update_assigned','automatic')`,[company,role]);
async function call(kind, args={}, reviewed=false, tenant=company, client='') {
  await run("select set_config('test.uid',$1,false),set_config('test.session_id',$1,false),set_config('test.client_id',$2,false)",[creator,client]);
  await db.exec('set role authenticated');
  try {
    return (await run('select public.agent_records($1,$2,$3,$4) result',[tenant,kind,args,reviewed])).rows[0].result;
  } finally {await db.exec('reset role');}
}
const [job] = await call('jobs');
assert.deepEqual(job,{id:'j',name:'Shop'});
assert.equal((await call('jobs')).length,1);
assert.deepEqual(await call('tasks'),{review:true});
assert.deepEqual(await call('tasks',{},true),[{id:'t',jobId:'j',name:'Measure',done:false}]);
const rename={id:'j',expectedName:'Shop',name:'Workshop'};
await assert.rejects(call('jobs',rename),/denied/);
await assert.rejects(call('jobs',{...rename,total:0},true),/denied/);
await assert.rejects(call('jobs',{...rename,id:'k',expectedName:'Other'},true),/denied/);
await call('jobs',rename,true);
await assert.rejects(call('jobs',rename,true),/denied/);
assert.equal((await run("select data from public.records where company_id=$1 and id='j'")).rows[0].data.total,900);
const done={id:'t',expectedName:'Measure',jobId:'j',done:true};
await call('tasks',done,true);
await assert.rejects(call('tasks',done,true),/denied/);
assert.equal((await call('tasks',{},true))[0].done,true);
await assert.rejects(call('tasks',{...done,jobId:'k',done:false},true),/denied/);
await assert.rejects(call('jobs',{},true,other),/denied/);
await assert.rejects(call('jobs',{},true,company,'oauth'),/denied/);
await assert.rejects(call('bills',{},true),/denied/);
await run("insert into permissions.grants values ($1,$2,'jobs','read','disabled')",[company,extra]);
assert.deepEqual(await call('jobs',{},true),[]);
await run('delete from permissions.assignments where role_id=$1',[extra]);
await run('delete from permissions.role_jobs where company_id=$1');
assert.deepEqual(await call('jobs'),[]);
await assert.rejects(call('tasks',{...done,done:false},true),/denied/);
await run('delete from permissions.assignments where company_id=$1');
await assert.rejects(call('jobs'),/denied/);
await db.close();
console.log('PASS restricted Agent reads, overlapping grants, reviewed changes and revocation');
