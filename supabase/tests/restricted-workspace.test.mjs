import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, owner, creator, other } from './surface-fixture.mjs';

const role = randomUUID();
for (const user of [creator, owner, other])
  await db.query('insert into auth.sessions values ($1,$2)',[user,user]);
await db.query('update public.company_members set workspace_enabled=true where company_id=$1',[company]);
async function access(user=creator, client='', session=user) {
  await db.query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false),set_config('test.session_id',$3,false)",[user,client,session]);
  await db.exec('set role authenticated');
  try {
    const rows = async name => (await db.query('select * from public.'+name+'()')).rows;
    return { scoped: await rows('restricted_workspace_access'), full: await rows('workspace_access'),
      delegated: await rows('agent_delegation_access') };
  } finally { await db.exec('reset role'); }
}
const none = { scoped: [], full: [], delegated: [] };
assert.equal((await access()).full.length,1);
await db.query('insert into permissions.enforcement values ($1)',[company]);
const expected = { company_id:company, user_id:creator, chat:false, connections:false, provider_tools:false };
const check = async () => assert.deepEqual(await access(),{...none,scoped:[expected]});
await check();
await db.query("insert into permissions.roles values ($1,$2,'Chat')",[company,role]);
await db.query('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
await db.query("insert into permissions.grants values ($1,$2,'workspace.chat','use','disabled')",[company,role]);
expected.chat=true;
await check();
await db.query("insert into permissions.grants values ($1,$2,'workspace.connections','use','review')",[company,role]);
expected.connections=true;
await check();
await db.exec("update permissions.grants set agent='automatic' where resource='workspace.connections'");
expected.provider_tools=true;
await check();
assert.deepEqual(await access(other),none);
assert.deepEqual(await access(creator,'external'),none);
assert.deepEqual(await access(creator,'',owner),none);
assert.equal((await access(owner)).full.length,1);
await db.exec("delete from permissions.grants where resource='workspace.chat'");
expected.chat=false;
await check();
await db.exec('delete from permissions.assignments');
expected.connections=expected.provider_tools=false;
await check();
await db.exec('update public.company_members set workspace_enabled=false');
assert.deepEqual(await access(),none);
await db.close();
console.log('PASS restricted chat and provider separation, revocation and isolation');
