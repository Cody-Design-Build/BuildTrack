import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {db,company,creator,owner,other} from './surface-fixture.mjs';
const role=randomUUID();
const q=(sql,args=[company])=>db.query(sql,args);
await q('insert into auth.sessions values ($1,$2)',[creator,creator]);
await q('update public.company_members set workspace_enabled=true where company_id=$1');
await q('insert into permissions.enforcement values ($1)');
await q("insert into permissions.roles values ($1,$2,'Finance')",[company,role]);
await q('insert into permissions.assignments values ($1,$2,$3)',[company,role,creator]);
const grant=(resource,action='read',mode='review')=>q('insert into permissions.grants values ($1,$2,$3,$4,$5)',[company,role,resource,action,mode]);
await grant('workspace.chat','use','disabled');
await grant('jobs','read_assigned');
await grant('accounts');
await grant('jobLinks');
await grant('bills','read_assigned');
await grant('payments','read_assigned');
await grant('budgets','read_assigned');
await grant('budgetLines','read_assigned');
await grant('notes','read_assigned');
await q(`insert into public.records(company_id,collection,id,data) values
($1,'jobs','j','{"id":"j","name":"Shop","total":100,"projectedCost":20}'),
($1,'accounts','a','{"id":"a","name":"Supplier","taxId":"hidden","bankAccountNumber":"hidden"}'),
($1,'bills','b','{"id":"b","jobId":"j","title":"Draft","status":"Draft","attachments":["hidden"]}'),
($1,'bills','c','{"id":"c","jobId":"j","title":"Sent","status":"Open","lines":[{"amount":12}]}'),
($1,'bills','x','{"id":"x","jobId":"k","title":"Other","status":"Draft"}'),
($1,'budgets','p','{"id":"p","jobId":"j","status":"Draft","contract":{"reviewed":true}}'),
($1,'budgetLines','l','{"id":"l","budgetId":"p","name":"Roof"}'),
($1,'notes','n','{"id":"n","body":"Test","about":[{"collection":"jobs","id":"j"}]}')`);
await q("insert into permissions.role_jobs(company_id,role_id,job_id) values ($1,$2,'j')",[company,role]);
async function call(tool,args={},tenant=company,client='',approved=true){
  await q("select set_config('test.uid',$1,false),set_config('test.session_id',$1,false),set_config('test.client_id',$2,false)",[creator,client]);
  await db.exec('set role authenticated');
  try {return (await q('select public.agent_operations($1,$2,$3,$4) result',[tenant,tool,args,approved])).rows[0].result;}
  finally {await db.exec('reset role');}
}
const read=collection=>call('list_records',{collection});
const denied=promise=>assert.rejects(promise,/denied|stale/i);
await q(`insert into public.records(company_id,collection,id,data) values
 ($1,'links','jobLinks:one','{"id":"jobLinks:one","type":"jobs.participant","from":{"collection":"jobs","id":"j"},"to":{"collection":"accounts","id":"a"},"properties":{"role":"Supplier"}}')`);
