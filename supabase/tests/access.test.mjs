import { crewState, entry as crewEntry } from '../../src/plugins/crew/types.ts';
// Access rules, tested: runs every migration on PGlite (real Postgres in WebAssembly) with a
// stand-in for Supabase (mock-supabase.sql), starting from data like the live install's,
// then checks who can see and do what. `npm run test:db`.
import { PGlite } from '@electric-sql/pglite';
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
await db.exec(`insert into public.allowed_domains values ('builder.example.org');
insert into public.records (collection, id, data) values ('$meta','companyName','"Example Builder Inc."'), ('$meta','companyLicense','"0000000"'), ('jobs','j12','{"id":"j12","name":"Lincoln"}');
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111','owner@builder.example.org'), ('22222222-2222-2222-2222-222222222222','wile@acme.example.org'), ('33333333-3333-3333-3333-333333333333','eve@external.example.org');
insert into auth.users (id, email, email_confirmed_at) values ('88888888-8888-8888-8888-888888888888','fake-staff@builder.example.org', null);`);
for (const f of post) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant select, insert, update, delete on storage.objects to authenticated;`);

// `client`: the OAuth client id on the token (an agent or the CLI); the app's own sessions have none
const as = async (uid, email, sql, params, client = '') => {
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false), set_config('test.email', '${email}', false), set_config('test.client_id', '${client}', false), set_config('test.session_id', 'session-${uid}', false); set role authenticated;`);
  try { return (await db.query(sql, params)).rows; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
};
const BUILDER_OWNER = ['11111111-1111-1111-1111-111111111111', 'owner@builder.example.org'];
const WILE = ['22222222-2222-2222-2222-222222222222', 'wile@acme.example.org'];
const EVE = ['33333333-3333-3333-3333-333333333333', 'eve@external.example.org'];

const [cdb] = (await db.query(`select id, name from public.companies`)).rows;
ok(cdb.name === 'Example Builder Inc.', `existing data became company "${cdb.name}"`);
ok((await db.query(`select count(*)::int n from public.records where company_id = $1`, [cdb.id])).rows[0].n === 3, 'existing records (incl. $meta settings) filed under it');
ok((await db.query(`select company_id from public.allowed_domains`)).rows[0].company_id === cdb.id, 'allowed domain filed under it');

ok((await as(...BUILDER_OWNER, `select public.is_team_member() t`))[0].t === true, 'the owner is on the team');
ok((await as(...EVE, `select public.is_team_member() t`))[0].t === false, 'eve (external) is not');
ok((await as(...BUILDER_OWNER, `select * from public.records`)).length === 3, 'the owner sees the records');
ok((await as(...EVE, `select * from public.records`)).length === 0, 'eve sees nothing');
// the app as it runs today: no company sent
const ins = await as(...BUILDER_OWNER, `insert into public.records (collection, id, data) values ('jobs','j13','{}') returning company_id`);
ok(!ins.error && ins[0].company_id === cdb.id, 'old app insert (no company) defaults to the owner\'s company ' + (ins.error ?? ''));
const up = await as(...BUILDER_OWNER, `insert into public.records (collection, id, data) values ('jobs','j12','{"id":"j12","name":"Lincoln 2"}') on conflict (company_id, collection, id) do update set data = excluded.data returning data`);
ok(!up.error && up[0].data.name === 'Lincoln 2', 'upsert updates in place ' + (up.error ?? ''));
ok((await as(...EVE, `insert into public.records (collection, id, data) values ('jobs','x','{}')`)).error, 'eve cannot insert');
// #6's team:allow still works on a one-company install
await db.exec(`insert into public.allowed_emails (email) values ('bookkeeper@external.example.org')`);
ok((await db.query(`select company_id from public.allowed_emails`)).rows[0].company_id === cdb.id, 'team:allow without a company files it under the only company');

