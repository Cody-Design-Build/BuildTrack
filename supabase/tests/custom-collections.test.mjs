import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, call, company, owner, admin, creator, other } from './surface-fixture.mjs';

async function rpc(user, sql, args, client='') {
  await db.query("select set_config('test.uid',$1,false),set_config('test.client_id',$2,false)", [user,client]);
  await db.exec('set role authenticated');
  try { return (await db.query('select public.'+sql+' result',args)).rows[0].result; }
  finally { await db.exec('reset role'); }
}
const catalog = user => rpc(user,'custom_collections($1)',[company]);
const create = (user, fields) => rpc(user,'create_collection($1,$2,$3)',[company,'Equipment',fields]);
assert.deepEqual(await catalog(owner),{owner:true,collections:[]});
await assert.rejects(create(admin,['Tag']),/owner/);
for (const fields of [[],['Tag',' TAG '],[''],Array(13).fill('a')])
  await assert.rejects(create(owner,fields),/distinct/);
const collection = await create(owner,['Tag','Site']);
assert.deepEqual((await catalog(owner)).collections[0].definitions, [{name:"Tag",type:"text"},{name:"Site",type:"text"}]);
const read = (user, client='') => rpc(user,'collection_rows($1,$2)',[company,collection],client);
const write = (user,id,revision,values) => rpc(user,'write_collection_row($1,$2,$3,$4,$5)',[company,collection,id,revision,values]);
const values = ['Sample forklift','Shop'];
await assert.rejects(write(owner,null,null,['x']),/Invalid/);
await assert.rejects(write(owner,null,null,['x'.repeat(2001),'y']),/Invalid/);
const item = await write(owner,null,null,values);
assert.deepEqual(await read(owner),[{id:item,revision:1,values}]);
for (const user of [creator,admin,other]) {
  assert.deepEqual((await catalog(user)).collections,[]);
  await assert.rejects(read(user),/unavailable/);
}
await assert.rejects(read(owner,'cli'),/unavailable/);
const view = {source:'custom',title:'Inventory',collection};
const publish = (user,source=view) => call(user,'publish',{scope:'team',definition:{
  name:'Operations',pages:[{id:'equipment',title:'Equipment',blocks:[],view:source}]
}});
for (const bad of [{rows:[values]}, {search:'Shop'}, {collection:randomUUID()}])
  await assert.rejects(publish(owner,{...view,...bad}),/denied/);
const connected = (user, patch={}) => call(user,'publish',{scope:'team',definition:{
  name:'Equipment count',pages:[{id:'count',title:'Equipment',blocks:[],composition:{
    rows:[], connected:[{...view,kind:'metric',measure:'count',...patch}]
  }}]
}});
for (const bad of [{rows:[values]}, {search:'Shop'}, {collection:randomUUID()}, {measure:'sum'}, {kind:'bar'}, {measure:null}])
  await assert.rejects(connected(owner,bad),/denied/);
