import { test } from "node:test";
import assert from "node:assert/strict";
import { approvals } from "./actions.ts";
import { scopedAction } from "./scoped-records.ts";
import { identities } from "./identity.ts";

test("restricted reads wait for review and a revoked session cannot dispatch", async () => {
  const company = crypto.randomUUID(), id = crypto.randomUUID();
  const reviews = approvals();
  let active = true;
  let calls = 0;
  const cloud = identities({company, url:"https://example.invalid", key:"public"}, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/user")) return Response.json({id,email:"user@example.org",email_confirmed_at:"today"});
    if (path.endsWith("/workspace_access")) return Response.json([]);
    if (path.endsWith("/restricted_workspace_access"))
      return Response.json([{company_id:company,user_id:id,chat:active}]);
    assert.equal(path,"/rest/v1/rpc/agent_records");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sample");
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body,{company,kind:"jobs",args:{search:"Shop"},reviewed:false});
    calls++;
    return Response.json({review:true});
  });
  assert.ok(await cloud.open("sample",company));
  const result = scopedAction(id,{conversation:"example",tool:"list_jobs",params:'{"search":"Shop"}'},
    "ask",reviews.ask,(kind,args,reviewed)=>cloud.scopedRecords(id,kind,args,reviewed));
  await new Promise(resolve=>setImmediate(resolve));
  const [card] = reviews.list(id);
  assert.equal(card.rememberable,false);
  active=false;
  assert.equal(reviews.answer(id,card.id,true),true);
  await assert.rejects(result,/Access unavailable/);
  assert.equal(calls,1);
});

test("restricted edits require a fresh card even in Automatic and reject worker overrides", async () => {
  const reviews=approvals();
  const args={id:"t",jobId:"j",expectedName:"Measure",done:true};
  const input={conversation:"example",tool:"set_task_done",params:JSON.stringify(args)};
  let calls=0;
  const run=async (kind:string, body:object, reviewed:boolean)=>{
    assert.equal(kind,"tasks");
    assert.deepEqual(body,args);
    assert.equal(reviewed,true);
    calls++;
    return {id:"t",done:true};
  };
  for (const tool of ["list_jobs","set_task_done"])
    await assert.rejects(scopedAction("me",{...input,tool,params:'{"reviewed":true}'}, "automatic", reviews.ask,run));
  assert.equal(JSON.parse(await scopedAction("me",input,"read-only",reviews.ask,run)).readOnly,true);
  for (const approve of [false,true]) {
    const result=scopedAction("me",input,"automatic",reviews.ask,run);
    const [card]=reviews.list("me");
    assert.deepEqual(card.args,args);
    assert.equal(reviews.answer("other",card.id,true),false);
    assert.equal(calls,0);
    assert.ok(reviews.answer("me",card.id,approve));
    const reply=JSON.parse(await result);
    if (approve) assert.equal(reply.reviewCard,"approved");
    else assert.equal(reply.declined,true);
  }
  assert.equal(calls,1);
});