assert.equal((await read('jobLinks'))[0].label,'Supplier');
assert.equal(JSON.stringify(await read('accounts')).includes('hidden'),false);
assert.equal((await read('budgetLines'))[0].name,'Roof');
assert.equal((await call('list_records',{collection:'budgetLines',jobId:'j'}))[0].name,'Roof');
assert.deepEqual(await call('list_records',{collection:'budgetLines',jobId:'k'}),[]);
assert.equal((await call('list_records',{collection:'notes',jobId:'j'}))[0].body,'Test');
assert.equal((await read('notes'))[0].body,'Test');
assert.deepEqual(await read('jobs.financials'),[]);
await grant('jobs.financials');
assert.equal((await read('jobs.financials'))[0].total,100);
const bills=await read('bills');
assert.deepEqual(bills.map(r=>r.id),['b','c']);
assert.ok(!JSON.stringify(bills).includes('hidden'));
const edit={collection:'bills',id:'b',revision:bills[0].revision,field:'title',value:'Revised'};
assert.equal((await call('review_target',{...edit,operation:'edit_draft'},company,'',false)).title,'Draft');
await denied(call('edit_draft',edit));
await grant('bills','edit_draft');
await denied(call('edit_draft',{...edit,field:'status'}));
await denied(call('edit_draft',{...edit,id:'c',revision:bills[1].revision}));
await denied(call('edit_draft',edit,company,'',false));
await call('edit_draft',edit);
await denied(call('review_target',{...edit,operation:'edit_draft'},company,'',false));
await denied(call('edit_draft',edit));
assert.equal((await read('bills'))[0].title,'Revised');
await denied(call('list_records',{collection:'bills'},other));
await denied(call('list_records',{collection:'bills'},company,'oauth'));
await denied(read('preferences'));
const payment={collection:'bills',id:'c',revision:bills[1].revision,amount:5,balance:12,method:'Check',date:'2025-01-01',reference:'Sample-1'};
assert.equal((await call('preview_financial',{collection:'bills',id:'c',revision:payment.revision})).balance,12);
await denied(call('record_payment',payment));
await grant('payments','record');
await denied(call('record_payment',{...payment,balance:14}));
await call('record_payment',payment);
await denied(call('preview_financial',{collection:'bills',id:'c',revision:payment.revision}));
await denied(call('record_payment',payment));
const remaining={...payment,revision:(await read('bills'))[1].revision,amount:7,balance:7};
await assert.rejects(call('record_payment',remaining),/Duplicate/);
await call('record_payment',{...remaining,reference:'Sample-2'});
assert.equal((await read('bills'))[1].status,'Paid');
assert.equal((await read('payments')).length,2);
await grant('jobs','update_assigned');
await grant('jobs.financials','update');
const [job]=await read('jobs.financials');
await call('set_projected_cost',{collection:'jobs.financials',id:job.id,revision:job.revision,value:17});
assert.equal((await read('jobs.financials'))[0].projectedCost,17);
await grant('budgets','edit_draft');
const [draft]=await read('budgets');
await call('edit_draft',{collection:'budgets',id:'p',revision:draft.revision,field:'notes',value:'Sample'});
assert.equal((await q("select data from public.records where company_id=$1 and id='p'")).rows[0].data.contract.reviewed,false);
await q(`update public.records set data=data||'{"moneyRule":2,"status":"Sent"}' where company_id=$1 and id='p'`);
await q(`update public.records set data=data||'{"quantity":2,"unitCost":10,"markup":20}' where company_id=$1 and id='l'`);
const approve={collection:'budgets',id:'p',revision:(await read('budgets'))[0].revision,date:'2025-01-01',signedBy:'Sample',amount:24,contractTotal:24};
await denied(call('approve_budget',approve));
await grant('budgets','approve');
await denied(call('approve_budget',{...approve,amount:30}));
assert.equal((await call('preview_financial',{collection:'budgets',id:'p',revision:approve.revision})).contractTotal,24);
await call('approve_budget',approve);
assert.equal((await read('jobs.financials'))[0].total,24);
assert.equal((await read('budgets'))[0].status,'Approved');
await grant('invoices','read_assigned');
await grant('invoices','issue');
await q(`insert into public.records(company_id,collection,id,data) values
 ($1,'invoices','i','{"id":"i","jobId":"j","budgetIds":["p"],"progress":{"l":50},"status":"Draft"}'),
 ($1,'invoices','i2','{"id":"i2","jobId":"j","budgetIds":["p"],"progress":{"l":100},"status":"Draft"}')`);
for (const invoice of await read('invoices')) {
  const issue={collection:'invoices',id:invoice.id,revision:invoice.revision,amount:12};
  await denied(call('issue_invoice',{...issue,amount:19}));
  assert.equal((await call('preview_financial',{collection:'invoices',id:invoice.id,revision:invoice.revision})).amount,12);
  await call('issue_invoice',issue);
  await denied(call('issue_invoice',issue));
}
const issued=await read('invoices');
assert.equal(issued[1].status,'Sent');
await call('record_payment',{...payment,collection:'invoices',id:'i2',revision:issued[1].revision,amount:12});
assert.equal((await read('invoices'))[1].status,'Paid');
await denied(call('bank_register'));
await grant('banking.accounts');
await denied(call('bank_register'));
await grant('banking.transactions');
assert.deepEqual(await call('bank_register'),{authorized:true});
await q("select set_config('test.uid',$1,false)",[owner]);
const collection=(await q("select public.create_collection($1,'Equipment',array['Tag']) id")).rows[0].id;
assert.deepEqual(await call('list_collections'),[]);
for (const action of ['read','create','update']) await grant('custom.'+collection,action);
assert.equal((await call('list_collections'))[0].id,collection);
const {id}=await call('create_row',{collection,cells:['Tool']});
await call('update_row',{collection,id,revision:1,cells:['Drill']});
await assert.rejects(call('update_row',{collection,id,revision:1,cells:['Old']}),/changed/);
assert.equal((await call('list_rows',{collection}))[0].cells[0],'Drill');
await denied(call('delete_row',{collection,id,revision:2}));
await grant('custom.'+collection,'delete');
assert.deepEqual((await call('review_target',{operation:'delete_row',collection,id,revision:2},company,'',false)).before,['Drill']);
await call('delete_row',{collection,id,revision:2});
assert.deepEqual(await call('list_rows',{collection}),[]);
await q('delete from permissions.role_jobs where company_id=$1');
assert.deepEqual(await read('budgetLines'),[]);
assert.deepEqual(await read('jobLinks'),[]);
assert.deepEqual(await read('bills'),[]);
await q('delete from permissions.assignments where company_id=$1');
await denied(call('bank_register'));
await denied(read('accounts'));
await db.close();
console.log('PASS scoped financial transitions, payment replay, banking decisions, collection grants and custom rows');