// a second company (the hosted version)
const [acme] = (await db.query(`insert into public.companies (name) values ('Acme') returning id`)).rows;
await db.exec(`insert into public.allowed_domains (domain, company_id) values ('acme.example.org', '${acme.id}')`);
const w = await as(...WILE, `insert into public.records (collection, id, data) values ('jobs','j12','{"id":"j12","name":"Acme job"}') returning company_id`);
ok(!w.error && w[0].company_id === acme.id, 'acme can use the same record id j12 ' + (w.error ?? ''));
ok((await as(...WILE, `select * from public.records`)).length === 1, 'acme sees only its own record');
ok((await as(...BUILDER_OWNER, `select * from public.records`)).length === 4, 'the owner still sees only cdb records');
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
const lic = await as(...BUILDER_OWNER, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','companyLicense','"999"') on conflict (company_id, collection, id) do update set data = excluded.data returning data`);
ok(!lic.error && lic[0].data === '999', 'the owner updates the companyLicense setting ' + (lic.error ?? ''));
const wl = await as(...WILE, `insert into public.records (collection, id, data) values ('$meta','companyLicense','"ACME-1"') returning company_id`);
ok(!wl.error && wl[0].company_id === acme.id, 'acme has its own companyLicense setting');
ok((await db.query(`select data from public.records where company_id = $1 and collection = '$meta' and id = 'companyLicense'`, [cdb.id])).rows[0].data === '999', "cdb's setting is untouched by acme's");
// ---- invite-only migration (on the two-company state above) ----
await db.exec(`delete from public.company_members`); // as on live: nobody named yet
for (const f of late) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
const own = (await db.query(`select u.email, m.role from public.company_members m join auth.users u on u.id = m.user_id where company_id = $1`, [cdb.id])).rows;
ok(own.length === 1 && own[0].email === 'owner@builder.example.org' && !own.some((o) => o.email.startsWith('fake')) && own[0].role === 'owner', 'existing confirmed builder.example.org account (the owner) becomes owner; the unconfirmed one does not join');
ok((await db.query(`select to_regclass('public.allowed_domains') a, to_regclass('public.allowed_emails') b`)).rows.every((r) => !r.a && !r.b), 'allowed lists are gone');
ok((await as(...BUILDER_OWNER, `select * from public.records`)).length === 4, 'the owner still sees cdb data after the switch to membership');
ok((await as(...EVE, `select public.is_team_member() t`))[0].t === false, 'eve (external, never invited to cdb, removed from acme) is on no team');
// domain auto-join is gone: a new builder.example.org account gets nothing without an invite
const hook = (email) => db.query(`select public.hook_before_user_created($1::jsonb) r`, [JSON.stringify({ user: { email } })]).then((r) => r.rows[0].r);
ok((await hook('newhire@builder.example.org')).error?.http_code === 403, 'hook refuses an account for our domain without an invite');
ok((await hook('stranger@external.example.org')).error, 'hook refuses a stranger');
// operator: new-company invite
await db.query(`select public.invite_owner('Owner@NewCo.com', 'New Co Builders')`);
ok(!(await hook('owner@newco.com')).error, 'hook allows an address with a valid invite (case-insensitive)');
ok((await as(...BUILDER_OWNER, `select public.invite_owner('x@y.com', 'Sneaky')`)).error, 'the app cannot create new-company invites');
for (const [fn, sig] of [['invite_owner', '(text, text)'], ['hook_before_user_created', '(jsonb)'], ['hook_custom_access_token', '(jsonb)']]) {
  for (const role of ['anon', 'authenticated']) {
    ok(!(await db.query(`select has_function_privilege('${role}', 'public.${fn}${sig}', 'execute') a`)).rows[0].a, `${role} cannot run ${fn}`);
  }
}
for (const fn of ['accept_invites()', 'invite_member(uuid, text, text)', 'company_team(uuid)', 'is_company_member(uuid)', 'my_company_id()', 'workspace_access()', 'workspace_team(uuid)', 'invite_with_workspace(uuid,text,text,boolean)', 'set_workspace_access(uuid,uuid,boolean)']) {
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
const tok = (m, who = OWN) => db.query(`select public.hook_custom_access_token($1::jsonb) r`, [JSON.stringify({ user_id: who[0], authentication_method: m, claims: { sub: who[0], role: 'authenticated' } })]).then((r) => r.rows[0].r);
await db.exec("insert into auth.sessions select 'session-' || id, id from auth.users");
const access = (user, client) => as(...user, 'select * from public.workspace_access()', [], client);
const grant = (actor, member, enabled, client) => as(...actor, 'select public.set_workspace_access($1,$2,$3)', [nc[0].id, member[0], enabled], client);
const team = (user, client) => as(...user, 'select * from public.workspace_team($1)', [nc[0].id], client);
ok((await team(OWN, 'external-app')).length === 0, 'delegated tokens cannot call the workspace roster');
ok(isDeepStrictEqual(await access(BUILDER_OWNER), [{ company_id: cdb.id, user_id: BUILDER_OWNER[0] }]), 'existing owner gets only their own workspace');
ok(isDeepStrictEqual(await access(OWN), [{ company_id: nc[0].id, user_id: OWN[0] }]), 'new company owner gets a workspace');
{
  const sync = async command => {
    await db.exec('set role service_role');
    try { return (await db.query('select public.sync_company_files($1,$2) r',[cdb.id,JSON.stringify(command)])).rows[0].r; }
    finally {await db.exec('reset role');}
  };
  const files = async (command,owner=BUILDER_OWNER,client='') => {
    const rows=await as(...owner,'select public.company_files($1,$2) r',[cdb.id,JSON.stringify(command)],client);
    return rows.error?rows:rows[0].r;
  };
  const search={op:'search'};
  const page=(generation,items,reset=false,complete=true)=>({op:'page',generation,reset,complete,binding:'a',cursor:'secret-'+generation,items});
  const file=(id,path)=>({type:'file',key:path.toLowerCase(),id,path,rev:'123',autoTags:['permit']});
  const deleted=key=>({type:'deleted',key});
  ok((await files(search)).error,'No Files access before opt-in');
  await db.query('insert into files_private.rollout values ($1,$2)',[cdb.id,BUILDER_OWNER[0]]);
  ok((await files(search)).ready===false && (await files({op:'edit'})).error?.includes('Workspace access required'),'Pilot can only search');
  {
    let scope = 'pilot';
    const native = async (command, user = BUILDER_OWNER, client = '') => {
      const result = await as(
        ...user,
        'select public.native_files($1,$2) r',
        [cdb.id, JSON.stringify({ scope, ...command })],
        client,
      );
      return result.error ? result : result[0].r;
    };
    const root = { op: 'list' };
    ok((await native(root)).error, 'Existing pilot does not automatically gain native uploads');
    await db.query('insert into files_private.spaces(company_id,pilot_user) values ($1,$2)', [
      cdb.id,
      BUILDER_OWNER[0],
    ]);
    ok(
      (await native(root, WILE)).error && (await native(root, BUILDER_OWNER, 'app')).error,
      'Other companies and OAuth clients cannot list native folders',
    );
    const plans = await native({ op: 'folder', name: 'Plans' });
    const drawings = await native({ op: 'folder', name: 'Drawings', parent: plans.id });
    ok(
      drawings.id && (await native({ op: 'folder', name: ' plans ' })).error,
      'Nested folders and unique sibling names',
    );
    ok(
      (await native({ op: 'folder', name: '../escape' })).error &&
        (await native({ op: 'move', ...plans, parent: drawings.id })).error,
      'No path traversal or cyclic moves',
    );
    ok((await native({ op: 'trash', ...plans })).error, 'Nonempty folder cannot be trashed');
    const file = await native({ op: 'reserve', parent: plans.id, name: 'Site.pdf' });
    const key = cdb.id + '/' + file.id;
    ok((await native({ op: 'reserve', parent: plans.id, name: 'SITE.pdf' })).error, 'Pending upload locks its name');
    const empty = await native({ op: 'folder', name: 'Empty' });
    const temp = await native({ op: 'reserve', parent: empty.id, name: 'Temp' });
    ok((await native({ op: 'trash', ...empty })).error, 'Upload holds destination folder');
    await db.query("update files_private.nodes set changed=now()-interval '2 hours' where id=$1", [temp.id]);
    ok((await native({ op: 'trash', ...empty })).id === empty.id, 'Expired upload releases folder');
    const upload = "insert into storage.objects(bucket_id,name,metadata) values ('native-files',$1,'{\"size\":42}')";
    const read = "select id from storage.objects where bucket_id='native-files' and name=$1";
    ok(
      (await native(root)).filter((n) => !n.trash).length === 2 && (await native({ op: 'finish', ...file })).error,
      'No phantom files before bytes arrive',
    );
    ok(
      (await as(...WILE, upload, [key])).error && (await as(...BUILDER_OWNER, upload, [key + '/other'])).error,
      'Native uploads require an exact reservation',
    );
    ok(!(await as(...BUILDER_OWNER, upload, [key])).error, 'Owner can upload reserved bytes');
    const ready = await native({ op: 'finish', ...file });
    ok(
      ready.revision === 2 &&
        (await native(root)).some((n) => n.bytes === 42) &&
        (await as(...BUILDER_OWNER, read, [key])).length === 1,
      'Verified server size and readable bytes',
    );
    ok(
      (await as(...WILE, read, [key])).length === 0 && (await as(...BUILDER_OWNER, read, [key], 'app')).length === 0,
      'Foreign and delegated readers denied',
    );
    ok(
      (await as(...BUILDER_OWNER, 'delete from storage.objects where name=$1 returning id', [key])).length === 0,
      'Originals cannot be deleted directly',
    );
    const moved = await native({ op: 'move', ...ready, parent: null });
    const renamed = await native({ op: 'rename', ...moved, name: 'Final.pdf' });
    ok(
      (await native({ op: 'trash', ...moved })).error &&
        (await native(root)).some((n) => n.name === 'Final.pdf' && !n.parent),
      'Move and rename preserve ID and reject stale edits',
    );
    const trashed = await native({ op: 'trash', ...renamed });
    ok(
      (await as(...BUILDER_OWNER, read, [key])).length === 0 &&
        (await native({ op: 'restore', ...trashed })).id === file.id,
      'Trash hides bytes and restore keeps identity',
    );
    await db.query('update files_private.rollout set pilot_user=null where company_id=$1', [cdb.id]);
    await db.query('insert into files_private.spaces(company_id) values ($1)', [cdb.id]);
    ok((await native({ op: 'reserve', name: 'Private.pdf' })).error, 'Stale pilot cannot upload into team space');
    scope = 'team';
    ok(
      (await native(root)).length === 0 &&
        (await as(...BUILDER_OWNER, read, [key])).length === 0 &&
        (await native({ op: 'folder', parent: plans.id, name: 'Cross-space' })).error,
      'Enabling team storage does not publish pilot files or expose folders',
    );
  }
  ok((await files(search)).ready===false,'No connected index on fresh workspace');
  ok((await as(...BUILDER_OWNER,"select public.sync_company_files($1,'{}')",[cdb.id])).error,'Even owners cannot submit Dropbox pages');
  ok((await as(...BUILDER_OWNER,"select * from files_private.sources")).error,'Provider cursors are private');
  await sync(page(0,[file('id:1','/A/Plan.pdf')],true,false));
  ok(!(await files(search)).ready,'No partial scans visible');
  await sync(page(1,[file('id:2','/AB/Quote.pdf')]));
  ok((await files(search,OWN)).error && (await files(search,BUILDER_OWNER,'another-app')).error,'Other companies and external OAuth sessions denied');
  const edit={op:'edit',id:'id:1',tags:['Approved','approved'],links:['jobs:j12'],version:1};
  ok((await files({...edit,links:['jobs:missing']})).error,'Unknown record link refused');
  ok((await files(edit)).tags.join()==='approved','Manual file tags normalized');
  ok((await files(edit)).error,'Stale edit refused');
  await sync(page(2,[deleted('/a'),file('id:1','/B/Revised.pdf'),file('id:3','/A/Plan.pdf')]));
  const moved=await files({...search,query:'approved',job:'j12'});
  ok(moved.files.length===1 && moved.files[0].path==='/B/Revised.pdf' && moved.files[0].links[0]==='jobs:j12','Stable ID retains edits after a move');
  ok((await files(search)).files.length===3 && (await files({...search,query:'Plan.pdf'})).files[0].tags.length===0,'Deleted folder respects path boundaries and replacement gets no tags');
  let refused=false;
  try{ await sync(page(2,[])); }catch{refused=true;}
  ok(refused,'Stale worker cannot overwrite newer cursor');
  await sync({op:'disable',generation:3});
  ok(!(await files(search)).ready && (await files(edit)).error,'Disabling hides the index and blocks edits');
  await sync(page(4,[file('id:1','/B/Revised.pdf')],true));
  ok((await files(search)).files[0].tags[0]==='approved','Re-index restores links by ID');
  const rename={op:'rename',id:'id:1',version:(await files(search)).files[0].version,name:'Final.pdf'};
  ok((await files(rename)).error,'No rename without operator opt-in');
  await sync({...page(5,[]),allowRename:true});
  await db.query("update public.company_members set role='member' where user_id=$1",[BUILDER_OWNER[0]]);
  ok(!(await files(search)).canRename && (await files(rename)).error,'Workspace members cannot queue renames');
  await db.query("update public.company_members set role='owner' where user_id=$1",[BUILDER_OWNER[0]]);
  ok((await files({...rename,name:'../file.pdf'})).error && (await files({...rename,name:'other.html'})).error,'No path traversal or extension changes');
  ok((await files(rename)).status==='queued' && (await files(rename)).error,'Admin can queue exactly one approved rename');
  const queue=await sync({op:'renames',generation:6,binding:'a'});
  ok(queue.length===1 && queue[0].old_path==='/B/Revised.pdf','Worker receives exact provider ID and source path');
  await sync({op:'finish',generation:6,binding:'a',request_id:queue[0].request_id,ok:false});
  ok((await files(search)).files[0].rename.status==='blocked','Users can see a blocked rename');
  await db.query("update public.company_members set workspace_enabled=false where user_id=$1",[BUILDER_OWNER[0]]);
  ok((await files(search)).error,'Revoked workspace access blocks company file search');
  await db.query("update public.company_members set workspace_enabled=true where user_id=$1",[BUILDER_OWNER[0]]);
  await db.query("update files_private.sources set checked_at=now()-interval '1 hour'");
  ok(!(await files(search)).ready,'Expired sync expires access');
}
await db.query('delete from auth.sessions where user_id=$1', [OWN[0]]);
ok((await access(OWN)).length === 0, 'a signed-out BuildTrack session cannot reopen a workspace');
await db.query('insert into auth.sessions values ($1,$2)', ['session-'+OWN[0], OWN[0]]);
ok((await access(OWN, 'external-app')).length === 0, 'delegated tokens cannot enter the workspace');
ok((await team(WILE)).length === 0, 'workspace roster respects company membership');
ok((await grant(WILE, OWN, false)).error, 'other company cannot revoke access');
ok((await grant(OWN, OWN, false, 'external-app')).error, 'delegated tokens cannot change access');
ok(!(await grant(OWN, OWN, false)).error && (await access(OWN)).length === 0, 'owner can disable their own workspace');
ok(!(await grant(OWN, OWN, true)).error, 'owner can restore their own workspace');
const inviteWorkspace = (actor, client) => as(...actor, 'select public.invite_with_workspace($1,$2,$3,$4) e', [nc[0].id, 'PAT@outlook.com', 'member', true], client);
ok((await inviteWorkspace(WILE)).error && (await inviteWorkspace(OWN, 'external-app')).error, 'other owners and delegated tokens cannot invite to the workspace');
const exp = await inviteWorkspace(OWN);
ok((await team(OWN)).some((t) => t.pending && t.workspace_enabled && t.email === 'pat@outlook.com'), 'workspace requested on invite');
ok(!exp.error && Math.round((new Date(exp[0].e) - Date.now()) / 86400000) === 7, 'member invites expire in 7 days ' + (exp.error ?? ''));
ok((await as(...WILE, `select public.invite_member('${nc[0].id}', 'evil@x.com')`)).error, "another company's owner can't invite into it");
ok((await as(...OWN, `select public.invite_member('${nc[0].id}', 'boss@x.com', 'owner')`)).error, 'owners cannot be invited from the app');
ok((await as(...OWN, `select * from public.company_team('${nc[0].id}')`)).some((t) => t.pending && t.email === 'pat@outlook.com'), 'pending invite listed');
ok((await as(...WILE, `select * from public.invites`)).every((i) => i.company_id !== nc[0].id), "other companies can't see its invites");
const PAT = ['55555555-5555-5555-5555-555555555555', 'pat@outlook.com'];
await db.exec(`insert into auth.users (id, email) values ('${PAT[0]}', '${PAT[1]}')`);
ok((await tok('password', PAT)).claims?.sub === PAT[0], 'verified invitee can sign in to accept an invitation');
ok((await as(OWN[0], PAT[1], 'select public.accept_invites() n'))[0].n === 0, 'stale token email cannot consume another invite');
await db.query('insert into auth.sessions values ($1,$2)', ['session-'+PAT[0], PAT[0]]);
ok((await access(PAT)).length === 0, 'pending invitations do not open a workspace');
ok((await as(...PAT, `select public.accept_invites() n`))[0].n === 1 && (await as(...PAT, `select * from public.records`)).length === 0, 'pat joins (empty new company)');
// expiry
await db.exec(`insert into public.invites (email, company_id, role, expires_at) values ('late@x.com', '${nc[0].id}', 'member', now() - interval '1 minute')`);
ok((await hook('late@x.com')).error, 'an expired invite does not allow an account');
const LATE = ['77777777-7777-7777-7777-777777777777', 'late@x.com'];
await db.exec(`insert into auth.users (id, email) values ('${LATE[0]}', '${LATE[1]}')`);
ok((await tok('password', LATE)).error?.http_code === 403, 'expired invitation does not permit password sign-in');
ok((await as(...LATE, `select public.accept_invites() n`))[0].n === 0, 'an expired invite cannot be accepted');
ok(!(await as(...OWN, `select public.invite_member('${nc[0].id}', 'late@x.com')`)).error, 're-inviting replaces the expired invite');
ok((await as(...LATE, `select public.accept_invites() n`))[0].n === 1, 'the fresh invite works');
ok(isDeepStrictEqual(await access(PAT), [{ company_id: nc[0].id, user_id: PAT[0] }]), 'invited access follows the verified member');
ok((await team(OWN)).some((t) => !t.pending && t.workspace_enabled && t.user_id === PAT[0]), 'member list shows granted access');
await db.query('insert into auth.sessions values ($1,$2)', ['session-'+LATE[0], LATE[0]]);
ok((await access(LATE)).length === 0, 'ordinary member invite does not grant a workspace');
ok((await grant(PAT, LATE, true)).error && (await grant(LATE, LATE, true)).error, 'members cannot grant access');
await as(...OWN, "select public.set_member_role($1,$2,'admin')", [nc[0].id, LATE[0]]);
ok((await grant(LATE, LATE, true)).error, 'admin cannot self-enable after revocation');
ok((await grant(LATE, OWN, false)).error && (await access(OWN)).length === 1, 'admins cannot change owner access');
ok(!(await grant(LATE, PAT, false)).error && (await access(PAT)).length === 0, 'admin revocation takes effect on the next check');
await as(...PAT, "update public.company_members set workspace_enabled = true where user_id = auth.uid()");
ok((await access(PAT)).length === 0, 'members cannot turn on access with a direct update');
ok(!(await grant(LATE, PAT, true)).error && (await access(PAT)).length === 1, 'admin can enable a workspace');
// roles
ok((await as(...PAT, `select public.set_member_role('${nc[0].id}', '${OWN[0]}', null)`)).error, 'a member cannot remove the owner');
ok((await as(...OWN, `select public.set_member_role('${nc[0].id}', '${OWN[0]}', null)`)).error?.includes('at least one owner'), 'the last owner cannot leave');
ok(!(await as(...PAT, `select public.set_member_role('${nc[0].id}', '${PAT[0]}', null)`)).error, 'a member can leave');
ok((await as(...WILE, `insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${WILE[0]}', 'owner')`)).error, 'nobody can add themselves to a company directly');
ok((await as(...WILE, `insert into public.invites (email, company_id, role) values ('wile@acme.example.org', '${cdb.id}', 'member')`)).error, 'nobody can write invites directly');
ok((await access(PAT)).length === 0, 'membership removal revokes workspace access');
ok((await tok('password')).claims?.sub === OWN[0], 'confirmed member can sign in by password');
ok((await tok('password', PAT)).error?.http_code === 403, 'removed member cannot sign in by password');
ok((await tok('otp')).claims?.sub === OWN[0] && (await tok('oauth')).claims?.role === 'authenticated', 'email codes and Google pass with claims unchanged');
ok((await db.query(`select has_function_privilege('authenticated', 'public.hook_before_user_created(jsonb)', 'execute') a`)).rows[0].a === false, 'hooks are not callable from the app');
// files
ok(!(await as(...BUILDER_OWNER, `insert into storage.objects (bucket_id, name) values ('files', '${cdb.id}/f1') returning id`)).error, 'the owner stores a file in cdb folder');
ok((await as(...WILE, `insert into storage.objects (bucket_id, name) values ('files', '${cdb.id}/f2')`)).error, 'acme cannot store in cdb folder');
ok((await as(...WILE, `select * from storage.objects`)).length === 0, 'acme cannot see cdb files');
ok((await as(...BUILDER_OWNER, `insert into storage.objects (bucket_id, name) values ('files', 'flat-file')`)).error, 'flat (no company) file names are refused');
ok((await as(...BUILDER_OWNER, `select * from storage.objects`)).length === 1, 'the owner sees his file');
// installed plugins: code that runs for the whole company, so only owners and admins manage them
const MEM = ['99999999-9999-9999-9999-999999999999', 'crew@builder.example.org'];
await db.exec(`insert into auth.users (id, email) values ('${MEM[0]}', '${MEM[1]}'); insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${MEM[0]}', 'member')`);
const plug = (who, id = 'acme.punch-list') => as(...who, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','installedPlugins','${id}','{"id":"${id}"}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`);
ok((await plug(MEM)).error, 'a member cannot install a plugin');
ok(!(await plug(BUILDER_OWNER)).error, 'the owner can install a plugin');
ok((await as(...MEM, `select id from public.records where collection = 'installedPlugins'`)).length === 1, 'members can read installed plugins (the app loads them)');
ok((await as(...MEM, `update public.records set data = '{"id":"evil"}' where collection = 'installedPlugins' returning id`)).length === 0, 'a member cannot change an installed plugin');
ok((await as(...MEM, `delete from public.records where collection = 'installedPlugins' returning id`)).length === 0, 'a member cannot remove an installed plugin');
ok((await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','plugins','{"off":[],"roles":{}}')`)).error, 'a member cannot turn plugins on or off');
ok(!(await as(...BUILDER_OWNER, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','plugins','{"off":["buildtrack.bids"],"roles":{}}') on conflict (company_id, collection, id) do update set data = excluded.data returning id`)).error, 'the owner can turn plugins on or off');
ok(!(await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','acme.punch-list.items','p1','{"id":"p1"}') returning id`)).error, "a member can still write a plugin's own records");
ok(!(await as(...MEM, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','$meta','companyName','"Example Builder"') on conflict (company_id, collection, id) do update set data = excluded.data returning id`)).error, 'a member can still change other settings');
ok((await as(...WILE, `select id from public.records where collection = 'installedPlugins'`)).length === 0, "other companies can't see a company's plugins");
ok(!(await as(...BUILDER_OWNER, `delete from public.records where collection = 'installedPlugins' returning id`)).error, 'the owner can remove a plugin');
// ---- history: every write to records is kept in record_history ----
const CLAUDE = 'c1a0de00-0000-4000-8000-000000000001';
const newest = async () => (await db.query(`select * from public.record_history order by seq desc limit 1`)).rows[0];
const historyCount = async () => (await db.query(`select count(*)::int n from public.record_history`)).rows[0].n;
const save = (who, change, upserts = [], deletes = [], client = '') =>
  as(...who, `select public.save_records_v2($1, $2, $3, $4)`, [cdb.id, JSON.stringify(change), JSON.stringify(upserts), JSON.stringify(deletes)], client);
// the app on main: a plain upsert, no company, no change
let hr = await as(...BUILDER_OWNER, `insert into public.records (collection, id, data) values ('jobs','h1','{"id":"h1","name":"Oak"}') on conflict (company_id, collection, id) do update set data = excluded.data`);
ok(!hr.error, "the app's plain upsert still works " + (hr.error ?? ''));
let h = await newest();
ok(h.op === 'insert' && h.company_id === cdb.id && h.record_id === 'h1' && h.after.name === 'Oak' && h.before === null && h.by === BUILDER_OWNER[0]
  && h.client_id === null && h.auth_session === `session-${BUILDER_OWNER[0]}` && h.change_id.startsWith('tx') && h.description === null && h.context === null,
  'a plain write is recorded as the person, with a change id from its transaction');
await as(...BUILDER_OWNER, `insert into public.records (collection, id, data, sort) values ('jobs','h2','{"id":"h2"}', 5)`);
// one change through save_records, by an agent: rename, add with a sort, a setting, and a delete
hr = await save(BUILDER_OWNER, { id: 'chg-1', description: 'Renamed Oak, added h3, deleted h2', tool: 'update_job', reason: 'asked to' },
  [{ collection: 'jobs', id: 'h1', data: { id: 'h1', name: 'Oak Ave' }, origin: 'agent' }, { collection: 'jobs', id: 'h3', data: { id: 'h3' }, sort: 2.5, origin: 'agent' }, { collection: '$meta', id: 'companyName', data: 'Example Builder Inc.', sort: 0 }],
  [{ collection: 'jobs', id: 'h2' }], CLAUDE);
ok(!hr.error, 'save_records runs for a member ' + (hr.error ?? ''));
let hs = (await db.query(`select * from public.record_history where change_id = 'chg-1' order by seq`)).rows;
ok(hs.length === 4 && hs.every((x) => x.client_id === CLAUDE && x.by === BUILDER_OWNER[0] && x.description === 'Renamed Oak, added h3, deleted h2'
  && isDeepStrictEqual(x.context, { tool: 'update_job', reason: 'asked to' })), `one change: its 4 rows carry the change id, description, context and client (${hs.length} rows)`);
const hdel = hs.find((x) => x.op === 'delete');
ok(hdel?.record_id === 'h2' && hdel.before.id === 'h2' && hdel.after === null, 'the delete carries the change id and keeps the deleted record');
const hupd = hs.find((x) => x.op === 'update' && x.record_id === 'h1');
ok(hupd?.before.name === 'Oak' && hupd.after.name === 'Oak Ave', 'an update keeps the record before and after');
const sortOf = async (id) => (await db.query(`select sort from public.records where company_id = $1 and collection = 'jobs' and id = $2`, [cdb.id, id])).rows[0]?.sort;
ok(await sortOf('h3') === 2.5 && await sortOf('h2') === undefined, 'save_records writes the sort it is sent, and deletes');
await save(BUILDER_OWNER, { id: 'chg-2' }, [{ collection: 'jobs', id: 'h3', data: { id: 'h3', name: 'x' } }]);
h = await newest();
ok(await sortOf('h3') === 2.5 && h.change_id === 'chg-2' && h.context === null, 'a row sent without a sort keeps its place');
// the change belongs to the call only, even inside a bigger transaction
await db.exec(`select set_config('test.uid', '${BUILDER_OWNER[0]}', false), set_config('test.email', '${BUILDER_OWNER[1]}', false), set_config('test.client_id', '', false); set role authenticated;`);
await db.transaction(async (tx) => {
  await tx.query(`select public.save_records_v2($1, '{"id":"chg-3","description":"x"}', '[{"collection":"jobs","id":"h3","data":{"id":"h3","name":"y"}}]')`, [cdb.id]);
  await tx.query(`update public.records set data = '{"id":"h3","name":"z"}' where company_id = $1 and collection = 'jobs' and id = 'h3'`, [cdb.id]);
});
await db.exec('reset role');
h = await newest();
ok(h.after.name === 'z' && h.description === null && h.change_id.startsWith('tx') && h.context === null, 'a write after save_records in the same transaction does not inherit its change');
const n0 = await historyCount();
await as(...BUILDER_OWNER, `update public.records set sort = 9 where company_id = '${cdb.id}' and collection = 'jobs' and id = 'h3'`);
await as(...BUILDER_OWNER, `insert into public.records (company_id, collection, id, data) values ('${cdb.id}','jobs','h3','{"id":"h3","name":"z"}') on conflict (company_id, collection, id) do update set data = excluded.data`);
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
await as(...BUILDER_OWNER, `delete from public.record_history`);
ok(forged.error && JSON.stringify((await db.query(`select * from public.record_history order by seq`)).rows) === before, 'nobody can add, change or delete history from the app, owners included');
hr = await as(...OWN, `select public.save_records_v2($1, '{"id":"evil"}', '[{"collection":"jobs","id":"evil","data":{},"sort":0}]')`, [cdb.id]);
ok(hr.error && !(await db.query(`select 1 from public.records where company_id = $1 and id = 'evil'`, [cdb.id])).rows.length, 'another company cannot save into this one through save_records');
await as(...OWN, `select public.save_records_v2($1, '{"id":"evil"}', '[]', '[{"collection":"jobs","id":"h1"}]')`, [cdb.id]);
ok((await db.query(`select 1 from public.records where company_id = $1 and collection = 'jobs' and id = 'h1'`, [cdb.id])).rows.length === 1, 'nor delete from it');
hr = await save(MEM, { id: 'chg-plugin' }, [{ collection: 'jobs', id: 'h5', data: { id: 'h5' }, sort: 0 }, { collection: 'installedPlugins', id: 'hp1', data: { id: 'hp1' }, sort: 0 }]);
ok(hr.error && !(await db.query(`select 1 from public.records where company_id = $1 and id in ('h5','hp1')`, [cdb.id])).rows.length
  && !(await db.query(`select 1 from public.record_history where change_id = 'chg-plugin'`)).rows.length, 'a member cannot install a plugin through save_records, and nothing else in that change is written');
ok(!(await save(BUILDER_OWNER, { id: 'chg-plugin-2' }, [{ collection: 'installedPlugins', id: 'p2', data: { id: 'p2' }, sort: 0 }])).error, 'the owner can');
ok((await save(BUILDER_OWNER, 'just text', [{ collection: 'jobs', id: 'h6', data: {}, sort: 0 }])).error, 'save_records refuses a change that is not an object');
// privileges: only what the app needs
const priv = async (q) => (await db.query(`select ${q} p`)).rows[0].p;
for (const role of ['anon', 'authenticated']) {
  ok(!await priv(`has_function_privilege('${role}', 'public.record_history_write()', 'execute')`), `${role} cannot run the history trigger function`);
  ok(!await priv(`has_sequence_privilege('${role}', 'public.record_history_seq_seq', 'usage')`), `${role} cannot use the history sequence`);
  ok(!await priv(`has_table_privilege('${role}', 'public.record_history', 'insert, update, delete, truncate')`), `${role} cannot write record_history`);
}
for (const fn of ['save_records_v2(uuid, jsonb, jsonb, jsonb)', 'history_clients(uuid)']) {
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
  grant execute on function public.record_access_mode(uuid) to history_reader; grant select on auth.oauth_clients to history_reader;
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
const ADMIN = ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'office@builder.example.org'];
const RIVAL = ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'boss@rival.com'];
const [rival] = (await db.query(`insert into public.companies (name) values ('Rival') returning id`)).rows;
await db.exec(`insert into auth.users (id, email) values ('${ADMIN[0]}', '${ADMIN[1]}'), ('${RIVAL[0]}', '${RIVAL[1]}');
  insert into public.company_members (company_id, user_id, role) values ('${cdb.id}', '${ADMIN[0]}', 'admin'), ('${rival.id}', '${RIVAL[0]}', 'owner')`);
const asAnon = async (sql, params) => {
  await db.exec(`reset role; select set_config('test.uid', '', false), set_config('test.email', '', false); set role anon;`);
  try { return (await db.query(sql, params)).rows; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
};
const CONNECT = `select public.connect_files($1, 'dropbox', $2, 'k1', $3, 'Alex Example', $4, '12345')`;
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
fc = await connect(BUILDER_OWNER);
const fr = (await fileRows())[0];
ok(!fc.error && fr.connected_by === BUILDER_OWNER[0] && fr.refresh_token === 'iv.sealed.tag' && fr.root_namespace === '12345', 'an owner can reconnect ' + (fc.error ?? ''));
const memberRows = await as(...MEM, `select * from public.file_connections`);
ok(memberRows.length === 1 && memberRows[0].account_id === 'dbid:AAA' && memberRows[0].team_id === 'dbtid:T1', "a member reads their company's connection");
ok((await as(...RIVAL, `select * from public.file_connections`)).length === 0, 'another company reads no rows');
ok((await asAnon(`select * from public.file_connections`)).error, 'a signed-out request cannot read the table');
ok((await setRoots(MEM)).error && (await setRoots(RIVAL)).error && (await asAnon(`select public.set_file_roots($1, 'dropbox', '{}')`, [cdb.id])).error,
  "a member, another company's owner and a signed-out request cannot choose the folders");
fc = await setRoots(ADMIN);
ok(!fc.error && (await fileRows())[0].roots.jobs.id === 'id:jobsFolder', 'an admin chooses the folders ' + (fc.error ?? ''));
ok((await setRoots(BUILDER_OWNER, cdb.id, ['not', 'an', 'object'])).error, 'folders must be an object');
ok((await setRoots(RIVAL, rival.id)).error, "folders can't be chosen before connecting");
await connect(BUILDER_OWNER);
ok((await fileRows())[0].roots.jobs.id === 'id:jobsFolder', 'reconnecting the same account keeps the folders');
await connect(BUILDER_OWNER, 'dbid:OTHER', null);
ok(isDeepStrictEqual((await fileRows())[0].roots, {}), 'connecting a different account starts the folders over (the old folder ids mean nothing in it)');
await as(...MEM, `update public.file_connections set refresh_token = 'mine'`);
await as(...BUILDER_OWNER, `update public.file_connections set roots = '{"jobs":{}}'`);
await as(...MEM, `delete from public.file_connections`);
await as(...BUILDER_OWNER, `delete from public.file_connections`);
const direct = await as(...BUILDER_OWNER, `insert into public.file_connections (company_id, provider, refresh_token, key_id, account_id) values ($1, 'dropbox', 'x', 'k', 'a')`, [rival.id]);
const after = (await fileRows())[0];
ok(direct.error && after?.refresh_token === 'iv.sealed.tag' && isDeepStrictEqual(after.roots, {})
  && !(await db.query(`select 1 from public.file_connections where company_id = $1`, [rival.id])).rows.length,
  'nobody inserts, changes or deletes a connection directly, owners included');
ok((await as(...MEM, `select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error && (await as(...RIVAL, `select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error
  && (await asAnon(`select public.disconnect_files($1, 'dropbox')`, [cdb.id])).error && (await fileRows()).length === 1,
  "a member, another company's owner and a signed-out request cannot disconnect");
fc = await as(...ADMIN, `select public.disconnect_files($1, 'dropbox')`, [cdb.id]);
ok(!fc.error && (await fileRows()).length === 0, 'an admin disconnects, and the row is gone ' + (fc.error ?? ''));
await connect(BUILDER_OWNER);
fc = await as(...BUILDER_OWNER, `select public.disconnect_files($1, 'dropbox')`, [cdb.id]);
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
ok(!(await save(BUILDER_OWNER, { id: 'chg-bundle-2', description: 'Activated document templates version 2' }, [{ collection: 'documentBundles', id: 'bv-2', data: { id: 'bv-2', number: 2 }, sort: 1 }, { collection: '$meta', id: 'documentBundle', data: 'bv-2', sort: 0 }])).error && (await activeBundle()) === 'bv-2', 'the owner can, in one change with a new version');
ok(!(await save(ADMIN, { id: 'chg-bundle-3' }, [], [{ collection: '$meta', id: 'documentBundle' }])).error && (await activeBundle()) === undefined, 'an admin goes back to Standard');
const brandRow = { collection: '$meta', id: 'workspaceBrand', data: { name: 'Test' }, sort: 0 };
ok((await save(MEM, { id: 'brand-member' }, [brandRow])).error, 'member cannot set branding');
ok(!(await save(BUILDER_OWNER, { id: 'brand-owner' }, [brandRow])).error, 'owner can set branding');
ok((await as(...MEM, "select id from public.records where id='workspaceBrand'")).length === 1, 'member can see branding');
ok((await as(...ADMIN, "update public.records set data='{}' where id='workspaceBrand' returning id")).length === 0, 'admin cannot change branding');
ok((await as(...ADMIN, "delete from public.records where id='workspaceBrand' returning id")).length === 0, 'admin cannot remove branding');
ok(!(await save(BUILDER_OWNER, { id: 'brand-reset' }, [], [brandRow])).error, 'owner can reset branding');

ok((await as(...RIVAL, ACTIVE('bv-1'))).error, "another company's owner cannot choose this company's templates");
ok(!await priv(`has_function_privilege('anon', 'public.is_admin_record(text, text)', 'execute')`) && await priv(`has_function_privilege('authenticated', 'public.is_admin_record(text, text)', 'execute')`), 'is_admin_record: signed-in people can run it, anon cannot');

ok(await priv(`has_table_privilege('authenticated', 'public.file_connections', 'select')`)
  && !await priv(`has_table_privilege('authenticated', 'public.file_connections', 'insert, update, delete, truncate')`), 'signed-in people may only select file_connections, narrowed to their company');

// ---- user_mail_state: per-user private mail metadata sync (strictly user-scoped within company) ----
ok(!await priv(`has_table_privilege('anon', 'public.user_mail_state', 'select, insert, update, delete, truncate')`), 'anon has no privileges on user_mail_state');
ok(!await priv(`exists (select 1 from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.user_mail_state'::regclass and a.grantee = 0)`), 'public has no privileges on user_mail_state');
ok(await priv(`has_table_privilege('authenticated', 'public.user_mail_state', 'select')`)
  && await priv(`has_table_privilege('authenticated', 'public.user_mail_state', 'insert')`)
  && await priv(`has_table_privilege('authenticated', 'public.user_mail_state', 'update')`)
  && await priv(`has_table_privilege('authenticated', 'public.user_mail_state', 'delete')`)
  && !await priv(`has_table_privilege('authenticated', 'public.user_mail_state', 'truncate')`),
  'authenticated has select/insert/update/delete (not truncate) on user_mail_state');

ok((await asAnon(`select * from public.user_mail_state`)).error, 'anon cannot select from user_mail_state');
ok((await asAnon(`insert into public.user_mail_state (company_id, user_id, kind, item_id, payload) values ($1, $2, 'rule', 'rule:anon', '{}')`, [cdb.id, MEM[0]])).error, 'anon cannot insert into user_mail_state');
ok((await asAnon(`update public.user_mail_state set deleted = true`)).error, 'anon cannot update user_mail_state');
ok((await asAnon(`delete from public.user_mail_state`)).error, 'anon cannot delete from user_mail_state');

// Member, admin, and owner can insert, read, update, and delete their own rows in cdb.id
for (const [label, who] of [['member', MEM], ['admin', ADMIN], ['owner', BUILDER_OWNER]]) {
  const insOwn = await as(...who,
    `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', $2, $3) returning user_id, deleted`,
    [cdb.id, `rule:ignore:sender_email:${label}@example.com::`, JSON.stringify({ id: `r-${label}`, matchType: 'sender_email', matchValue: `${label}@example.com`, action: 'ignore', target: {}, createdAt: '2026-12-06T00:00:00.000Z' })]);
  ok(!insOwn.error && insOwn[0]?.user_id === who[0] && insOwn[0]?.deleted === false, `${label} can insert own user_mail_state row (default user_id = auth.uid()) ` + (insOwn.error ?? ''));
  const readOwn = await as(...who, `select item_id from public.user_mail_state where company_id = $1`, [cdb.id]);
  ok(!readOwn.error && readOwn.length === 1 && readOwn[0].item_id === `rule:ignore:sender_email:${label}@example.com::`, `${label} reads own user_mail_state row`);
  const updOwn = await as(...who, `update public.user_mail_state set deleted = true where company_id = $1 and kind = 'rule' and item_id = $2 returning deleted`, [cdb.id, `rule:ignore:sender_email:${label}@example.com::`]);
  ok(!updOwn.error && updOwn.length === 1 && updOwn[0].deleted === true, `${label} can update own user_mail_state row`);
  const delOwn = await as(...who, `delete from public.user_mail_state where company_id = $1 and kind = 'rule' and item_id = $2 returning item_id`, [cdb.id, `rule:ignore:sender_email:${label}@example.com::`]);
  ok(!delOwn.error && delOwn.length === 1, `${label} can delete own user_mail_state row`);
}

// Strict privacy within the same company: owner (BUILDER_OWNER) and admin (ADMIN) see 0 rows of MEM's state and cannot mutate or forge it
const memSeed = await as(...MEM,
  `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'triage_watermark', 'wm:thread-mem-1', '{"threadId":"thread-mem-1","ignored":false,"triageStatus":"triaged","lastTriagedDate":"2026-12-06T01:00:00.000Z"}') returning item_id`,
  [cdb.id]);
ok(!memSeed.error && memSeed.length === 1, 'member inserts private triage_watermark row');
ok((await as(...BUILDER_OWNER, `select * from public.user_mail_state where company_id = $1 and user_id = $2`, [cdb.id, MEM[0]])).length === 0, 'owner sees 0 rows of member user_mail_state');
ok((await as(...ADMIN, `select * from public.user_mail_state where company_id = $1 and user_id = $2`, [cdb.id, MEM[0]])).length === 0, 'admin sees 0 rows of member user_mail_state');
ok((await as(...BUILDER_OWNER, `select * from public.user_mail_state`)).length === 0 && (await as(...ADMIN, `select * from public.user_mail_state`)).length === 0, 'owner and admin see 0 rows overall when only member has mail state');
ok((await as(...BUILDER_OWNER, `update public.user_mail_state set deleted = true where company_id = $1 and user_id = $2 returning item_id`, [cdb.id, MEM[0]])).length === 0, 'owner cannot update member user_mail_state');
ok((await as(...ADMIN, `update public.user_mail_state set deleted = true where company_id = $1 and user_id = $2 returning item_id`, [cdb.id, MEM[0]])).length === 0, 'admin cannot update member user_mail_state');
ok((await as(...BUILDER_OWNER, `delete from public.user_mail_state where company_id = $1 and user_id = $2 returning item_id`, [cdb.id, MEM[0]])).length === 0, 'owner cannot delete member user_mail_state');
ok((await as(...ADMIN, `delete from public.user_mail_state where company_id = $1 and user_id = $2 returning item_id`, [cdb.id, MEM[0]])).length === 0, 'admin cannot delete member user_mail_state');
ok((await as(...BUILDER_OWNER, `insert into public.user_mail_state (company_id, user_id, kind, item_id, payload) values ($1, $2, 'rule', 'rule:forged', '{}')`, [cdb.id, MEM[0]])).error, 'owner cannot insert a user_mail_state row with user_id = member');
ok((await as(...ADMIN, `insert into public.user_mail_state (company_id, user_id, kind, item_id, payload) values ($1, $2, 'rule', 'rule:forged-admin', '{}')`, [cdb.id, MEM[0]])).error, 'admin cannot insert a user_mail_state row with user_id = member');
ok((await as(...MEM, `update public.user_mail_state set user_id = $1 where item_id = 'wm:thread-mem-1'`, [BUILDER_OWNER[0]])).error, 'member cannot reassign user_id on own row to another user');
const memStill = await as(...MEM, `select deleted, item_id from public.user_mail_state where company_id = $1`, [cdb.id]);
ok(memStill.length === 1 && memStill[0].item_id === 'wm:thread-mem-1' && memStill[0].deleted === false, "member's user_mail_state row remains intact after owner/admin attempts");

// Cross-company isolation (re-create a second company for RIVAL since `rival` was deleted above)
const [rivalCo] = (await db.query(`insert into public.companies (name) values ('Rival Mail Co') returning id`)).rows;
await db.exec(`insert into public.company_members (company_id, user_id, role) values ('${rivalCo.id}', '${RIVAL[0]}', 'owner')`);
const rivalIns = await as(...RIVAL,
  `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'thread_link', 'link:t-r1::jobs::j-1', '{"threadId":"t-r1","collection":"jobs","recordId":"j-1","createdAt":"2026-12-06T02:00:00.000Z"}') returning item_id`,
  [rivalCo.id]);
ok(!rivalIns.error && rivalIns.length === 1, 'rival owner inserts own user_mail_state in rival company');
ok((await as(...RIVAL, `select * from public.user_mail_state where company_id = $1`, [cdb.id])).length === 0, 'rival cannot read cdb user_mail_state rows');
ok((await as(...RIVAL, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', 'rule:rival-in-cdb', '{}')`, [cdb.id])).error, 'rival cannot insert into cdb user_mail_state');
ok((await as(...RIVAL, `update public.user_mail_state set deleted = true where company_id = $1 returning item_id`, [cdb.id])).length === 0, 'rival cannot update cdb user_mail_state');
ok((await as(...RIVAL, `delete from public.user_mail_state where company_id = $1 returning item_id`, [cdb.id])).length === 0, 'rival cannot delete cdb user_mail_state');
ok((await as(...BUILDER_OWNER, `select * from public.user_mail_state where company_id = $1`, [rivalCo.id])).length === 0, 'the owner cannot read rival user_mail_state rows');
ok((await as(...BUILDER_OWNER, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', 'rule:the owner-in-rival', '{}')`, [rivalCo.id])).error, 'the owner cannot write into rival user_mail_state');

// Constraint checks: invalid kind, non-object payload, blank or oversized item_id
ok((await as(...MEM, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'raw_body', 'x1', '{}')`, [cdb.id])).error, 'invalid kind (raw_body) is refused');
ok((await as(...MEM, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', 'x2', '[]'::jsonb)`, [cdb.id])).error, 'non-object payload ([]) is refused');
ok((await as(...MEM, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', 'x3', '"text"'::jsonb)`, [cdb.id])).error, 'non-object payload (string) is refused');
ok((await as(...MEM, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', '   ', '{}'::jsonb)`, [cdb.id])).error, 'blank item_id is refused');
ok((await as(...MEM, `insert into public.user_mail_state (company_id, kind, item_id, payload) values ($1, 'rule', $2, '{}'::jsonb)`, [cdb.id, 'a'.repeat(513)])).error, 'item_id longer than 512 chars is refused');

// Cascade: deleting a company cleans up its user_mail_state rows cleanly without touching other companies
const rivalMailBefore = (await db.query(`select count(*)::int n from public.user_mail_state where company_id = $1`, [rivalCo.id])).rows[0].n;
const delRivalCo = await db.query(`delete from public.companies where id = $1`, [rivalCo.id]).catch((e) => ({ error: e.message }));
const rivalMailAfter = (await db.query(`select count(*)::int n from public.user_mail_state where company_id = $1`, [rivalCo.id])).rows[0].n;
const cdbMailAfter = (await db.query(`select count(*)::int n from public.user_mail_state where company_id = $1`, [cdb.id])).rows[0].n;
ok(rivalMailBefore === 1 && !delRivalCo.error && rivalMailAfter === 0 && cdbMailAfter === 1,
  'deleting a company cascades and removes its user_mail_state rows while keeping other companies intact ' + (delRivalCo.error ?? ''));

// ---- share_links: revocable live share links & in-browser signing ----
// Privileges: anon has zero direct access to share_links or records; RPCs are executable by anon & authenticated (not public)
ok(!await priv(`has_table_privilege('anon', 'public.share_links', 'select, insert, update, delete, truncate')`), 'anon has no direct privileges on share_links');
ok(!await priv(`exists (select 1 from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.share_links'::regclass and a.grantee = 0)`), 'public has no privileges on share_links');
ok(await priv(`has_table_privilege('authenticated', 'public.share_links', 'select')`)
  && await priv(`has_table_privilege('authenticated', 'public.share_links', 'insert')`)
  && await priv(`has_table_privilege('authenticated', 'public.share_links', 'update')`)
  && await priv(`has_table_privilege('authenticated', 'public.share_links', 'delete')`)
  && !await priv(`has_table_privilege('authenticated', 'public.share_links', 'truncate')`),
  'authenticated has select/insert/update/delete (not truncate) on share_links');
for (const fn of ['read_share_link(text)', 'sign_share_link(text, text, jsonb)']) {
  ok(await priv(`has_function_privilege('anon', 'public.${fn}', 'execute')`)
    && await priv(`has_function_privilege('authenticated', 'public.${fn}', 'execute')`)
    && !await priv(`exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${fn}'::regprocedure and a.grantee = 0)`),
    `${fn.split('(')[0]}: anon and authenticated can execute it, public cannot`);
}

// Direct table access by anon is completely refused
const hashInv = 'a'.repeat(64);
const hashBud = 'b'.repeat(64);
const hashNoSign = 'c'.repeat(64);
const hashRevoked = 'd'.repeat(64);
const hashExpired = 'e'.repeat(64);
const hashPkg = 'f'.repeat(64);
ok((await asAnon(`select * from public.share_links`)).error, 'anon cannot select public.share_links directly');
ok((await asAnon(`insert into public.share_links (company_id, token_hash, target_kind, target_id) values ($1, $2, 'invoice', 'inv-1')`, [cdb.id, hashInv])).error, 'anon cannot insert into public.share_links directly');
ok((await asAnon(`update public.share_links set revoked_at = now()`)).error, 'anon cannot update public.share_links directly');
ok((await asAnon(`delete from public.share_links`)).error, 'anon cannot delete from public.share_links directly');

// Seed invoice + payments (with private internal notes) and budgets in the first company, plus WILE in Acme for cross-company tests
await db.exec(`insert into public.company_members (company_id, user_id, role) values ('${acme.id}', '${WILE[0]}', 'owner') on conflict do nothing`);
await as(...BUILDER_OWNER, `insert into public.records (company_id, collection, id, data) values
  ($1, 'invoices', 'inv-share-1', '{"id":"inv-share-1","number":"12-1","status":"Sent","total":15000}'),
  ($1, 'payments', 'pay-share-2', '{"id":"pay-share-2","invoiceId":"inv-share-1","date":"2026-12-05","amount":4500,"method":"ACH","reference":"ACH-882","notes":"INTERNAL SECRET NOTE 2"}'),
  ($1, 'payments', 'pay-share-1', '{"id":"pay-share-1","invoiceId":"inv-share-1","date":"2026-12-01","amount":5000,"method":"Check","reference":"#1042","notes":"INTERNAL SECRET NOTE 1"}'),
  ($1, 'payments', 'pay-other',   '{"id":"pay-other","invoiceId":"inv-other","date":"2026-12-02","amount":9999,"method":"Wire","reference":"W-1","notes":"OTHER INVOICE"}'),
  ($1, 'budgets',  'bud-share-1', '{"id":"bud-share-1","kind":"Proposal","number":"12-1","status":"Sent","title":"Kitchen Remodel"}'),
  ($1, 'budgets',  'bud-pkg-1',   '{"id":"bud-pkg-1","kind":"Change Order","number":"12-2","status":"Sent","title":"Tile Upgrade"}')`,
  [cdb.id]);

// BUILDER_OWNER creates share links for invoice, signable budget, non-signable budget, revoked link, expired link, and package with budgetId
const slInv = await as(...BUILDER_OWNER, `insert into public.share_links (company_id, token_hash, target_kind, target_id, job_id, title, recipient_name, recipient_email, allow_sign, payload)
  values ($1, $2, 'invoice', 'inv-share-1', 'j12', 'Invoice 12-1', 'Maya Harper', 'maya@private.example', false, '{"companyName":"Build Co","jobName":"Lincoln","documentKind":"Invoice","invoiceTotal":15000,"pages":[{"title":"Invoice 12-1","html":"<html><body>inv</body></html>"}]}')
  returning id, created_by`, [cdb.id, hashInv]);
ok(!slInv.error && slInv.length === 1 && slInv[0].created_by === BUILDER_OWNER[0], 'the owner creates invoice share link ' + (slInv.error ?? ''));

const slBud = await as(...BUILDER_OWNER, `insert into public.share_links (company_id, token_hash, target_kind, target_id, job_id, title, recipient_name, allow_sign, payload)
  values ($1, $2, 'budget', 'bud-share-1', 'j12', 'Proposal 12-1', 'Maya Harper', true, '{"companyName":"Build Co","jobName":"Lincoln","documentKind":"Proposal","budgetId":"bud-share-1","pages":[{"title":"Proposal 12-1","html":"<html><body>prop</body></html>"}]}')
  returning id`, [cdb.id, hashBud]);
ok(!slBud.error && slBud.length === 1, 'the owner creates signable budget share link');

await as(...BUILDER_OWNER, `insert into public.share_links (company_id, token_hash, target_kind, target_id, title, allow_sign, payload) values
  ($1, $2, 'budget', 'bud-share-1', 'View only', false, '{"pages":[]}'),
  ($1, $3, 'budget', 'bud-share-1', 'Revoked link', true, '{"pages":[]}'),
  ($1, $4, 'budget', 'bud-share-1', 'Expired link', true, '{"pages":[]}'),
  ($1, $5, 'package', 'pkg-1', 'CO Packet', true, '{"budgetId":"bud-pkg-1","pages":[]}')`,
  [cdb.id, hashNoSign, hashRevoked, hashExpired, hashPkg]);
await as(...BUILDER_OWNER, `update public.share_links set revoked_at = now() where token_hash = $1`, [hashRevoked]);
await as(...BUILDER_OWNER, `update public.share_links set expires_at = now() - interval '1 minute' where token_hash = $1`, [hashExpired]);

// Cross-company isolation: WILE (Acme) cannot see, insert into, update, revoke, or delete BUILDER_OWNER's (CDB) share links
ok((await as(...WILE, `select * from public.share_links`)).length === 0, 'wile sees 0 of the owner share links');
ok((await as(...WILE, `insert into public.share_links (company_id, token_hash, target_kind, target_id) values ($1, $2, 'invoice', 'inv-evil')`, [cdb.id, '1'.repeat(64)])).error, 'wile cannot insert share link into the owner company');
ok((await as(...WILE, `update public.share_links set revoked_at = now() where company_id = $1 returning id`, [cdb.id])).length === 0, 'wile cannot revoke the owner share links');
ok((await as(...WILE, `delete from public.share_links where company_id = $1 returning id`, [cdb.id])).length === 0, 'wile cannot delete the owner share links');
const wileOwn = await as(...WILE, `insert into public.share_links (company_id, token_hash, target_kind, target_id, title) values ($1, $2, 'invoice', 'acme-inv-1', 'Acme Inv') returning id`, [acme.id, '2'.repeat(64)]);
ok(!wileOwn.error && wileOwn.length === 1, 'wile creates share link in own company');
ok((await as(...BUILDER_OWNER, `select * from public.share_links where company_id = $1`, [acme.id])).length === 0, 'the owner cannot see wile share links');

// anon read_share_link: returns safe invoice payload + live payments sorted by date WITHOUT notes or private columns
const readInv = await asAnon(`select public.read_share_link($1) r`, [hashInv]);
const invView = readInv[0]?.r;
ok(!readInv.error && invView && invView.targetKind === 'invoice' && invView.liveStatus === 'Sent'
  && invView.recipientName === 'Maya Harper' && invView.payload?.invoiceTotal === 15000
  && !('company_id' in invView) && !('companyId' in invView) && !('token_hash' in invView) && !('tokenHash' in invView)
  && !('created_by' in invView) && !('createdBy' in invView) && !('recipient_email' in invView) && !('recipientEmail' in invView),
  'anon read_share_link returns safe invoice fields without leaking company_id, token_hash, created_by, or recipient_email');
ok(Array.isArray(invView?.livePayments) && invView.livePayments.length === 2
  && invView.livePayments[0].id === 'pay-share-1' && invView.livePayments[0].amount === 5000 && invView.livePayments[0].method === 'Check' && invView.livePayments[0].reference === '#1042'
  && invView.livePayments[1].id === 'pay-share-2' && invView.livePayments[1].amount === 4500 && invView.livePayments[1].method === 'ACH'
  && invView.livePayments.every((p) => !('notes' in p) && Object.keys(p).sort().join(',') === 'amount,date,id,method,reference'),
  'anon read_share_link projects ONLY {id, date, amount, method, reference} sorted by date and never leaks payment notes');

// anon read_share_link returns null for wrong, malformed, revoked, and expired hashes
ok((await asAnon(`select public.read_share_link($1) r`, ['0'.repeat(64)]))[0]?.r === null, 'anon read_share_link returns null for unknown hash');
ok((await asAnon(`select public.read_share_link($1) r`, ['not-a-valid-hash']))[0]?.r === null, 'anon read_share_link returns null for invalid hash format');
ok((await asAnon(`select public.read_share_link($1) r`, [hashRevoked]))[0]?.r === null, 'anon read_share_link returns null for revoked link');
ok((await asAnon(`select public.read_share_link($1) r`, [hashExpired]))[0]?.r === null, 'anon read_share_link returns null for expired link');

// anon sign_share_link: signs once and approves the linked Sent budget with signedBy/signedAt
const signRes = await asAnon(`select public.sign_share_link($1, $2, $3::jsonb) r`, [hashBud, '  Maya Harper  ', JSON.stringify({ mode: 'typed', text: 'Maya Harper' })]);
const signed = signRes[0]?.r;
ok(!signRes.error && signed?.signedBy === 'Maya Harper' && typeof signed?.signedAt === 'string' && signed?.approvedBudgetId === 'bud-share-1',
  'anon sign_share_link signs once and returns signedAt, signedBy, approvedBudgetId ' + (signRes.error ?? ''));
const budRow = (await db.query(`select data from public.records where company_id = $1 and collection = 'budgets' and id = 'bud-share-1'`, [cdb.id])).rows[0]?.data;
ok(budRow?.status === 'Approved' && budRow?.signedBy === 'Maya Harper' && /^\d{4}-\d{2}-\d{2}$/.test(budRow?.signedAt ?? '')
  && budRow?.approval?.signedBy === 'Maya Harper' && budRow?.approval?.date === budRow?.signedAt,
  'signing approves the linked Sent budget in public.records with status, signedBy, signedAt, and approval');
const readAfterSign = (await asAnon(`select public.read_share_link($1) r`, [hashBud]))[0]?.r;
ok(readAfterSign?.liveStatus === 'Approved' && readAfterSign?.signedBy === 'Maya Harper' && readAfterSign?.signatureData?.mode === 'typed',
  'read_share_link after signing reflects live Approved status and signatureData');

// Package link with payload.budgetId also approves its linked budget when signed
const pkgSign = await asAnon(`select public.sign_share_link($1, $2, $3::jsonb) r`, [hashPkg, 'Maya Harper', JSON.stringify({ mode: 'typed', text: 'Maya Harper' })]);
const pkgBudRow = (await db.query(`select data from public.records where company_id = $1 and collection = 'budgets' and id = 'bud-pkg-1'`, [cdb.id])).rows[0]?.data;
ok(!pkgSign.error && pkgSign[0]?.r?.approvedBudgetId === 'bud-pkg-1' && pkgBudRow?.status === 'Approved',
  'signing a package share link approves the budget referenced by payload.budgetId');

// Rejects double-sign, non-signable, revoked, expired, and bad inputs
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashBud, 'Maya Harper', '{"mode":"typed","text":"Again"}'])).error?.includes('already been signed'),
  'sign_share_link rejects double-sign');
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashNoSign, 'Maya Harper', '{"mode":"typed","text":"No"}'])).error?.includes('does not allow signing'),
  'sign_share_link rejects when allow_sign = false');
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashRevoked, 'Maya Harper', '{"mode":"typed","text":"Rev"}'])).error?.includes('revoked'),
  'sign_share_link rejects revoked link');
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashExpired, 'Maya Harper', '{"mode":"typed","text":"Exp"}'])).error?.includes('expired'),
  'sign_share_link rejects expired link');
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashInv, '   ', '{"mode":"typed","text":"x"}'])).error,
  'sign_share_link rejects blank signer name');
ok((await asAnon(`select public.sign_share_link($1, $2, $3::jsonb)`, [hashInv, 'Maya', '[]'])).error,
  'sign_share_link rejects non-object signature');


ok((await as(...BUILDER_OWNER, "select public.save_records($1,'{}')",[cdb.id])).error, 'old clients cannot save after the cutover');
const pair = ['a','b'].map(id=>({collection:'jobs',id:'link-test-'+id,data:{id:'link-test-'+id},sort:0}));
const association = {collection:'links',id:'[test]',sort:1,data:{type:'related',id:'[test]',from:{collection:'jobs',id:pair[0].id},to:{collection:'jobs',id:pair[1].id}}};
ok(!(await save(BUILDER_OWNER,{id:'pair'},pair)).error,'create link endpoints');
ok((await save(MEM,{id:'member-link'},[association])).error,'member cannot add an informal link');
ok(!(await save(BUILDER_OWNER,{id:'owner-link'},[association])).error,'owner can link visible records');
ok(!(await save(BUILDER_OWNER,{id:'retry-link'},[association])).error,'repeat save of the same link succeeds');
ok(!(await as(...OWN,"select id from public.records where company_id=$1 and collection='links'",[cdb.id])).length,'another company cannot read linked records');
await save(MEM,{id:'member-unlink'},[],[association]);
ok((await as(...BUILDER_OWNER,"select id from public.records where collection='links' and id='[test]'")).length===1,'member cannot unlink and retry leaves one link');
await save(MEM,{id:'endpoint-delete'},[],[pair[0]]);
ok((await as(...BUILDER_OWNER,"select id from public.records where collection='links' and id='[test]'")).length===0,'endpoint deletion removes the association');

const crew = async (actor,command={type:'read'},company=cdb.id,client='') => {
  const result=await as(...actor,'select public.crew($1,$2::jsonb) state',[company,JSON.stringify(command)],client);
  if (result.error) return result;
  const schema = command.type === 'plans' ? crewEntry.array() : crewState;
  return schema.parse(result[0].state);
};
await db.query('insert into auth.sessions values ($1,$2) on conflict do nothing',['session-'+MEM[0],MEM[0]]);
ok((await crew(BUILDER_OWNER)).role==='owner','Crew recognizes an owner with a live session');
ok((await crew(MEM)).error==='Crew access required','Crew requires explicit grants for staff');
ok((await crew(OWN)).error,'Crew rejects cross-company access');
ok((await crew(BUILDER_OWNER,undefined,cdb.id,CLAUDE)).error,'Crew rejects delegated owner tokens');
ok((await asAnon("select public.crew($1,'{}')",[cdb.id])).error,'Crew rejects anonymous callers');
for(const relation of ['requests','entries','rates','access','links','mappings','batches','payments']) {
  ok((await as(...BUILDER_OWNER,`select * from crew_private.${relation}`)).error,'Crew direct table access denied for '+relation);
}
await db.query('delete from auth.sessions where user_id=$1',[MEM[0]]);
ok((await crew(MEM)).error?.includes('Sign in'),'Crew rejects stale sessions');
await db.query('insert into auth.sessions values($1,$2)',['session-'+MEM[0],MEM[0]]);
for(const [collection,id,data] of [
  ['jobs','crew-oak',{name:'Oak'}],['jobs','crew-pine',{name:'Pine'}],
  ['people','avery',{firstName:'Avery',isEmployee:true}],['people','jordan',{firstName:'Avery',isEmployee:true}],
  ['people','visitor',{firstName:'Visitor'}],['team','u-crew',{name:'Avery'}],
]) await db.query('insert into public.records(company_id,collection,id,data) values($1,$2,$3,$4)',[cdb.id,collection,id,JSON.stringify({id,...data})]);
let revision=0;
const sendCrew=async (command,actor=BUILDER_OWNER)=>{
  const result=await crew(actor,{revision,requestId:crypto.randomUUID(),...command});
  if(!result.error) revision=result.revision;
  return result;
};
const mustSave=async (...args)=>{
  const result=await sendCrew(...args);
  if(result.error)throw Error(args[0].type+': '+result.error);
  return result;
};
const crewGrant=(role,jobIds=['crew-oak'],shop=false)=>({type:'grant',grant:{userId:MEM[0],role,jobIds,shop}});
const report=(rows,planned=false)=>({type:'save',source:'Foreman',planned,rows});
const monday={day:'2026-01-05',personId:'avery',jobId:'crew-oak',site:'Oak',minutes:300};
const afternoon={...monday,jobId:'crew-pine',site:'Pine',minutes:180};
const rateCmd={type:'rate',rate:{personId:'avery',day:'2025-12-01',cents:3000}};
const mapCmd={type:'map',personId:'avery',employeeId:'gusto-a'};
const linkCmd={type:'link',personId:'avery',teamId:'u-crew'};
const changeCrew=(ids,status,reason)=>({type:'transition',ids,status,reason});
await mustSave(crewGrant('pm'));
ok((await sendCrew(crewGrant('payroll'),MEM)).error,'Crew PM cannot self-grant payroll');
ok((await sendCrew(crewGrant('owner'))).error,'Crew role cannot mint another owner');
ok((await sendCrew(crewGrant('pm',['missing']))).error,'Crew grants reject unknown job IDs');
ok((await sendCrew(report([{...monday,personId:'visitor'}]),MEM)).error,'Crew needs the employee flag');
ok((await sendCrew(report([{...monday,day:'2099-10-10'}]),MEM)).error,'Crew rejects future actuals');
ok((await sendCrew(report([{...monday,jobId:''}]),MEM)).error,'Crew needs explicit Shop access');
ok((await sendCrew(report([monday,afternoon]),MEM)).error && !(await crew(BUILDER_OWNER)).entries.length,'Crew batch rolls back out-of-scope work');
await mustSave(rateCmd);
await mustSave(mapCmd);
await mustSave(linkCmd);
ok((await sendCrew({...mapCmd,personId:'jordan'})).error,'Crew blocks duplicate payroll mappings');
ok((await sendCrew({...linkCmd,personId:'jordan'})).error,'Crew keeps contact and team IDs one to one');
for(const cmd of [mapCmd,rateCmd,linkCmd])ok((await sendCrew(cmd,MEM)).error,'Crew denies PM '+cmd.type);
const plan=await mustSave(report([monday],true),MEM);
ok(plan.entries.length===1 && plan.entries[0].status==='planned','Crew schedule creates no actuals');
const assignmentId=plan.entries[0].id;
const replay={...report([{...monday,assignmentId},{...monday,personId:'jordan',minutes:480}]),revision,requestId:crypto.randomUUID()};
const worked=await mustSave(replay,MEM);
ok((await crew(MEM,replay)).revision===worked.revision && worked.entries.length===3,'Crew request replay never duplicates a group report');
ok((await crew(MEM,{...replay,rows:[monday]})).error,'Crew request cannot change on replay');
ok((await sendCrew({...replay,requestId:crypto.randomUUID()},MEM)).error?.includes('Refresh'),'Crew competing stale update fails');
ok((await sendCrew(report([{...monday,assignmentId,reason:'retry'}]),MEM)).error,'Crew blocks duplicate assignment confirmation');
ok((await sendCrew(report([monday]),MEM)).error,'Crew duplicate duration requires explanation');
ok((await sendCrew(report([{...monday,minutes:1200}]),MEM)).error,'Crew rejects more than 24 daily hours');
ok((await sendCrew(report([{...monday,start:400},{...monday,start:420}]),MEM)).error,'Crew rejects overlaps even in a single save');
const split=await mustSave(report([afternoon]));
const pmView=await crew(MEM);
ok(pmView.entries.length===3 && pmView.rates.length===0 && !Object.keys(pmView.mappings).length && !pmView.grants.length,'Crew PM sees only assigned sites without pay or grants');
const actual=split.entries.filter(e=>e.status==='draft'&&e.personId==='avery');
const oak=actual.find(e=>e.jobId==='crew-oak').id;
const pine=actual.find(e=>e.jobId==='crew-pine').id;
ok((await sendCrew(changeCrew([pine],'submitted'),MEM)).error,'Crew PM cannot submit another job by ID');
await mustSave(changeCrew([oak],'submitted'),MEM);
ok((await sendCrew(changeCrew([oak],'approved'),MEM)).error,'Crew PM cannot approve');
await mustSave(crewGrant('reviewer'));
const reviewed=await mustSave(changeCrew([oak],'approved'),MEM);
ok(!Object.keys(reviewed.snapshots).length,'Crew reviewer cannot see approved wages');
await mustSave(changeCrew([pine],'submitted'));
const approved=await mustSave(changeCrew([pine],'approved'));
ok(approved.snapshots[oak]===3000 && approved.snapshots[pine]===3000,'Crew freezes effective rates on approval');
const raised=await mustSave({type:'rate',rate:{...rateCmd.rate,cents:3100,day:'2026-01-05'}});
ok(raised.entries.filter(e=>e.status==='submitted').length===2 && !Object.keys(raised.snapshots).length,'Crew retroactive raise returns affected entries for review');
await mustSave(changeCrew([oak,pine],'approved'));
const portions=actual.map(e=>({entryId:e.id,minutes:e.minutes,category:'regular',cents:3100}));
const freeze=allocations=>({type:'batch',batch:{id:'batch1',start:'2026-01-05',end:'2026-01-11',payday:'2026-01-14',schedule:'Weekly',allocations}});
ok((await sendCrew(freeze(portions),MEM)).error,'Crew reviewer cannot freeze payroll');
ok((await sendCrew(freeze([{...portions[0],minutes:1}]))).error,'Crew rejects partial allocation of a shift');
ok((await sendCrew(freeze([{...portions[0],cents:1}]))).error,'Crew server checks client rates against snapshots');
const frozen=await mustSave(freeze(portions));
ok(frozen.batches[0].allocations.every(a=>a.employeeId==='gusto-a' && a.worker==='Avery'),'Crew freezes verified identity and mapping');
ok((await sendCrew(changeCrew([oak],'draft','correction'))).error,'Crew locks approved hours in a worksheet');
ok((await sendCrew({...freeze(portions),batch:{...freeze(portions).batch,id:'batch2'}})).error,'Crew prevents second payroll allocation');
const pay={id:'payment1',batchId:'batch1',entryId:oak,day:'2026-01-14',minutes:300,amount:15500,reference:'bank-a',run:'gusto1'};
const paymentCmd=payment=>({type:'payment',payment});
await mustSave(paymentCmd(pay));
ok((await sendCrew(paymentCmd({...pay,id:'payment2',reference:'bank-b'}))).error,'Crew prevents overpayment of minutes');
ok((await sendCrew({type:'void',batchId:'batch1'})).error,'Crew prevents voiding a reconciled worksheet');
const reversal={...pay,id:'return1',reversalOf:'payment1',reference:'bank-return'};
ok((await sendCrew(paymentCmd({...reversal,amount:1}))).error,'Crew reversal requires matching amount');
const reversed=await mustSave(paymentCmd(reversal));
ok(reversed.payments.length===2,'Crew retains the original payment after reversal');
ok((await sendCrew(paymentCmd({...reversal,id:'return2'}))).error,'Crew rejects a duplicate reversal');
const safeView=await crew(MEM);
ok(safeView.payments.length===0 && safeView.batches.length===0 && safeView.entries.find(e=>e.id===oak).locked,'Crew reviewer sees only a generic lock');
await mustSave(crewGrant('none'));
ok((await crew(MEM)).error,'Crew revocation applies immediately');
ok(isDeepStrictEqual(await crew(MEM,{type:'plans'}),[]),'Crew Schedule projection is empty after revocation');
const crewPlans=await crew(BUILDER_OWNER,{type:'plans'});
ok(crewPlans.length===1 && crewPlans[0].status==='planned' && !('snapshot' in crewPlans[0]),'Crew Schedule projection omits work and wages');
ok((await sendCrew(changeCrew([assignmentId],'cancelled','requested'))).error,'Crew cannot cancel a confirmed assignment');
const history=(await crew(BUILDER_OWNER)).entries.find(e=>e.id===oak).history;
ok(history.map(h=>h.status).join(',')==='draft,submitted,approved,submitted,approved' && history[0].actor===MEM[1],'Crew preserves recorder and reviewer history');
ok((await sendCrew(paymentCmd({...pay,id:'wrong',reference:'wrong',amount:15499}))).error,'Crew rejects full confirmation below frozen gross');
ok((await sendCrew(paymentCmd({...pay,id:'high',reference:'high',amount:15501}))).error,'Crew rejects full confirmation over frozen gross');
ok((await sendCrew(paymentCmd({...pay,id:'partial',reference:'partial-a',minutes:120}))).error,'Crew prevents partial minutes exhausting gross');
ok((await sendCrew(paymentCmd({...pay,id:'none',reference:'n',minutes:null}))).error,'Crew prevents missing payment minutes');
ok((await sendCrew(report([{...monday,minutes:null}]))).error,'Crew rejects missing minutes');
ok((await sendCrew({type:'save',planned:false,rows:null})).error,'Crew rejects null reports');
ok((await sendCrew({type:'transition',ids:[oak],status:null})).error,'Crew rejects null status');
const installment={...pay,id:'pay-2',reference:'bank-b',minutes:100,amount:5167};
await mustSave(paymentCmd(installment));
ok((await sendCrew(paymentCmd({...installment,id:'pay-3'}))).error,'Crew prevents reuse of evidence on a partial payment');
ok((await sendCrew(paymentCmd({...installment,id:'pay-4',reference:'bank-c',minutes:200,amount:10334}))).error,'Crew checks remaining cents after partial payment');
const cleared=await mustSave(paymentCmd({...installment,id:'pay-5',reference:'bank-c',minutes:200,amount:10333}));
ok(cleared.payments.length===4,'Crew pays exact remainder after reversal and partial confirmation');
const later=await mustSave(report([{...monday,day:'2026-01-06',minutes:7},{...monday,day:'2026-01-07',minutes:7}]));
const lateIds=later.entries.filter(e=>e.day>'2026-01-05').map(e=>e.id);
await mustSave(changeCrew(lateIds,'submitted'));
await mustSave(changeCrew(lateIds,'approved'));
const shortRows=lateIds.map(entryId=>({entryId,minutes:7,cents:3100,category:'overtime'}));
const shortBatch={...freeze(shortRows).batch,id:'short'};
await mustSave({type:'batch',batch:shortBatch});
const payShort={...pay,id:'short-pay',batchId:'short',entryId:lateIds[1],minutes:7,amount:542};
ok((await sendCrew(paymentCmd({...payShort,amount:543}))).error,'Crew rejects rounding each premium row independently');
const balanced=await mustSave(paymentCmd(payShort));
ok(balanced.payments.some(p=>p.id==='short-pay' && p.amount===542),'Crew reconciles cumulative premium rounding against the frozen worksheet');
ok((await sendCrew({...mapCmd,employeeId:null})).error,'Crew rejects null mapping without losing existing payroll identity');
ok((await sendCrew({...linkCmd,teamId:null})).error,'Crew rejects null team link');
await mustSave(crewGrant('pm',[],true));
const shopOnly=await mustSave(report([{...monday,jobId:'',site:'Shop',day:'2026-01-08'}],true),MEM);
ok(shopOnly.entries.length===1 && shopOnly.entries[0].site==='Shop','Crew Shop-only grants exclude jobs');
const shopPlan=shopOnly.entries[0].id;
ok((await sendCrew(changeCrew([shopPlan],'absent'),MEM)).error,'Crew absence needs a reason');
const noShow=await mustSave(changeCrew([shopPlan],'absent','Sick'),MEM);
ok(noShow.entries[0].status==='absent' && !Object.keys(noShow.snapshots).length,'Crew absences retain reasons without generating wages');
await mustSave(crewGrant('payroll',[]));
const paidAccess=await crew(MEM);
ok(paidAccess.role==='payroll' && paidAccess.mappings.avery==='gusto-a' && paidAccess.payments.length===5,'Crew owner can delegate and revoke payroll independently from team role');
ok((await sendCrew(crewGrant('pm'),MEM)).error,'Crew payroll staff cannot grant access');
await mustSave(crewGrant('none'));
