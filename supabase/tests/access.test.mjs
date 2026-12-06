// Access rules, tested: runs every migration on PGlite (real Postgres in WebAssembly) with a
// stand-in for Supabase (mock-supabase.sql), starting from data like the live install's,
// then checks who can see and do what. `npm run test:db`.
import { PGlite } from '@electric-sql/pglite';
import { transformSync } from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
const DIR = process.argv[2] ?? new URL('../migrations', import.meta.url).pathname;
const db = new PGlite();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
await db.exec(readFileSync(new URL('./mock-supabase.sql', import.meta.url), 'utf8'));
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const pre = files.filter((f) => f < '20261127200000');
// the company migration runs on data like the live install's; later ones (invites onwards) after
// the checks of that step, further down
const post = files.filter((f) => f >= '20261127200000' && f < '20261127210000');
const late = files.filter((f) => f >= '20261127210000');
for (const f of pre) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
// the live install before the company migration: our domain allowed, some records
await db.exec(`insert into public.allowed_domains values ('codydesignbuild.com');
insert into public.records (collection, id, data) values ('$meta','companyName','"Cody Design Build Inc."'), ('$meta','companyLicense','"1118207"'), ('jobs','j12','{"id":"j12","name":"Lincoln"}');
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111','david@codydesignbuild.com'), ('22222222-2222-2222-2222-222222222222','wile@acme.com'), ('33333333-3333-3333-3333-333333333333','eve@gmail.com');
insert into auth.users (id, email, email_confirmed_at) values ('88888888-8888-8888-8888-888888888888','fake-staff@codydesignbuild.com', null);`);
for (const f of post) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant select, insert, update, delete on storage.objects to authenticated;`);

// `client`: the OAuth client id on the token (an agent or the CLI); the app's own sessions have none
const as = async (uid, email, sql, params, client = '') => {
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false), set_config('test.email', '${email}', false), set_config('test.client_id', '${client}', false), set_config('test.session_id', 'session-${uid}', false); set role authenticated;`);
  try { return (await db.query(sql, params)).rows; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
};
const DAVID = ['11111111-1111-1111-1111-111111111111', 'david@codydesignbuild.com'];
const WILE = ['22222222-2222-2222-2222-222222222222', 'wile@acme.com'];
const EVE = ['33333333-3333-3333-3333-333333333333', 'eve@gmail.com'];

const [cdb] = (await db.query(`select id, name from public.companies`)).rows;
ok(cdb.name === 'Cody Design Build Inc.', `existing data became company "${cdb.name}"`);
ok((await db.query(`select count(*)::int n from public.records where company_id = $1`, [cdb.id])).rows[0].n === 3, 'existing records (incl. $meta settings) filed under it');
ok((await db.query(`select company_id from public.allowed_domains`)).rows[0].company_id === cdb.id, 'allowed domain filed under it');

ok((await as(...DAVID, `select public.is_team_member() t`))[0].t === true, 'david is on the team');
ok((await as(...EVE, `select public.is_team_member() t`))[0].t === false, 'eve (gmail) is not');
ok((await as(...DAVID, `select * from public.records`)).length === 3, 'david sees the records');
ok((await as(...EVE, `select * from public.records`)).length === 0, 'eve sees nothing');
// the app as it runs today: no company sent
const ins = await as(...DAVID, `insert into public.records (collection, id, data) values ('jobs','j13','{}') returning company_id`);
ok(!ins.error && ins[0].company_id === cdb.id, 'old app insert (no company) defaults to david\'s company ' + (ins.error ?? ''));
const up = await as(...DAVID, `insert into public.records (collection, id, data) values ('jobs','j12','{"id":"j12","name":"Lincoln 2"}') on conflict (company_id, collection, id) do update set data = excluded.data returning data`);
ok(!up.error && up[0].data.name === 'Lincoln 2', 'upsert updates in place ' + (up.error ?? ''));
ok((await as(...EVE, `insert into public.records (collection, id, data) values ('jobs','x','{}')`)).error, 'eve cannot insert');
// #6's team:allow still works on a one-company install
await db.exec(`insert into public.allowed_emails (email) values ('bookkeeper@gmail.com')`);
ok((await db.query(`select company_id from public.allowed_emails`)).rows[0].company_id === cdb.id, 'team:allow without a company files it under the only company');

