import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, owner, admin, creator, other } from './surface-fixture.mjs';

async function access(user, tenant = company, client = '', session = user) {
  await db.query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false),set_config('test.session_id',$3,false)", [user,client,session]);
  await db.exec('set role authenticated');
  try {
    return (await db.query('select public.banking_access($1) result', [tenant])).rows[0].result;
  } finally { await db.exec('reset role'); }
}
for (const user of [owner, admin, creator, other]) {
  await db.query('insert into auth.sessions values ($1,$2)', [user,user]);
}
await db.query('update public.company_members set workspace_enabled=true where company_id=$1',[company]);
assert.equal(await access(owner),'owner');
assert.equal(await access(owner,company,'external'),'denied');
assert.equal(await access(admin),'denied');
const accounts = randomUUID(), transactions = randomUUID();
await db.query("insert into permissions.roles values ($1,$2,'Accounts'),($1,$3,'Ledger')",[company,accounts,transactions]);
await db.query(`insert into permissions.grants values
  ($1,$2,'banking.accounts','read','automatic'),
  ($1,$3,'banking.transactions','read','automatic')`,[company,accounts,transactions]);
await db.query('insert into permissions.assignments values ($1,$2,$4),($1,$3,$4)',[company,accounts,transactions,creator]);
assert.equal(await access(creator),'denied', 'staged roles are inactive');
await db.query('insert into permissions.enforcement values ($1)',[company]);
assert.equal(await access(owner),'owner');
assert.equal(await access(creator),'reader');
assert.equal(await access(other),'denied');
assert.equal(await access(creator,randomUUID()),'denied');
assert.equal(await access(creator,company,'agent'),'denied');
assert.equal(await access(creator,company,'',owner),'denied');
assert.equal(await access(creator),'reader');
await db.exec('set role authenticated');
assert.deepEqual((await db.query('select * from public.workspace_access()')).rows,[]);
for (const sql of ['select * from plaid_private.accounts','delete from plaid_private.transactions']) {
  await assert.rejects(db.query(sql), /permission denied/);
}
await db.exec('reset role');
for (const role of [accounts,transactions]) {
  await db.query('delete from permissions.assignments where role_id=$1',[role]);
  assert.equal(await access(creator),'denied');
  await db.query('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
}
await db.query('update public.company_members set workspace_enabled=false where user_id=$1',[creator]);
assert.equal(await access(creator),'denied');
await db.query("insert into plaid_private.feeds(company_id,environment,name) values ($1,'sandbox','Demo')",[company]);
await db.query("insert into plaid_private.accounts(company_id,environment,name,account_id,active) values ($1,'sandbox','Demo','a',true)",[company]);
await db.query("insert into plaid_private.transactions values ($1,'sandbox','Demo','tx','a',current_date,false,false,12,'USD','{}')",[company]);
const key = (await db.query("select encode(sha256(convert_to(jsonb_build_array('Demo','tx')::text,'UTF8')),'hex') k")).rows[0].k;
const save = (revision,job=null,code=null) => db.query("select save_bank_coding($1,$2,'Materials',$3,$4,$5) rev",[company,key,job,code,revision]);
await db.query(`insert into public.records(company_id,collection,id,data) values
  ($1,'jobs','sample-job','{"id":"sample-job"}'), ($1,'costCodes','sample-code','{"id":"sample-code"}')`,[company]);
await access(creator);
await db.exec('set role authenticated');
await assert.rejects(save(0),/owner/i);
await assert.rejects(db.query('select bank_coding($1)',[company]),/owner/i);
await db.exec('reset role');
await access(owner);
await db.exec('set role authenticated');
await assert.rejects(save(0,'missing'),/job/i);
await assert.rejects(save(0,null,'missing'),/cost code/i);
assert.equal((await save(0,'sample-job','sample-code')).rows[0].rev,1);
await assert.rejects(save(0),/refresh/i);
assert.deepEqual((await db.query('select bank_coding($1) data',[company])).rows[0].data[key],{category:'Materials',job:'sample-job',code:'sample-code',revision:1});
await db.exec('reset role');
await db.exec("update plaid_private.transactions set pending=true");
await db.exec('set role authenticated');
await assert.rejects(save(1),/posted/i);
await db.exec('reset role');
await db.close();
console.log('PASS banking session, paired grants, staging, private tables and revocation');
