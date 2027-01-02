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

test("financial cards bind database context and never dispatch unapproved worker arguments", async () => {
  const reviews=approvals();
  const args={collection:"bills",id:"bill",revision:"25",amount:80,balance:100,
    date:"2025-01-01",method:"Check",reference:"Sample"};
  const input={conversation:"sample",tool:"record_payment",params:JSON.stringify(args)};
  let writes=0;
  const run=async (kind:string, body:object, reviewed:boolean)=>{
    if (kind==="review_target") {
      assert.equal(reviewed,false);
      return {title:"Materials",number:"B-1"};
    }
    assert.equal(kind,"record_payment");
    assert.deepEqual(body,args);
    assert.equal(reviewed,true);
    writes++;
    return {changed:true};
  };
  assert.equal(JSON.parse(await scopedAction("me",input,"read-only",reviews.ask,run)).readOnly,true);
  for (const key of ["reviewed","current","company","status"])
    await assert.rejects(scopedAction("me",{...input,params:JSON.stringify({...args,[key]:true})},"automatic",reviews.ask,run));
  for (const approve of [false,true]) {
    const result=scopedAction("me",input,"automatic",reviews.ask,run);
    await new Promise(resolve=>setImmediate(resolve));
    const [card]=reviews.list("me");
    assert.deepEqual(card.args.current,{title:"Materials",number:"B-1"});
    assert.equal(card.rememberable,false);
    assert.equal(writes,0);
    assert.ok(reviews.answer("me",card.id,approve));
    await result;
  }
  assert.equal(writes,1);
});

test("banking and custom row reads need a one-time review even in Automatic", async () => {
  const reviews=approvals();
  for (const tool of ["bank_register","list_collections","list_rows","list_records"]) {
    const input={conversation:"sample",tool,params:tool.startsWith("list_r")?'{"collection":"sample"}':'{}'};
    const result=scopedAction("me",input,"automatic",reviews.ask,async()=>assert.fail("declined"));
    const [card]=reviews.list("me");
    assert.equal(card.rememberable,false);
    reviews.answer("me",card.id,false);
    assert.equal(JSON.parse(await result).declined,true);
  }
});

test("bank register returns only display fields and rechecks before releasing the page", async () => {
  const {registerPage}=await import("./scoped-operations.ts");
  const send: typeof fetch = async (url,init)=>{
    assert.equal(url,"https://example.invalid/api/connections");
    assert.deepEqual(JSON.parse(String(init?.body)),{company:"company",action:"banking",cursor:"next"});
    assert.equal(init?.redirect,"error");
    return Response.json({access:"reader",items:[{bank:"Sample",amount:"-5",private:"hidden",id:"internal"}],next:null});
  };
  const read=(ok:boolean)=>registerPage("https://example.invalid","sample","company","next",async()=>ok,send);
  await assert.rejects(read(false),/unavailable/);
  assert.deepEqual(await read(true),{items:[{bank:"Sample",amount:"-5"}],next:null});
});

test("built-in creates and edits require a fresh card and reject arbitrary properties",async()=>{
  const reviews=approvals();
  for(const [tool,args] of [
    ["create_record",{collection:"tasks",jobId:"j",value:"Check"}],
    ["edit_record",{collection:"accounts",id:"a",revision:"1",field:"name",value:"New"}],
  ] as const){
    const input={conversation:"sample",tool,params:JSON.stringify(args)};
    const run=async(kind:string)=>{
      assert.equal(kind,"review_target");
      return {label:"Current"};
    };
    await assert.rejects(scopedAction("me",{...input,params:JSON.stringify({...args,patch:{}})},"automatic",reviews.ask,run));
    assert.equal(JSON.parse(await scopedAction("me",input,"read-only",reviews.ask,run)).readOnly,true);
    const pending=scopedAction("me",input,"automatic",reviews.ask,run);
    await new Promise(resolve=>setImmediate(resolve));
    const [card]=reviews.list("me");
    assert.equal(card.rememberable,false);
    reviews.answer("me",card.id,false);
    assert.equal(JSON.parse(await pending).declined,true);
  }
});
