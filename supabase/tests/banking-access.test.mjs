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
await db.close();
console.log('PASS banking session, paired grants, staging, private tables and revocation');
