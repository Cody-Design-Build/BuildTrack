// Exercise the production-only client with every network request intercepted.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const app = 'https://app.example.test';
const gateway = 'https://ai.example.test/native/';
const bundle = await build({ alias:{"@":process.cwd()+"/src"},
  stdin: {resolveDir: process.cwd(), loader:'tsx', contents:`
    import { createRoot } from 'react-dom/client';
    import { BrowserRouter } from 'react-router-dom';
    import { AgentProvider, AgentPage, Sessions } from './src/components/NativeAgent';
    import { closeNativeWorkspace } from './src/nativeWorkspace';
    import { useState } from 'react';
    function Composer() {
      const [compact, setCompact] = useState(false);
      return <><input aria-label="Office name"/><input type="password" aria-label="Private"/><button onClick={()=>setCompact(true)}>Show sidebar</button><AgentPage compact={compact}/></>;
    }
    createRoot(document.body).render(<BrowserRouter><AgentProvider>
      <Sessions collapsed={false}/><Composer/><button onClick={closeNativeWorkspace}>Logout</button>
    </AgentProvider></BrowserRouter>);`},
  plugins:[{name:'fixture',setup(b) {
    b.onResolve({filter:/\/store$/},()=>({path:'store',namespace:'fixture'}));
    b.onLoad({filter:/^store$/,namespace:'fixture'},()=>({contents:`
      import {useState} from 'react';
      export function useStore(){
        const [db,update]=useState({people:[
          {id:'one',firstName:'Avery',lastName:'Reed',email:'one@example.invalid'},
          {id:'two',firstName:'Avery',lastName:'Reed',email:'two@example.invalid'},
          {id:'three',firstName:'Jordan',lastName:'Lee',email:'three@example.invalid'},
          {id:'four',firstName:'Dana',lastName:'Cole',isEmployee:true}
        ]});
        return {db,update};
      }`,resolveDir:process.cwd()}));
    b.onResolve({filter:/\/cloud$/},()=>({path:'cloud',namespace:'fixture'}));
    b.onLoad({filter:/^cloud$/,namespace:'fixture'},()=>({contents:`
      export const cloud={auth:{getSession:async()=>({data:{session:{user:{id:'employee',email:'test@example.org'},access_token:'example'}}})}};
      export const currentCompany=()=> 'company';`}));
  }}], bundle:true, jsx:'automatic', write:false, define:{'import.meta.env.VITE_CONNECTIONS':'"1"','import.meta.env.DEV':'false','import.meta.env.VITE_WORKSPACE_URL':JSON.stringify('https://ai.example.test'),'import.meta.env.VITE_NATIVE_AGENT':'false'},
});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  let control, filled=false;
  let reviewed=false, started=false, sent=false, stopped=false, logout=false, exchanges=0, expired=false;
  await page.route('**/*',async route=>{
    const req = route.request();
    if(req.url()===app+'/agent') return route.fulfill({contentType:'text/html',body:'<body></body>'});
    if(req.url()===app+'/api/connections'){
      assert.deepEqual(req.postDataJSON(),{action:'list',company:'company'});
      return route.fulfill({json:[{id:'sample',name:'Sample app',connected:false}]});
    }
    if(!req.url().startsWith(gateway)) return route.abort();
    const path=req.url().slice(gateway.length);
    const headers={'Access-Control-Allow-Origin':app,'Access-Control-Allow-Credentials':'true','Access-Control-Expose-Headers':'X-Employee','X-Employee':'test@example.org'};
    const reply=(json,status=200)=>route.fulfill({headers,json,status});
    assert.equal(req.headers()['x-buildtrack-user'],'employee');
    if(path==='auth/handoff'){
      assert.equal(req.headers().authorization,'Bearer example');
      assert.equal(req.headers()['x-buildtrack-company'],'company');
      exchanges++;
      return route.fulfill({headers,status:204});
    }
    assert.equal(req.headers().authorization,undefined);
    if(path==='auth/codex'){
      if(req.method()==='POST'){started=true;return reply({username:'test@example.org',pending:true,code:'TEST-ONLY'});}
      return reply({username:'test@example.org',connected:started});
    }
    if(path==='auth/me')return reply({manageCatalog:true});
    if(path==='api/reviews'||path==='api/copies')return reply([]);
    if(path==='api/admin/catalog')return reply({revision:'sample',release:{enabled:false,head:'v1',history:[]},drafts:[],skills:[],reviews:[],workflows:[]});
    if(path==='api/workflows'){
      assert.equal(req.postDataJSON().title,'Personal example');
      assert.equal(req.headers()['x-workspace'],'private');
      return reply({});
    }
    if(path==='api/dropbox'){assert.deepEqual(req.postDataJSON(),{parts:[]});return reply([]);}
    if(path==='api/context')return reply({directory:{status:'live',records:[]},sessions:[]});
    if(path==='api/action'){
      const {id,reply:answer}=req.postDataJSON();
      if(id==='controls'){
        assert.ok(!answer.controls.some(row=>['Private','Approve once','Message'].includes(row.label)));
        control=answer.controls.find(row=>row.label==='Office name').id;
        return reply({});
      }
      if(id==='fill'){filled=true;return reply({});}
      assert.deepEqual(req.postDataJSON(),{id:'request',reply:true});
      assert.ok(!reviewed);
      reviewed=true;
      return reply({});
    }
    if(path==='api'){
      if(sent&&!expired){expired=true;return reply({},401);}
      const actions=sent&&!reviewed?['chat','other'].map(conversation=>({id:'request',conversation,source:'buildtrack',tool:'set_company_details',args:{companyName:'Sample'},expires:Date.now()+90000})):[];
      if(reviewed&&!filled) actions.push({conversation:'chat',id:control?'fill':'controls',source:'page',tool:control?'fill':'controls',args:control?{id:control,value:'North'}:{},expires:Date.now()+90000});
      return reply({actions,workspaceId:'private',skills:[{id:'summary',title:'Summarize'}],workflows:[{id:'example',companyRevision:4,title:'Example starter',prompt:'Hello',inputs:['Trade'],skill:'summary'}],sessions:sent?[{id:'chat',title:'Private chat',running:!stopped,messages:[{role:'user',text:'Add Avery Reed as an employee'},{role:'assistant',text:'Test reply'}]}]:[]});
    }
    if(path==='auth/logout'){logout=true;return reply({});}
    assert.equal(req.headers()['x-workspace'],'private');
    if(path==='api/send'){const data=req.postDataJSON();
      assert.equal(data.text,'Keep this draft\n\nHello\n\nTrade: Framing');
      assert.equal(data.workflow,'example');assert.equal(data.revision,4);assert.equal(data.skill,'summary');
      assert.ok(data.submission);sent=true;return reply({id:'chat'});}
    if(path==='api/stop'){stopped=true;return reply({});}
    throw Error(path);
  });
  await page.goto(app+'/agent');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Connect my Codex account').click();
  await page.getByText('TEST-ONLY').waitFor();
  const message = page.getByLabel('Message',{exact:true});
  await message.fill('We need to add Avery and Jordan Lee as employees too');
  await message.press('Enter');
  const picker = page.getByRole('region',{name:'Employee contacts'});
  await picker.waitFor({timeout:2500});
  assert.equal(sent,false);
  assert.equal(await picker.getByRole('checkbox').count(),3);
  await picker.getByLabel(/two@example/).check();
  await picker.getByLabel(/Jordan Lee/).check();
  await picker.getByRole('button',{name:'Mark 2 as employees'}).click();
  await picker.getByText('Already an employee',{exact:true}).first().waitFor();
  assert.equal(await picker.getByRole('checkbox').count(),1);
  assert.equal(await picker.getByRole('checkbox').isChecked(),false);
  await picker.getByLabel('Search contacts').fill('Dana');
  await picker.getByLabel("Search contacts").press("Enter");
  assert.equal(sent,false);
  await picker.getByText('Dana Cole').waitFor();
  await picker.getByRole('button',{name:'Close'}).click();
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.getByLabel('Message',{exact:true}).fill('Keep this draft');
  await button('Workflows').click();
  assert.equal(sent,false);
  await button('Manage skills').click();
  await page.getByText('Company catalog · sample').waitFor();
  await button('Back').click();
  await button('Close').click();
  await button('Show sidebar').click();
  const context = page.getByLabel('Page context', {exact:true});
  await context.selectOption('off');
  assert.equal(await button('Workflows').count(),1);
  await button('Workflows').click();
  await button('Manage skills').click();
  await page.getByText('Company catalog · sample').waitFor();
  await button('Back').click();
  await button('New workflow').click();
  await page.getByLabel('title',{exact:true}).fill('Personal example');
  await page.getByLabel('prompt',{exact:true}).fill('Private example');
  await button('Save privately').click();
  await page.getByText('Saved privately.').waitFor();
  await button('Start').click();
  await page.getByLabel('Trade').fill('Framing');
  await button('Insert into new session').click();
  assert.equal(sent,false);
  assert.equal(await page.getByLabel('Message',{exact:true}).inputValue(),'Keep this draft\n\nHello\n\nTrade: Framing');
  assert.equal(await context.inputValue(),'off');
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'summary');
  await page.getByText('Send',{exact:true}).click();
  await page.getByText('Test reply').waitFor();
  await button('Approve once').click();
  await page.getByText('Share visible control labels with Agent?').waitFor();
  await button('Approve once').click();
  await page.getByText('fill Office name').waitFor();
  await button('Approve once').click();
  await page.getByText('fill Office name').waitFor({state:'hidden'});
  assert.equal(await page.getByLabel('Office name').inputValue(),'North');
  await button('My connections').click();
  await button('Connect Sample app').waitFor();
  assert.ok(reviewed);
  await button('Review employee contacts').click();
  await picker.getByText('Avery Reed').first().waitFor();
  await picker.getByRole('button',{name:'Close'}).click();
  await page.getByText('Stop',{exact:true}).click();
  await page.getByText('Stop',{exact:true}).waitFor({state:'hidden'});
  const loggedOut = page.waitForResponse(gateway+'auth/logout');
  await page.getByText('Logout').click();
  await loggedOut;
  assert.ok(stopped && logout && exchanges===2);
  assert.deepEqual(errors,[]);
  console.log('PASS hosted handoff, personal Codex flow, send, renewal, stop and logout');
} finally {await browser.close();}