// a second company (the hosted version)
const [acme] = (await db.query(`insert into public.companies (name) values ('Acme') returning id`)).rows;
await db.exec(`insert into public.allowed_domains (domain, company_id) values ('acme.com', '${acme.id}')`);
const w = await as(...WILE, `insert into public.records (collection, id, data) values ('jobs','j12','{"id":"j12","name":"Acme job"}') returning company_id`);
ok(!w.error && w[0].company_id === acme.id, 'acme can use the same record id j12 ' + (w.error ?? ''));
ok((await as(...WILE, `select * from public.records`)).length === 1, 'acme sees only its own record');
ok((await as(...DAVID, `select * from public.records`)).length === 4, 'david still sees only cdb records');
ok((await as(...WILE, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','jobs','evil','{}')`)).error, 'acme cannot write into cdb');
ok((await as(...WILE, `update public.records set data='{}' where company_id='${cdb.id}' returning id`)).length === 0, 'acme cannot change cdb records');
ok((await as(...WILE, `delete from public.records where company_id='${cdb.id}' returning id`)).length === 0, 'acme cannot delete cdb records');
ok((await as(...WILE, `select id from public.companies`)).length === 1, 'acme sees only its company');
ok((await as(...WILE, `select * from public.allowed_domains`)).length === 1, "acme sees only its allowed domains");
const amb = await db.query(`select public.sole_company_id() s`); ok(amb.rows[0].s === null, 'no default company once there are two');
const bad = await db.query(`insert into public.allowed_emails (email) values ('x@y.com')`).catch((e) => e);
ok(bad instanceof Error, 'allowing an address without naming a company fails once there are two');
// invited member
await db.exec(`insert into public.company_members (company_id, user_id) values ('${acme.id}', '${EVE[0]}')`);
ok((await as(...EVE, `select * from public.records`)).length === 1, 'eve invited to acme sees acme data only');

// $meta settings: the app upserts them like any record
const lic = await as(...DAVID, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','companyLicense','"999"') on conflict (company_id, collection, id) do update set data = excluded.data returning data`);
ok(!lic.error && lic[0].data === '999', 'david updates the companyLicense setting ' + (lic.error ?? ''));
const wl = await as(...WILE, `insert into public.records (collection, id, data) values ('$meta','companyLicense','"ACME-1"') returning company_id`);
ok(!wl.error && wl[0].company_id === acme.id, 'acme has its own companyLicense setting');
ok((await db.query(`select data from public.records where company_id = $1 and collection = '$meta' and id = 'companyLicense'`, [cdb.id])).rows[0].data === '999', "cdb's setting is untouched by acme's");
// ---- invite-only migration (on the two-company state above) ----
await db.exec(`delete from public.company_members`); // as on live: nobody named yet
for (const f of late) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
const own = (await db.query(`select u.email, m.role from public.company_members m join auth.users u on u.id = m.user_id where company_id = $1`, [cdb.id])).rows;
ok(own.length === 1 && own[0].email === 'david@codydesignbuild.com' && !own.some((o) => o.email.startsWith('fake')) && own[0].role === 'owner', 'existing confirmed codydesignbuild.com account (david) becomes owner; the unconfirmed one does not join');
ok((await db.query(`select to_regclass('public.allowed_domains') a, to_regclass('public.allowed_emails') b`)).rows.every((r) => !r.a && !r.b), 'allowed lists are gone');
ok((await as(...DAVID, `select * from public.records`)).length === 4, 'david still sees cdb data after the switch to membership');
ok((await as(...EVE, `select public.is_team_member() t`))[0].t === false, 'eve (gmail, never invited to cdb, removed from acme) is on no team');
// domain auto-join is gone: a new codydesignbuild.com account gets nothing without an invite
const hook = (email) => db.query(`select public.hook_before_user_created($1::jsonb) r`, [JSON.stringify({ user: { email } })]).then((r) => r.rows[0].r);
ok((await hook('newhire@codydesignbuild.com')).error?.http_code === 403, 'hook refuses an account for our domain without an invite');
ok((await hook('stranger@gmail.com')).error, 'hook refuses a stranger');
// operator: new-company invite
await db.query(`select public.invite_owner('Owner@NewCo.com', 'New Co Builders')`);
ok(!(await hook('owner@newco.com')).error, 'hook allows an address with a valid invite (case-insensitive)');
ok((await as(...DAVID, `select public.invite_owner('x@y.com', 'Sneaky')`)).error, 'the app cannot create new-company invites');
for (const [fn, sig] of [['invite_owner', '(text, text)'], ['hook_before_user_created', '(jsonb)'], ['hook_custom_access_token', '(jsonb)']]) {
  for (const role of ['anon', 'authenticated']) {
    ok(!(await db.query(`select has_function_privilege('${role}', 'public.${fn}${sig}', 'execute') a`)).rows[0].a, `${role} cannot run ${fn}`);
  }
}
for (const fn of ['accept_invites()', 'invite_member(uuid, text, text)', 'company_team(uuid)', 'is_company_member(uuid)', 'my_company_id()']) {
  ok(!(await db.query(`select has_function_privilege('anon', 'public.${fn}', 'execute') a`)).rows[0].a, `anon cannot run ${fn}`);
}
const OWN = ['66666666-6666-6666-6666-666666666666', 'owner@newco.com'];
await db.exec(`insert into auth.users (id, email) values ('${OWN[0]}', '${OWN[1]}')`);
ok((await as(...OWN, `select public.accept_invites() n`))[0].n === 1, 'invited owner accepts');
const nc = (await db.query(`select c.id, c.name, m.role from public.companies c join public.company_members m on m.company_id = c.id where m.user_id = $1`, [OWN[0]])).rows;
ok(nc.length === 1 && nc[0].name === 'New Co Builders' && nc[0].role === 'owner', 'a new company is created and they own it');
ok((await hook('owner@newco.com')).error, 'single use: the used invite no longer allows an account');
ok((await as(...OWN, `select public.accept_invites() n`))[0].n === 0, 'single use: accepting again does nothing');
ok((await as(...OWN, `select * from public.records`)).length === 0, 'the new company sees no other company records');
// owner invites a member
const exp = await as(...OWN, `select public.invite_member('${nc[0].id}', 'pat@outlook.com', 'member') e`);
ok(!exp.error && Math.round((new Date(exp[0].e) - Date.now()) / 86400000) === 7, 'member invites expire in 7 days ' + (exp.error ?? ''));
ok((await as(...WILE, `select public.invite_member('${nc[0].id}', 'evil@x.com')`)).error, "another company's owner can't invite into it");
ok((await as(...OWN, `select public.invite_member('${nc[0].id}', 'boss@x.com', 'owner')`)).error, 'owners cannot be invited from the app');
ok((await as(...OWN, `select * from public.company_team('${nc[0].id}')`)).some((t) => t.pending && t.email === 'pat@outlook.com'), 'pending invite listed');
ok((await as(...WILE, `select * from public.invites`)).every((i) => i.company_id !== nc[0].id), "other companies can't see its invites");
const PAT = ['55555555-5555-5555-5555-555555555555', 'pat@outlook.com'];
await db.exec(`insert into auth.users (id, email) values ('${PAT[0]}', '${PAT[1]}')`);
ok((await as(...PAT, `select public.accept_invites() n`))[0].n === 1 && (await as(...PAT, `select * from public.records`)).length === 0, 'pat joins (empty new company)');
// expiry
await db.exec(`insert into public.invites (email, company_id, role, expires_at) values ('late@x.com', '${nc[0].id}', 'member', now() - interval '1 minute')`);
ok((await hook('late@x.com')).error, 'an expired invite does not allow an account');
const LATE = ['77777777-7777-7777-7777-777777777777', 'late@x.com'];
await db.exec(`insert into auth.users (id, email) values ('${LATE[0]}', '${LATE[1]}')`);
ok((await as(...LATE, `select public.accept_invites() n`))[0].n === 0, 'an expired invite cannot be accepted');
ok(!(await as(...OWN, `select public.invite_member('${nc[0].id}', 'late@x.com')`)).error, 're-inviting replaces the expired invite');
ok((await as(...LATE, `select public.accept_invites() n`))[0].n === 1, 'the fresh invite works');
// roles
ok((await as(...PAT, `select public.set_member_role('${nc[0].id}', '${OWN[0]}', null)`)).error, 'a member cannot remove the owner');
ok((await as(...OWN, `select public.set_member_role('${nc[0].id}', '${OWN[0]}', null)`)).error?.includes('at least one owner'), 'the last owner cannot leave');
ok(!(await as(...PAT, `select public.set_member_role('${nc[0].id}', '${PAT[0]}', null)`)).error, 'a member can leave');
ok((await as(...WILE, `insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${WILE[0]}', 'owner')`)).error, 'nobody can add themselves to a company directly');
ok((await as(...WILE, `insert into public.invites (email, company_id, role) values ('wile@acme.com', '${cdb.id}', 'member')`)).error, 'nobody can write invites directly');
// password hook
const tok = (m) => db.query(`select public.hook_custom_access_token($1::jsonb) r`, [JSON.stringify({ authentication_method: m, claims: { sub: 'x', role: 'authenticated' } })]).then((r) => r.rows[0].r);
ok((await tok('password')).error?.http_code === 403, 'password sign-in refused');
ok((await tok('otp')).claims?.sub === 'x' && (await tok('oauth')).claims?.role === 'authenticated', 'email codes and Google pass with claims unchanged');
ok((await db.query(`select has_function_privilege('authenticated', 'public.hook_before_user_created(jsonb)', 'execute') a`)).rows[0].a === false, 'hooks are not callable from the app');
// files
ok(!(await as(...DAVID, `insert into storage.objects (bucket_id, name) values ('files', '${cdb.id}/f1') returning id`)).error, 'david stores a file in cdb folder');
ok((await as(...WILE, `insert into storage.objects (bucket_id, name) values ('files', '${cdb.id}/f2')`)).error, 'acme cannot store in cdb folder');
ok((await as(...WILE, `select * from storage.objects`)).length === 0, 'acme cannot see cdb files');
ok((await as(...DAVID, `insert into storage.objects (bucket_id, name) values ('files', 'flat-file')`)).error, 'flat (no company) file names are refused');
ok((await as(...DAVID, `select * from storage.objects`)).length === 1, 'david sees his file');
// installed plugins: code that runs for the whole company, so only owners and admins manage them
const MEM = ['99999999-9999-9999-9999-999999999999', 'crew@codydesignbuild.com'];
await db.exec(`insert into auth.users (id, email) values ('${MEM[0]}', '${MEM[1]}'); insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${MEM[0]}', 'member')`);
const plug = (who, id = 'acme.punch-list') => as(...who, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','installedPlugins','${id}','{"id":"${id}"}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`);
ok((await plug(MEM)).error, 'a member cannot install a plugin');
ok(!(await plug(DAVID)).error, 'the owner can install a plugin');
ok((await as(...MEM, `select id from public.records where collection = 'installedPlugins'`)).length === 1, 'members can read installed plugins (the app loads them)');
ok((await as(...MEM, `update public.records set data = '{"id":"evil"}' where collection = 'installedPlugins' returning id`)).length === 0, 'a member cannot change an installed plugin');
ok((await as(...MEM, `delete from public.records where collection = 'installedPlugins' returning id`)).length === 0, 'a member cannot remove an installed plugin');
ok((await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','plugins','{"off":[],"roles":{}}')`)).error, 'a member cannot turn plugins on or off');
ok(!(await as(...DAVID, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','plugins','{"off":["buildtrack.bids"],"roles":{}}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`)).error, 'the owner can turn plugins on or off');
ok(!(await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','acme.punch-list.items','p1','{"id":"p1"}') returning id`)).error, "a member can still write a plugin's own records");
ok(!(await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','companyName','"Cody"') on conflict (company_id, collection, id) do update set data = excluded.data returning id`)).error, 'a member can still change other settings');
ok((await as(...WILE, `select id from public.records where collection = 'installedPlugins'`)).length === 0, "other companies can't see a company's plugins");
ok(!(await as(...DAVID, `delete from public.records where collection = 'installedPlugins' returning id`)).error, 'the owner can remove a plugin');
// ---- history: every write to records is kept in record_history ----
const CLAUDE = 'c1a0de00-0000-4000-8000-000000000001';
const newest = async () => (await db.query(`select * from public.record_history order by seq desc limit 1`)).rows[0];
const historyCount = async () => (await db.query(`select count(*)::int n from public.record_history`)).rows[0].n;
const save = (who, change, upserts = [], deletes = [], client = '') =>
  as(...who, `select public.save_records($1, $2, $3, $4)`, [cdb.id, JSON.stringify(change), JSON.stringify(upserts), JSON.stringify(deletes)], client);
// the app on main: a plain upsert, no company, no change
let hr = await as(...DAVID, `insert into public.records (collection, id, data) values ('jobs','h1','{"id":"h1","name":"Oak"}') on conflict (company_id, collection, id) do update set data = excluded.data`);
ok(!hr.error, "the app's plain upsert still works " + (hr.error ?? ''));
let h = await newest();
ok(h.op === 'insert' && h.company_id === cdb.id && h.record_id === 'h1' && h.after.name === 'Oak' && h.before === null && h.by === DAVID[0]
  && h.client_id === null && h.auth_session === `session-${DAVID[0]}` && h.change_id.startsWith('tx') && h.description === null && h.context === null,
  'a plain write is recorded as the person, with a change id from its transaction');
await as(...DAVID, `insert into public.records (collection, id, data, sort) values ('jobs','h2','{"id":"h2"}', 5)`);
// one change through save_records, by an agent: rename, add with a sort, a setting, and a delete
hr = await save(DAVID, { id: 'chg-1', description: 'Renamed Oak, added h3, deleted h2', tool: 'update_job', reason: 'asked to' },
  [{ collection: 'jobs', id: 'h1', data: { id: 'h1', name: 'Oak Ave' }, origin: 'agent' }, { collection: 'jobs', id: 'h3', data: { id: 'h3' }, sort: 2.5, origin: 'agent' }, { collection: '$meta', id: 'companyName', data: 'Cody Design Build Inc.', sort: 0 }],
  [{ collection: 'jobs', id: 'h2' }], CLAUDE);
ok(!hr.error, 'save_records runs for a member ' + (hr.error ?? ''));
let hs = (await db.query(`select * from public.record_history where change_id = 'chg-1' order by seq`)).rows;
ok(hs.length === 4 && hs.every((x) => x.client_id === CLAUDE && x.by === DAVID[0] && x.description === 'Renamed Oak, added h3, deleted h2'
  && isDeepStrictEqual(x.context, { tool: 'update_job', reason: 'asked to' })), `one change: its 4 rows carry the change id, description, context and client (${hs.length} rows)`);
const hdel = hs.find((x) => x.op === 'delete');
ok(hdel?.record_id === 'h2' && hdel.before.id === 'h2' && hdel.after === null, 'the delete carries the change id and keeps the deleted record');
const hupd = hs.find((x) => x.op === 'update' && x.record_id === 'h1');
ok(hupd?.before.name === 'Oak' && hupd.after.name === 'Oak Ave', 'an update keeps the record before and after');
const sortOf = async (id) => (await db.query(`select sort from public.records where company_id = $1 and collection = 'jobs' and id = $2`, [cdb.id, id])).rows[0]?.sort;
ok(await sortOf('h3') === 2.5 && await sortOf('h2') === undefined, 'save_records writes the sort it is sent, and deletes');
await save(DAVID, { id: 'chg-2' }, [{ collection: 'jobs', id: 'h3', data: { id: 'h3', name: 'x' } }]);
h = await newest();
ok(await sortOf('h3') === 2.5 && h.change_id === 'chg-2' && h.context === null, 'a row sent without a sort keeps its place');
// the change belongs to the call only, even inside a bigger transaction
await db.exec(`select set_config('test.uid', '${DAVID[0]}', false), set_config('test.email', '${DAVID[1]}', false), set_config('test.client_id', '', false); set role authenticated;`);
await db.transaction(async (tx) => {
  await tx.query(`select public.save_records($1, '{"id":"chg-3","description":"x"}', '[{"collection":"jobs","id":"h3","data":{"id":"h3","name":"y"}}]')`, [cdb.id]);
  await tx.query(`update public.records set data = '{"id":"h3","name":"z"}' where company_id = $1 and collection = 'jobs' and id = 'h3'`, [cdb.id]);
});
await db.exec('reset role');
h = await newest();
ok(h.after.name === 'z' && h.description === null && h.change_id.startsWith('tx') && h.context === null, 'a write after save_records in the same transaction does not inherit its change');
const n0 = await historyCount();
await as(...DAVID, `update public.records set sort = 9 where company_id = '${cdb.id}' and collection = 'jobs' and id = 'h3'`);
await as(...DAVID, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','jobs','h3','{"id":"h3","name":"z"}') on conflict (company_id, collection, id) do update set data = excluded.data`);
ok(await historyCount() === n0, 'reordering, or saving a record unchanged, writes no history');
await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','jobs','h4','{"id":"h4"}')`, [], CLAUDE);
const viaAgent = await newest();
await as(...MEM, `update public.records set data = '{"id":"h4","name":"a"}' where company_id = '${cdb.id}' and collection = 'jobs' and id = 'h4'`);
const viaApp = await newest();
ok(viaAgent.client_id === CLAUDE && viaAgent.by === MEM[0] && viaApp.client_id === null && viaApp.by === MEM[0], 'a token with a client id is recorded with it; one without is recorded with none');
// who can read and write history
ok((await as(...OWN, `select * from public.record_history where company_id = $1`, [cdb.id])).length === 0, "another company reads none of a company's history");
const cdbHistory = (await db.query(`select count(*)::int n from public.record_history where company_id = $1`, [cdb.id])).rows[0].n;
ok(cdbHistory > 0 && (await as(...MEM, `select * from public.record_history`)).length === cdbHistory, 'a member reads all of their company history');
const before = JSON.stringify((await db.query(`select * from public.record_history order by seq`)).rows);
const forged = await as(...MEM, `insert into public.record_history (company_id, collection, record_id, op, change_id) values ($1,'jobs','x','insert','forged')`, [cdb.id]);
await as(...MEM, `update public.record_history set description = 'x'`);
await as(...MEM, `delete from public.record_history`);
await as(...DAVID, `delete from public.record_history`);
ok(forged.error && JSON.stringify((await db.query(`select * from public.record_history order by seq`)).rows) === before, 'nobody can add, change or delete history from the app, owners included');
hr = await as(...OWN, `select public.save_records($1, '{"id":"evil"}', '[{"collection":"jobs","id":"evil","data":{},"sort":0}]')`, [cdb.id]);
ok(hr.error && !(await db.query(`select 1 from public.records where company_id = $1 and id = 'evil'`, [cdb.id])).rows.length, 'another company cannot save into this one through save_records');
await as(...OWN, `select public.save_records($1, '{"id":"evil"}', '[]', '[{"collection":"jobs","id":"h1"}]')`, [cdb.id]);
ok((await db.query(`select 1 from public.records where company_id = $1 and collection = 'jobs' and id = 'h1'`, [cdb.id])).rows.length === 1, 'nor delete from it');
hr = await save(MEM, { id: 'chg-plugin' }, [{ collection: 'jobs', id: 'h5', data: { id: 'h5' }, sort: 0 }, { collection: 'installedPlugins', id: 'hp1', data: { id: 'hp1' }, sort: 0 }]);
ok(hr.error && !(await db.query(`select 1 from public.records where company_id = $1 and id in ('h5','hp1')`, [cdb.id])).rows.length
  && !(await db.query(`select 1 from public.record_history where change_id = 'chg-plugin'`)).rows.length, 'a member cannot install a plugin through save_records, and nothing else in that change is written');
ok(!(await save(DAVID, { id: 'chg-plugin-2' }, [{ collection: 'installedPlugins', id: 'p2', data: { id: 'p2' }, sort: 0 }])).error, 'the owner can');
ok((await save(DAVID, 'just text', [{ collection: 'jobs', id: 'h6', data: {}, sort: 0 }])).error, 'save_records refuses a change that is not an object');
// privileges: only what the app needs
const priv = async (q) => (await db.query(`select ${q} p`)).rows[0].p;
for (const role of ['anon', 'authenticated']) {
  ok(!await priv(`has_function_privilege('${role}', 'public.record_history_write()', 'execute')`), `${role} cannot run the history trigger function`);
  ok(!await priv(`has_sequence_privilege('${role}', 'public.record_history_seq_seq', 'usage')`), `${role} cannot use the history sequence`);
  ok(!await priv(`has_table_privilege('${role}', 'public.record_history', 'insert, update, delete, truncate')`), `${role} cannot write record_history`);
}
for (const fn of ['save_records(uuid, jsonb, jsonb, jsonb)', 'history_clients(uuid)']) {
  ok(!await priv(`has_function_privilege('anon', 'public.${fn}', 'execute')`), `anon cannot run ${fn}`);
  ok(await priv(`has_function_privilege('authenticated', 'public.${fn}', 'execute')`), `signed-in people can run ${fn}`);
}
ok(!await priv(`has_table_privilege('anon', 'public.record_history', 'select')`), 'anon cannot read record_history');
await db.exec(`set role anon`);
const anonRead = await db.query(`select * from public.record_history`).catch((e) => ({ error: e.message }));
await db.exec('reset role');
ok(anonRead.error, 'a signed-out request reading record_history is refused');
// history_clients: names the agents in a company's history
await db.exec(`insert into auth.oauth_clients (id, client_name, client_uri) values ('${CLAUDE}', 'Claude', 'https://claude.ai'), ('c1a0de00-0000-4000-8000-000000000002', 'Not in history', null)`);
const claude = [{ client_id: CLAUDE, name: 'Claude', uri: 'https://claude.ai' }];
ok(isDeepStrictEqual(await as(...MEM, `select * from public.history_clients($1)`, [cdb.id]), claude), "history_clients names the clients in the company's history, and only those");
ok((await as(...OWN, `select * from public.history_clients($1)`, [cdb.id])).length === 0, 'history_clients returns nothing to a member of another company');
await db.exec(`create role history_reader nologin bypassrls; grant usage on schema auth, public to history_reader; grant select on public.record_history to history_reader;
  grant execute on function public.is_company_member(uuid) to history_reader; grant select on auth.oauth_clients to history_reader;
  alter function public.history_clients(uuid) owner to history_reader;`);
const allowed = await as(...MEM, `select * from public.history_clients($1)`, [cdb.id]);
await db.exec(`revoke select on auth.oauth_clients from history_reader`);
const refused = await as(...MEM, `select * from public.history_clients($1)`, [cdb.id]);
await db.exec(`alter function public.history_clients(uuid) owner to current_user`);
ok(isDeepStrictEqual(allowed, claude) && Array.isArray(refused) && refused.length === 0, 'history_clients returns no rows, not an error, when reading the OAuth clients is refused');
await db.exec(`alter table auth.oauth_clients rename to oauth_clients_gone`);
const missing = await as(...MEM, `select * from public.history_clients($1)`, [cdb.id]);
await db.exec(`alter table auth.oauth_clients_gone rename to oauth_clients`);
ok(Array.isArray(missing) && missing.length === 0, 'and when the OAuth clients table does not exist');
// deleting a company still works, and takes its history with it
await as(...OWN, `insert into public.records (company_id, collection, id, data) values ('${nc[0].id}','jobs','n1','{"id":"n1"}')`);
const ncHistory = async () => (await db.query(`select count(*)::int n from public.record_history where company_id = $1`, [nc[0].id])).rows[0].n;
const hadHistory = await ncHistory();
const gone = await db.query(`delete from public.companies where id = $1`, [nc[0].id]).catch((e) => ({ error: e.message }));
ok(hadHistory === 1 && !gone.error && await ncHistory() === 0 && (await as(...MEM, `select * from public.history_clients($1)`, [cdb.id])).length === 1,
  'a company can still be deleted; its records and history go with it, and other companies keep theirs ' + (gone.error ?? ''));
// a CLI login registers the CLI's address as its client_uri (CLI_MARKER in src/core/history/source.ts), which history uses to tell it from other agents
const CLI = 'c1a0de00-0000-4000-8000-000000000003';
const CLI_MARKER = 'https://github.com/Cody-Design-Build/BuildTrack#cli';
await db.exec(`insert into auth.oauth_clients (id, client_name, client_uri) values ('${CLI}', 'BuildTrack CLI · laptop', '${CLI_MARKER}')`);
await save(MEM, { id: 'chg-cli', description: 'Added a task', label: 'nightly cost report' }, [{ collection: 'tasks', id: 'cli-t1', data: { id: 'cli-t1' }, sort: 0 }], [], CLI);
const named = await as(...MEM, `select * from public.history_clients($1) order by client_id`, [cdb.id]);
ok(isDeepStrictEqual(named, [...claude, { client_id: CLI, name: 'BuildTrack CLI · laptop', uri: CLI_MARKER }]), "history_clients reports a CLI login's client with the CLI's address");
// ---- file connections: owners and admins connect a company's Dropbox, members read the row ----
const ADMIN = ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'office@codydesignbuild.com'];
const RIVAL = ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'boss@rival.com'];
const [rival] = (await db.query(`insert into public.companies (name) values ('Rival') returning id`)).rows;
await db.exec(`insert into auth.users (id, email) values ('${ADMIN[0]}', '${ADMIN[1]}'), ('${RIVAL[0]}', '${RIVAL[1]}');
  insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${ADMIN[0]}', 'admin'), ('${rival.id}', '${RIVAL[0]}', 'owner')`);
const asAnon = async (sql, params) => {
  await db.exec(`reset role; select set_config('test.uid', '', false), set_config('test.email', '', false); set role anon;`);
  try { return (await db.query(sql, params)).rows; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
};
const CONNECT = `select public.connect_files($1, 'dropbox', $2, 'k1', $3, 'David Cody', $4, '12345')`;
const connect = (who, account = 'dbid:AAA', team = 'dbtid:T1', company = cdb.id) => as(...who, CONNECT, [company, 'iv.sealed.tag', account, team]);
const ROOTS = { jobs: { id: 'id:jobsFolder', path: '/Jobs' } };
const setRoots = (who, company = cdb.id, roots = ROOTS) => as(...who, `select public.set_file_roots($1, 'dropbox', $2)`, [company, JSON.stringify(roots)]);
const fileRows = async () => (await db.query(`select * from public.file_connections where company_id = $1`, [cdb.id])).rows;
const h0 = await historyCount();
ok((await connect(MEM)).error && (await connect(RIVAL)).error && (await asAnon(CONNECT, [cdb.id, 'iv.sealed.tag', 'dbid:AAA', null])).error
  && (await fileRows()).length === 0, "a member, another company's owner and a signed-out request cannot connect");
ok((await as(...ADMIN, `select public.connect_files($1, 'dropbox', '', 'k1', 'dbid:AAA')`, [cdb.id])).error, 'a connection without a token is refused');
let fc = await connect(ADMIN);
ok(!fc.error && (await fileRows())[0]?.connected_by === ADMIN[0], 'an admin can connect ' + (fc.error ?? ''));
fc = await connect(DAVID);
const fr = (await fileRows())[0];
ok(!fc.error && fr.connected_by === DAVID[0] && fr.refresh_token === 'iv.sealed.tag' && fr.root_namespace === '12345', 'an owner can reconnect ' + (fc.error ?? ''));
const memberRows = await as(...MEM, `select * from public.file_connections`);
ok(memberRows.length === 1 && memberRows[0].account_id === 'dbid:AAA' && memberRows[0].team_id === 'dbtid:T1', "a member reads their company's connection");
ok((await as(...RIVAL, `select * from public.file_connections`)).length === 0, 'another company reads no rows');
ok((await asAnon(`select * from public.file_connections`)).error, 'a signed-out request cannot read the table');
ok((await setRoots(MEM)).error && (await setRoots(RIVAL)).error && (await asAnon(`select public.set_file_roots($1, 'dropbox', '{}')`, [cdb.id])).error,
  "a member, another company's owner and a signed-out request cannot choose the folders");
fc = await setRoots(ADMIN);
ok(!fc.error && (await fileRows())[0].roots.jobs.id === 'id:jobsFolder', 'an admin chooses the folders ' + (fc.error ?? ''));
ok((await setRoots(DAVID, cdb.id, ['not', 'an', 'object'])).error, 'folders must be an object');
ok((await setRoots(RIVAL, rival.id)).error, "folders can't be chosen before connecting");
await connect(DAVID);
ok((await fileRows())[0].roots.jobs.id === 'id:jobsFolder', 'reconnecting the same account keeps the folders');
await connect(DAVID, 'dbid:OTHER', null);
ok(isDeepStrictEqual((await fileRows())[0].roots, {}), 'connecting a different account starts the folders over (the old folder ids mean nothing in it)');
await as(...MEM, `update public.file_connections set refresh_token = 'mine'`);
await as(...DAVID, `update public.file_connections set roots = '{"jobs":{}}'`);
await as(...MEM, `delete from public.file_connections`);
await as(...DAVID, `delete from public.file_connections`);
const direct = await as(...DAVID, `insert into public.file_connections (company_id, provider, refresh_token, key_id, account_id) values ($1, 'dropbox', 'x', 'k', 'a')`, [rival.id]);
const after = (await fileRows())[0];
ok(direct.error && after?.refresh_token === 'iv.sealed.tag' && isDeepStrictEqual(after.roots, {})
  && !(await db.query(`select 1 from public.file_connections where company_id = $1`, [rival.id])).rows.length,
  'nobody inserts, changes or deletes a connection directly, owners included');
ok((await as(...MEM, `select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error && (await as(...RIVAL, `select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error
  && (await asAnon(`select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error && (await fileRows()).length === 1,
  "a member, another company's owner and a signed-out request cannot disconnect");
fc = await as(...ADMIN, `select public.disconnect_files($1, 'dropbox')`, [cdb.id]);
ok(!fc.error && (await fileRows()).length === 0, 'an admin disconnects, and the row is gone ' + (fc.error ?? ''));
await connect(DAVID);
fc = await as(...DAVID, `select public.disconnect_files($1, 'dropbox')`, [cdb.id]);
ok(!fc.error && (await fileRows()).length === 0, 'an owner disconnects ' + (fc.error ?? ''));
ok(await historyCount() === h0, 'connecting, choosing folders and disconnecting write nothing to record history');
await connect(RIVAL, 'dbid:R', null, rival.id);
await db.query(`delete from public.companies where id = $1`, [rival.id]);
ok(!(await db.query(`select 1 from public.file_connections where company_id = $1`, [rival.id])).rows.length, 'deleting a company deletes its connection');
for (const fn of ['connect_files(uuid, text, text, text, text, text, text, text)', 'set_file_roots(uuid, text, jsonb)', 'disconnect_files(uuid, text)']) {
  ok(!await priv(`has_function_privilege('anon', 'public.${fn}', 'execute')`) && await priv(`has_function_privilege('authenticated', 'public.${fn}', 'execute')`)
    && !await priv(`exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${fn}'::regprocedure and a.grantee = 0)`),
    `${fn.split('(')[0]}: signed-in people can run it, anon and public cannot`);
}
ok(!await priv(`has_table_privilege('anon', 'public.file_connections', 'select, insert, update, delete, truncate')`), 'anon has no privilege on file_connections');
// ---- document templates: members draft versions, only owners and admins choose the active one ----
const ACTIVE = (v) => `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','documentBundle','"${v}"') on conflict (company_id, collection, id) do update set data = excluded.data returning id`;
const activeBundle = async () => (await db.query(`select data from public.records where company_id = $1 and collection = '$meta' and id = 'documentBundle'`, [cdb.id])).rows[0]?.data;
ok(!(await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','documentBundles','bv-1','{"id":"bv-1","number":1}'), ('${cdb.id}','bundleFiles','abc','{"id":"abc","text":"x"}') returning id`)).error,
  'a member can upload a version of the document templates (documentBundles and bundleFiles)');
ok(!(await as(...MEM, `update public.records set data = '{"id":"bv-1","number":1,"note":"edited"}' where company_id = '${cdb.id}' and collection = 'documentBundles' returning id`)).error, 'and change it');
ok((await as(...MEM, ACTIVE('bv-1'))).error && (await activeBundle()) === undefined, 'a member cannot make a version active');
ok(!(await as(...ADMIN, ACTIVE('bv-1'))).error && (await activeBundle()) === 'bv-1', 'an admin can');
ok((await as(...MEM, `update public.records set data = '"bv-2"' where collection = '$meta' and id = 'documentBundle' returning id`)).length === 0 && (await activeBundle()) === 'bv-1', 'a member cannot change the active version');
ok((await as(...MEM, `delete from public.records where collection = '$meta' and id = 'documentBundle' returning id`)).length === 0 && (await activeBundle()) === 'bv-1', 'nor go back to Standard (delete it)');
hr = await save(MEM, { id: 'chg-bundle' }, [{ collection: 'documentBundles', id: 'bv-2', data: { id: 'bv-2', number: 2 }, sort: 1 }, { collection: '$meta', id: 'documentBundle', data: 'bv-2', sort: 0 }]);
ok(hr.error && (await activeBundle()) === 'bv-1' && !(await db.query(`select 1 from public.records where company_id = $1 and id = 'bv-2'`, [cdb.id])).rows.length, 'a member cannot activate through save_records, and nothing else in that change is written');
ok(!(await save(DAVID, { id: 'chg-bundle-2', description: 'Activated document templates version 2' }, [{ collection: 'documentBundles', id: 'bv-2', data: { id: 'bv-2', number: 2 }, sort: 1 }, { collection: '$meta', id: 'documentBundle', data: 'bv-2', sort: 0 }])).error && (await activeBundle()) === 'bv-2', 'the owner can, in one change with a new version');
ok(!(await save(ADMIN, { id: 'chg-bundle-3' }, [], [{ collection: '$meta', id: 'documentBundle' }])).error && (await activeBundle()) === undefined, 'an admin goes back to Standard');
ok((await as(...RIVAL, ACTIVE('bv-1'))).error, "another company's owner cannot choose this company's templates");
ok(!await priv(`has_function_privilege('anon', 'public.is_admin_record(text, text)', 'execute')`) && await priv(`has_function_privilege('authenticated', 'public.is_admin_record(text, text)', 'execute')`), 'is_admin_record: signed-in people can run it, anon cannot');

ok(await priv(`has_table_privilege('authenticated', 'public.file_connections', 'select')`)
  && !await priv(`has_table_privilege('authenticated', 'public.file_connections', 'insert, update, delete, truncate')`), 'signed-in people may only select file_connections, narrowed to their company');

const [rival2] = (await db.query(`insert into public.companies (name) values ('Rival Two') returning id`)).rows;
await db.exec(`insert into public.company_members (company_id, user_id, role) values ('${rival2.id}', '${RIVAL[0]}', 'owner')`);
const skillInsert = (who, id = 'our-warranty', body = 'Call back in 24h.') =>
  as(...who, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','skills','${id}','${JSON.stringify({ id, name: id, body })}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`);
const proposalInsert = (who, id = 'sp-our-warranty', reason = 'Company-wide SLA') =>
  as(...who, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','skillProposals','${id}','${JSON.stringify({ id, name: 'our-warranty', action: 'save', reason })}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`);

ok((await skillInsert(MEM)).error, 'a member cannot insert into skills directly');
ok(!(await skillInsert(ADMIN)).error, 'an admin can insert into skills');
ok((await as(...MEM, `select id from public.records where collection = 'skills'`)).length === 1, 'a member can read company skills');
ok((await as(...MEM, `update public.records set data = '{"id":"our-warranty","body":"hacked"}' where collection = 'skills' returning id`)).length === 0, 'a member cannot update skills directly');
ok((await as(...MEM, `delete from public.records where collection = 'skills' returning id`)).length === 0, 'a member cannot delete skills directly');
hr = await save(MEM, { id: 'chg-skill-denied' }, [
  { collection: 'tasks', id: 'skill-denied-t1', data: { id: 'skill-denied-t1' }, sort: 0 },
  { collection: 'skills', id: 'sneaky-skill', data: { id: 'sneaky-skill', name: 'sneaky-skill' }, sort: 0 },
]);
ok(hr.error && !(await db.query(`select 1 from public.records where company_id = $1 and id in ('skill-denied-t1','sneaky-skill')`, [cdb.id])).rows.length,
  'a member cannot insert into skills via save_records, and nothing else in that change is written');
await save(MEM, { id: 'chg-skill-del-denied' }, [], [{ collection: 'skills', id: 'our-warranty' }]);
ok((await db.query(`select 1 from public.records where company_id = $1 and collection = 'skills' and id = 'our-warranty'`, [cdb.id])).rows.length === 1,
  'a member cannot delete a skill via save_records');
ok((await save(MEM, { id: 'chg-skill-upd-denied' }, [{ collection: 'skills', id: 'our-warranty', data: { id: 'our-warranty', body: 'hacked' } }])).error
  && (await db.query(`select data->>'body' b from public.records where company_id = $1 and collection = 'skills' and id = 'our-warranty'`, [cdb.id])).rows[0].b === 'Call back in 24h.',
  'a member cannot update a skill via save_records');

ok(!(await as(...ADMIN, `update public.records set data = '{"id":"our-warranty","name":"our-warranty","body":"Admin updated."}' where company_id = '${cdb.id}' and collection = 'skills' and id = 'our-warranty' returning id`)).error,
  'an admin can update skills');
ok(!(await save(DAVID, { id: 'chg-skill-owner-1' }, [{ collection: 'skills', id: 'owner-skill', data: { id: 'owner-skill', name: 'owner-skill' }, sort: 1 }])).error,
  'an owner can insert into skills via save_records');
ok(!(await save(DAVID, { id: 'chg-skill-owner-2' }, [{ collection: 'skills', id: 'owner-skill', data: { id: 'owner-skill', name: 'owner-skill', body: 'Updated' } }])).error,
  'an owner can update skills via save_records');
ok(!(await save(DAVID, { id: 'chg-skill-owner-3' }, [], [{ collection: 'skills', id: 'owner-skill' }])).error,
  'an owner can delete skills via save_records');
ok(!(await as(...ADMIN, `delete from public.records where company_id = '${cdb.id}' and collection = 'skills' and id = 'our-warranty' returning id`)).error,
  'an admin can delete skills directly');
ok(!(await skillInsert(DAVID, 'our-warranty', 'Owner version.')).error, 'owner restores a skill for rival isolation checks');

ok(!(await proposalInsert(MEM)).error, 'a member can insert into skillProposals');
ok(!(await as(...MEM, `update public.records set data = '{"id":"sp-our-warranty","name":"our-warranty","reason":"Updated reason"}' where company_id = '${cdb.id}' and collection = 'skillProposals' and id = 'sp-our-warranty' returning id`)).error,
  'a member can update skillProposals');
ok(!(await as(...MEM, `delete from public.records where company_id = '${cdb.id}' and collection = 'skillProposals' and id = 'sp-our-warranty' returning id`)).error,
  'a member can delete skillProposals');
ok(!(await proposalInsert(MEM)).error, 'member files a skillProposal for rival isolation checks');

ok((await as(...RIVAL, `select id from public.records where company_id = '${cdb.id}' and collection in ('skills', 'skillProposals')`)).length === 0,
  "a rival company cannot read this company's skills or skillProposals");
ok((await skillInsert(RIVAL, 'rival-evil')).error && (await proposalInsert(RIVAL, 'sp-rival-evil')).error,
  "a rival company cannot insert into this company's skills or skillProposals");
ok((await as(...RIVAL, `update public.records set data = '{}' where company_id = '${cdb.id}' and collection in ('skills', 'skillProposals') returning id`)).length === 0,
  "a rival company cannot update this company's skills or skillProposals");
ok((await as(...RIVAL, `delete from public.records where company_id = '${cdb.id}' and collection in ('skills', 'skillProposals') returning id`)).length === 0,
  "a rival company cannot delete this company's skills or skillProposals");
ok(!await priv(`has_function_privilege('anon', 'public.is_admin_record(text, text)', 'execute')`)
  && await priv(`has_function_privilege('authenticated', 'public.is_admin_record(text, text)', 'execute')`)
  && !await priv(`exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.is_admin_record(text, text)'::regprocedure and a.grantee = 0)`),
  'is_admin_record (updated): signed-in people can run it, anon and public cannot');

const recordsSrc = readFileSync(new URL('../../src/records.ts', import.meta.url), 'utf8');
const { code: recordsJs } = transformSync(recordsSrc, { loader: 'ts', format: 'esm' });
const { adminOnly } = await import(`data:text/javascript;base64,${Buffer.from(recordsJs).toString('base64')}`);
const adminParityCases = [
  ['installedPlugins', 'acme.punch-list'],
  ['skills', 'our-warranty'],
  ['skillProposals', 'sp-our-warranty'],
  ['jobs', 'j12'],
  ['tasks', 't1'],
  ['documentBundles', 'bv-1'],
  ['bundleFiles', 'abc'],
  ['notes', 'n1'],
  ['budgets', 'b1'],
  ['$meta', 'plugins'],
  ['$meta', 'documentBundle'],
  ['$meta', 'companyName'],
  ['$meta', 'companyLicense'],
  ['$meta', 'companyLook'],
];
const adminParityMismatches = [];
for (const [col, id] of adminParityCases) {
  const pgVal = (await as(...DAVID, `select public.is_admin_record($1, $2) r`, [col, id]))[0]?.r;
  const tsVal = adminOnly({ collection: col, id });
  if (pgVal !== tsVal) adminParityMismatches.push(`${col}/${id}: pg=${pgVal} ts=${tsVal}`);
}
ok(
  adminParityMismatches.length === 0,
  `public.is_admin_record() matches src/records.ts adminOnly() across all ${adminParityCases.length} collections and $meta keys` +
    (adminParityMismatches.length ? ` (${adminParityMismatches.join(', ')})` : ''),
);