await assert.rejects(connected(creator),/denied/);
await connected(owner);
await publish(owner);
const shared = await call(creator);
assert.ok(JSON.stringify(shared).includes(collection));
assert.ok(!JSON.stringify(shared).includes(values[0]));
await assert.rejects(read(creator),/unavailable/);
const role = randomUUID();
await db.query("insert into permissions.roles values ($1,$2,'Inventory')",[company,role]);
await db.query('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
const grant = (action,resource='custom.'+collection) => db.query(
  'insert into permissions.grants(company_id,role_id,resource,action) values ($1,$2,$3,$4)',[company,role,resource,action]);
await grant('create');
await grant('read');
await assert.rejects(read(creator),/unavailable/);
await db.query('insert into permissions.enforcement values ($1)',[company]);
assert.deepEqual(await read(creator),await read(owner));
await assert.rejects(publish(creator),/denied/);
await assert.rejects(connected(creator),/denied/);
await grant('publish','surface.views');
await connected(creator,{kind:'table'});
await publish(creator);
const second = await write(creator,null,null,values);
await assert.rejects(write(creator,item,1,['New','Site']),/denied/);
await grant('update');
await write(creator,item,1,['New','Site']);
await assert.rejects(write(creator,item,1,values),/changed/);
await assert.rejects(write(creator,item,2,null),/denied/);
await grant('delete');
await assert.rejects(write(creator,item,1,null),/changed/);
await write(creator,item,2,null);
await db.query("delete from permissions.grants where role_id=$1 and action='read'",[role]);
await assert.rejects(read(creator),/unavailable/);
await assert.rejects(write(creator,second,1,null),/denied/);
assert.equal((await read(owner)).length,1);
await db.exec('set role authenticated');
await assert.rejects(db.query('select * from permissions.collection_rows'),/permission denied/);
await db.exec('reset role');

// An owner can append typed fields without destroying existing rows. Other
// clients continue using the same grants, RPCs and optimistic revisions.
const define = (user, name, fields, target=null, client='') =>
  rpc(user,'define_collection($1,$2,$3::jsonb,$4)',[company,name,JSON.stringify(fields),target],client);
const label = {name:'Label',type:'text'};
await assert.rejects(define(admin,'Tools',[label]),/owner/);
await assert.rejects(define(owner,'Tools',[label],null,'cli'),/owner/);
for (const invalid of [
  [], [label,label], [{...label,type:'script'}], [{...label,sql:'select 1'}],
  [{...label,type:'select',options:['Yes','yes']}],
  [{...label,type:'select',options:[true,false]}],
  [{...label,type:'collection',target:randomUUID()}],
]) await assert.rejects(define(owner,'Tools',invalid));
const elsewhere = randomUUID();
await db.query('insert into public.companies(id) values ($1)', [elsewhere]);
await db.query("insert into public.company_members(company_id,user_id,role) values ($1,$2,'owner')", [elsewhere,owner]);
const foreign = await rpc(owner,'create_collection($1,$2,$3)',[elsewhere,'Other company',['Tag']]);
await assert.rejects(define(owner,'Foreign link',[{name:'Tag',type:'collection',target:foreign}]),/unavailable/);
await db.query("insert into public.records(company_id,collection,id,data) values ($1,'jobs','elsewhere',$2)",[elsewhere,{id:'elsewhere'}]);
const linked = await define(owner,'Categories',[label]);
const writeTarget = (id,rev,data) => rpc(owner,'write_collection_row($1,$2,$3,$4,$5)',[company,linked,id,rev,data]);
const category = await writeTarget(null,null,['Machinery']);
const fields = [
  {name:'Tag',type:'text'}, {name:'Site',type:'text'},
  {name:'Hours',type:'number'}, {name:'Cost',type:'currency'}, {name:'Service',type:'date'},
  {name:'Condition',type:'select',options:['Ready','Shop']},
  {name:'Job',type:'job'}, {name:'Assigned',type:'employee'}, {name:'Category',type:'collection',target:linked},
];
await assert.rejects(define(creator,'Equipment',fields,collection),/owner/);
assert.equal(await define(owner,'Equipment',fields,collection),collection);
assert.deepEqual((await catalog(owner)).collections.find(c=>c.id===collection).definitions,fields);
const padded = [...values,...Array(7).fill('')];
assert.deepEqual(await read(owner),[{id:second,revision:2,values:padded}]);
await assert.rejects(write(owner,second,1,padded),/changed/);
await assert.rejects(define(owner,'Equipment',fields,collection),/append/);
await assert.rejects(define(owner,'Equipment',[...fields.slice(1),label,{name:'Another',type:'date'}],collection),/append/);
for (const [kind,key] of [['jobs','site1'],['team','staff1']])
  await db.query('insert into public.records(company_id,collection,id,data) values ($1,$2,$3,$4)',[company,kind,key,{id:key}]);
const full = [...values,'42.5','125.50','2028-02-29','Ready','site1','staff1',category];
for (const [i,v] of [[2,'NaN'],[3,'13.421'],[4,'2027-02-29'],[5,'Other'],[6,'elsewhere'],[6,'staff1'],[7,'site1'],[8,second]])
  await assert.rejects(write(owner,second,2,full.with(i,v)));
await write(owner,second,2,full);
assert.deepEqual(await read(owner),[{id:second,revision:3,values:full}]);
await assert.rejects(writeTarget(category,1,null),/linked/);
await assert.rejects(db.query("delete from public.records where company_id=$1 and collection='jobs' and id='site1'",[company]),/foreign key/);
await connected(owner,{kind:'bar',groupBy:'job',actions:['create','edit']});
for (const bad of [{actions:['delete']},{actions:['edit','edit']},{actions:[{edit:true}]},{kind:'bar',groupBy:'employee'}])
  await assert.rejects(connected(owner,bad),/denied/);
await grant('read');
assert.ok(!JSON.stringify(await catalog(creator)).includes(linked));
const masked = [...full.slice(0,6),'','',''];
assert.deepEqual(await read(creator),[{id:second,revision:3,values:masked,restricted:[6,7,8]}]);
await assert.rejects(write(creator,second,3,full),/unavailable/);
await assert.rejects(write(creator,null,null,full),/unavailable/);
await write(creator,second,3,masked.with(0,'Lift'));
assert.deepEqual((await read(owner))[0].values,full.with(0,'Lift'));
await grant('read','jobs');
await grant('read','team');
await grant('read','custom.'+linked);
assert.deepEqual(await read(creator),await read(owner));
await write(owner,second,4,padded);
await writeTarget(category,1,null);
await db.query("delete from public.records where company_id=$1 and id='site1'",[company]);
console.log('PASS append-only schemas, typed data, verified references, restricted cells and custom controls');
await db.close();
console.log('PASS private collections, viewer access, role actions, stale edits, sharing and revocation');
