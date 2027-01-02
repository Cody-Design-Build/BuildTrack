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
await db.close();
console.log('PASS private collections, viewer access, role actions, stale edits, sharing and revocation');
