import { loaders } from '../../scripts/loaders.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { db, company, creator, owner, other } from './surface-fixture.mjs';

const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const decide = async (user, resource, action, tenant = company) => {
  await rows("select set_config('test.uid',$1,false)", [user]);
  await db.exec('set role authenticated');
  try {
    return (await rows('select public.business_access($1,$2,$3) result', [tenant, resource, action]))[0].result;
  } finally {
    await db.exec('reset role');
  }
};
const denied = { allowed: false, agent: 'disabled' };
assert.deepEqual(await decide(owner, 'jobs', 'read'), denied);
const bundle = await build({
  stdin: { contents: "export { ALL_LISTS } from './src/seed'", resolveDir: process.cwd() },
  resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'], plugins: loaders, bundle: true, write: false, platform: 'node', format: 'esm',
});
const { ALL_LISTS } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const catalog = await rows("select resource from permissions.actions where action='read'");
for (const key of ALL_LISTS) assert.ok(catalog.some(r => r.resource === key), 'Register ' + key);

const first = randomUUID(), second = randomUUID(), elsewhere = randomUUID();
await rows('insert into public.companies(id) values ($1)', [elsewhere]);
await rows("insert into permissions.roles values ($1,$2,'Project Manager'),($1,$3,'Financial Editor')", [company, first, second]);
const assign = (tenant, role, user) => rows('insert into permissions.assignments values ($1,$2,$3)', [tenant, role, user]);
await assert.rejects(assign(company, first, other), /foreign key/);
await rows('insert into public.company_members(company_id,user_id) values ($1,$2)', [elsewhere, other]);
await assert.rejects(assign(elsewhere, first, other), /foreign key/);
await assign(company, first, creator);
await assign(company, second, creator);
await rows(`insert into permissions.grants values
  ($1,$2,'jobs','read','automatic'), ($1,$2,'jobs','update','disabled'),
  ($1,$3,'jobs','read','review'), ($1,$3,'invoices','edit_draft','review')`, [company, first, second]);
await assert.rejects(rows("insert into permissions.grants values ($1,$2,'banking.transactions','delete','automatic')", [company, first]), /foreign key/);
assert.deepEqual(await decide(creator,'jobs','read'), { allowed:true, agent:'review' });
assert.deepEqual(await decide(creator,'jobs','update'), { allowed:true, agent:'disabled' });
assert.deepEqual(await decide(creator,'invoices','edit_draft'), { allowed:true, agent:'review' });
assert.deepEqual(await decide(creator,'unknown','read'), denied);
assert.deepEqual(await decide(creator,'jobs','read',elsewhere), denied);
assert.deepEqual(await decide(other,'jobs','read',company), denied);
await db.exec('set role authenticated');
await assert.rejects(rows('delete from permissions.grants'), /permission denied/);
await assert.rejects(rows('select * from permissions.audit'), /permission denied/);
await db.exec('reset role');
await rows('delete from permissions.roles where id=$1', [second]);
assert.deepEqual(await decide(creator,'jobs','read'), { allowed:true, agent:'automatic' });
assert.deepEqual(await decide(creator,'invoices','edit_draft'), denied);
await rows('delete from public.company_members where company_id=$1 and user_id=$2',[company,creator]);
await rows('insert into public.company_members(company_id,user_id) values ($1,$2)', [company,creator]);
assert.deepEqual(await decide(creator,'jobs','read'), denied);
assert.equal((await rows("select * from permissions.audit where operation='DELETE' and entity='assignments'")).length, 2);
console.log('PASS business roles, catalog, isolation, audit and revocation');
await db.close();
