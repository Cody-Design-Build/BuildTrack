import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const db = new PGlite();
const dir = new URL('../migrations/', import.meta.url);
await db.exec(readFileSync(new URL('./mock-supabase.sql', import.meta.url), 'utf8'));
for (const f of readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort())
  await db.exec(readFileSync(new URL(f, dir), 'utf8'));
const company = (await db.query('select id from public.companies limit 1')).rows[0].id;
const owner = randomUUID(),
  admin = randomUUID(),
  creator = randomUUID(),
  editor = randomUUID(),
  other = randomUUID();
for (const [user, role] of [
  [owner, 'owner'],
  [admin, 'admin'],
  [creator, 'member'],
  [editor, 'member'],
  [other, null],
]) {
  await db.query('insert into auth.users(id,email) values ($1,$2)', [user, user + '@example.org']);
  if (role)
    await db.query('insert into public.company_members(company_id,user_id,role) values ($1,$2,$3)', [
      company,
      user,
      role,
    ]);
}
const definition = { name: 'Schedule', pages: [{ id: 'tasks', title: 'Work', blocks: [], to: '/tasks' }] };
async function call(user, op = 'list', params = {}, tenant = company, client = '') {
  await db.query(
    "select set_config('test.uid',$1,false),set_config('test.surface_company',$2,false),set_config('test.client_id',$3,false)",
    [user, company, client],
  );
  await db.exec('set role authenticated');
  try {
    return (await db.query('select public.surface_library($1,$2,$3) result', [tenant, op, params])).rows[0].result;
  } finally {
    await db.exec('reset role');
  }
}
export { db, call, company, owner, admin, creator, editor, other, definition };
