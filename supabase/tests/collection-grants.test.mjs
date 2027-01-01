import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, company, owner, creator } from './surface-fixture.mjs';

// One owner in both companies must still choose grants from the active company.
const elsewhere = randomUUID();
const session = randomUUID();
await db.query('insert into public.companies(id) values ($1)', [elsewhere]);
await db.query("insert into public.company_members(company_id,user_id,role) values ($1,$2,'owner')", [elsewhere, owner]);
await db.query('insert into auth.sessions values ($1,$2)', [session, owner]);
await db.query("select set_config('test.uid',$1,false), set_config('test.session_id',$2,false)", [owner, session]);
async function call(sql, ...args) {
  await db.exec('set role authenticated');
  try {
    return (await db.query('select public.' + sql + ' result', args)).rows[0].result;
  } finally { await db.exec('reset role'); }
}
const state = () => call('permissions_state($1)', company);
const create = (tenant, name) => call('create_collection($1,$2,$3)', tenant, name, ['Label']);
const initial = await state();
const local = 'custom.' + await create(company, 'Equipment');
const catalog = await state();
assert.notEqual(catalog.revision, initial.revision);
assert.deepEqual(catalog.actions.filter(a => a.resource === local),
  ['create','delete','read','update'].map(action => ({ resource:local, action, label:'Equipment' })));
assert.ok(catalog.actions.some(a => a.resource === 'jobs' && a.action === 'read'));

const definition = resource => ({
  op:'save', id:null, name:'Equipment viewer', members:[creator],
  grants:[{ resource, action:'read', agent:'disabled' }],
});
const propose = resource => call('propose_permissions($1,$2,$3)', company, catalog.revision, definition(resource));
const proposal = await propose(local);
const foreign = 'custom.' + await create(elsewhere, 'Other company inventory');
const after = await state();
assert.equal(after.revision, catalog.revision);
assert.ok(!JSON.stringify(after).includes(foreign));
assert.ok(!JSON.stringify(after).includes('Other company inventory'));
for (const resource of [foreign, 'custom.' + randomUUID()]) {
  await assert.rejects(propose(resource), /Invalid or duplicate permission/);
}
await call('apply_permissions($1,$2)', company, proposal);
const [role] = (await state()).roles;
assert.deepEqual(role.grants, definition(local).grants);
await assert.rejects(db.query(
  "insert into permissions.grants(company_id,role_id,resource,action) values ($1,$2,$3,'read')",
  [company,role.id,foreign],
));
assert.deepEqual((await state()).roles, [role]);
await db.close();
console.log('PASS company-specific collection catalog, proposal isolation and grant integrity');
