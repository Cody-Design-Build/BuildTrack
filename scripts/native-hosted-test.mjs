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
    import { SkillSettings } from './src/pages/SkillSettings';
    import { closeNativeWorkspace } from './src/nativeWorkspace';
    import { useState } from 'react';
    function Composer() {
      const [compact, setCompact] = useState(false);
      return <><input aria-label="Office name"/><input type="password" aria-label="Private"/><button onClick={()=>setCompact(true)}>Show sidebar</button><AgentPage compact={compact}/></>;
    }
    createRoot(document.body).render(<BrowserRouter><AgentProvider>
      {location.pathname === "/settings" && <SkillSettings/>}
      <Sessions collapsed={false}/><Composer/><button onClick={closeNativeWorkspace}>Logout</button>
    </AgentProvider></BrowserRouter>);`},
  plugins:[{name:'fixture',setup(b) {
    b.onResolve({filter:/\/cloud$/},()=>({path:'cloud',namespace:'fixture'}));
    b.onLoad({filter:/^cloud$/,namespace:'fixture'},()=>({contents:`
      export const cloud={auth:{getSession:async()=>({data:{session:{user:{id:'employee',email:'test@example.org'},access_token:'example'}}})}};
      export const workspaceTeam=async()=>[], companyTeam=async()=>[], signedInAccount=()=>null;
      export const currentCompany=()=> 'company';`}));
  }}], bundle:true, jsx:'automatic', write:false, define:{'import.meta.env.VITE_CONNECTIONS':'"1"','import.meta.env.DEV':'false','import.meta.env.VITE_WORKSPACE_URL':JSON.stringify('https://ai.example.test'),'import.meta.env.VITE_NATIVE_AGENT':'false'},
});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
try {
  // A direct link mounts Settings and AgentProvider together with no workspace cookie.
  const direct = await browser.newPage();
  let handoffs = 0, beforeLogin = 0, ready = false, mismatch = false;
  await direct.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(app + '/settings')) return route.fulfill({contentType:'text/html',body:'<body></body>'});
    const headers = {'Access-Control-Allow-Origin':app,'Access-Control-Allow-Credentials':'true',
      'Access-Control-Expose-Headers':'X-Employee','X-Employee': mismatch ? 'other@example.org' : 'test@example.org'};
    if (url === gateway+'auth/handoff') {
      handoffs++;
      return route.fulfill({headers,status:204});
    }
    if (url === gateway+'auth/codex') {
      ready = true;
      return route.fulfill({headers,json:{username:'test@example.org',connected:false}});
    }
    if (url === gateway+'api/skills') {
      if (!ready) beforeLogin++;
      return route.fulfill({headers,status:ready ? 200 : 403,json:{admin:false,company:[],personal:[]}});
    }
    return route.abort();
  });
  async function openSkills() {
    ready = false;
    await direct.goto(app+'/settings?section=skills');
    await direct.addScriptTag({content:bundle.outputFiles[0].text});
    await direct.locator('text=/Personal skills|Skills unavailable/').first().waitFor({timeout:5000});
  }
  await openSkills();
  assert.equal(beforeLogin,0,'Skills must wait for the workspace sign-in');
  assert.equal(handoffs,1);
  await direct.getByText('Personal skills',{exact:true}).waitFor({timeout:3000});
  mismatch = true;
  await openSkills();
  await direct.getByText(/Skills unavailable/).waitFor({timeout:3000});
  assert.equal(handoffs,2);
  await direct.close();
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  let control, filled=false, outages=0, denied=false;
  let setupReviewed=false, reviewed=false, started=false, sent=false, stopped=false, logout=false, exchanges=0;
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
      if(exchanges===2)return reply({},503); // Temporary outage while renewing an expired session.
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
        assert.equal(req.postDataJSON().scope,'chat');
        assert.ok(!answer.controls.some(row=>['Private','Approve once','Message'].includes(row.label)));
        control=answer.controls.find(row=>row.label==='Office name').id;
        return reply({});
      }
      if(id==='setup'){assert.equal(answer,true);setupReviewed=true;return reply({});}
      if(id==='fill'){filled=true;return reply({});}
      assert.deepEqual(req.postDataJSON(),{id:'request',reply:true});
      assert.ok(!reviewed);
      reviewed=true;
      return reply({});
    }
    if(path==='api'){
      if(denied)return reply({},403);
      if(outages===3){outages--;return route.fulfill({headers,body:'{"sessions":['});}
      if(outages>0){outages--;return reply({},503);}
      if(sent&&exchanges<3)return reply({},401);
      const actions=sent&&!reviewed?['chat','other'].map(conversation=>({id:'request',conversation,source:'buildtrack',tool:'rename_and_create_job',args:{jobId:'example',currentName:'Maple Site',renameTo:'Maple Annex',address:'10 Maple Ct',newJobName:'Maple House',newJobStatus:'Estimating',customers:[{id:'sample',name:'Rita Moss'}]},expires:Date.now()+90000})):[];
      if(reviewed&&!setupReviewed) actions.push({conversation:'chat',id:'setup',source:'buildtrack',tool:'create_job_with_owners',
        args:{name:'Birch Cottage',existingOwners:[{id:'internal-123',name:'Sam Park'}],newOwners:[{firstName:'Lee',lastName:'Park',email:'lee@example.test'}]},expires:Date.now()+90000});
      if(setupReviewed&&!filled) actions.push({conversation:'chat',id:control?'fill':'controls',rememberable:!control,source:'page',tool:control?'fill':'controls',args:control?{id:control,value:'North'}:{},expires:Date.now()+90000});
      return reply({actions,workspaceId:'private',skills:[{id:'summary',title:'Summarize'}],workflows:[{id:'example',companyRevision:4,title:'Example starter',prompt:'Hello',inputs:['Trade'],skill:'summary'}],sessions:sent?[
        {id:'old',title:'Archived estimate',settled:true,messages:[],updated:3},
        {id:'pinned',title:'Weekly review',pinned:true,messages:[],updated:1},
        {updated:2,id:'chat',title:'Private chat',running:!stopped,messages:[{role:'user',text:'Add Avery Reed as an employee'},{role:'assistant',activity:[{tool:stopped?'create_job_with_owners':'get_budget',status:'returned'}],text:'Test reply\n\n## Scope\n\n~~~python\nprint(42)\n~~~\n\n[Open job](/jobs/example)\n\n- **Copper**\n- [Details](/jobs)\n\n|Item|Qty|\n|---|---|\n|Gutter|2|\n|Rename the [existing job](/jobs/example), keeping its history.|1|\n\n[Bad](javascript:alert(1)) ![image](https://example.invalid/pixel) <script>bad()</script>'}]}]:[]});
    }
    if(path==='auth/logout'){logout=true;return reply({});}
    assert.equal(req.headers()['x-workspace'],'private');
    if(path==='api/send'){const data=req.postDataJSON();
      assert.equal(data.text,'Add Avery Reed as an employee\n\nHello\n\nTrade: Framing');
      assert.equal(JSON.parse(data.page.scope).path,'/agent');assert.equal(data.permission,'automatic');assert.equal(data.workflow,'example');assert.equal(data.revision,4);assert.equal(data.skill,'summary');
      assert.ok(data.submission);sent=true;return reply({id:'chat'});}
    if(path==='api/stop'){stopped=true;return reply({});}
    throw Error(path);
  });
  await page.goto(app+'/agent');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Connect my Codex account').click();
  await page.getByText('TEST-ONLY').waitFor();
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.getByLabel('Message',{exact:true}).fill('Add Avery Reed as an employee');
  await button('Workflows').click();
  assert.equal(sent,false);
  await button('Manage skills').click();
  await page.getByText('Company catalog · sample').waitFor();
  await button('Back').click();
  await button('Close').click();
  await button('Show sidebar').click();
  const context = page.getByLabel('Page context', {exact:true});
  assert.equal(await context.count(),0);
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
  assert.equal(await page.getByLabel('Message',{exact:true}).inputValue(),'Add Avery Reed as an employee\n\nHello\n\nTrade: Framing');
  assert.equal(await context.count(),0);
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'summary');
  const permissions=page.getByLabel('Permissions',{exact:true});
  assert.equal(await permissions.inputValue(),'automatic');
  await permissions.selectOption('read-only');
  await permissions.selectOption('ask');
  await permissions.selectOption('automatic');
  await button('Send').click();
  await page.getByText('Test reply').waitFor();
  await page.getByRole('heading',{name:'Scope'}).waitFor();
  assert.equal(await page.locator('li strong').textContent(),'Copper');
  assert.equal(await page.getByRole('link',{name:'Details'}).getAttribute('href'),'/jobs');
  assert.equal(await page.getByRole('cell',{name:'Gutter'}).count(),1);
  const link = page.getByRole('cell').getByRole('link',{name:'existing job',exact:true});
  assert.equal(await link.getAttribute('href'),'/jobs/example');
  assert.equal(await link.innerText(),'existing job');
  assert.ok(!(await link.getAttribute('class')).includes('btn'));
  assert.equal(await page.locator('a[href^="javascript:"],img[src*="example.invalid"]').count(),0);
  assert.equal(await page.locator('section:has(textarea[aria-label="Message"]) button[title="Switch sessions"]').count(),1);
  assert.equal(await page.getByText('print(42)').isVisible(),false);
  assert.equal(await page.getByRole('link',{name:'Open job'}).getAttribute('href'),'/jobs/example');
  await page.locator('summary').filter({hasText:'1 step'}).click();
  await page.getByText('Reading the budget',{exact:true}).waitFor();
  const review=page.getByRole('region',{name:'Review Agent action'});
  assert.equal(await review.locator('pre').isVisible(),false);
  assert.equal(await review.getByRole('link',{name:'Maple Site'}).getAttribute('href'),'/jobs/example');
  await review.getByText('Maple Annex',{exact:true}).waitFor();
  await review.getByText('Maple House',{exact:true}).waitFor();
  await review.getByText('Rita Moss',{exact:true}).waitFor();
  assert.equal(await review.getByRole('button',{name:'Decline'}).count(),1);
  assert.equal(await button('Always allow this action').count(),0);
  await button('Approve').click();
  await review.getByText('Sam Park',{exact:true}).waitFor();
  assert.match(await review.innerText(),/Lee Park/);
  assert.match(await review.innerText(),/lee@example.test/);
  assert.doesNotMatch(await review.innerText(),/internal-123/);
  assert.match(await review.locator('pre').textContent(),/internal-123/);
  await button('Approve').click();
  await page.getByText('Share visible control labels with Agent?').waitFor();
  await button('Allow for this chat').click();
  await page.getByText('fill Office name').waitFor();
  await button('Approve once').click();
  await page.getByText('fill Office name').waitFor({state:'hidden'});
  assert.equal(await page.getByLabel('Office name').inputValue(),'North');
  await button('Open session settings').click();
  await button('My connections').click();
  await button('Connect Sample app').waitFor();
  assert.ok(reviewed);
  await page.evaluate(()=>window.addEventListener('buildtrack:jobs-created',()=>window.jobsChanged=true));
  await page.getByText('Stop',{exact:true}).click();
  await page.getByText('Stop',{exact:true}).waitFor({state:'hidden'});
  await page.waitForFunction(()=>window.jobsChanged,undefined,{timeout:2000});
  const composer=page.getByLabel('Message',{exact:true});
  await composer.fill('Unsent draft');
  const switcher=page.getByRole('button',{name:/^Switch sessions,/});
  const menu=page.getByRole('dialog',{name:'Switch sessions'});
  await button('Rename current session').click();
  await page.getByLabel('New session name').fill('Cancelled');
  await button('Cancel rename').click();
  await switcher.click();
  assert.equal(await menu.getByText('Archived estimate').count(),0);
  assert.equal(await menu.getByRole('region').getByRole('button').first().getAttribute('title'),'Weekly review');
  assert.equal(await menu.getByTitle('Rename session').count(),0);
  assert.equal(await menu.getByText('Weekly review').count(),1);
  assert.equal(await composer.inputValue(),'Unsent draft');
  await menu.getByRole('button',{name:'Settled',exact:true}).click();
  await menu.getByText('Archived estimate').click();
  assert.equal(await composer.inputValue(),'');
  await switcher.click();
  await menu.getByLabel('Search sessions').fill('Private');
  await menu.getByText('Private chat').click();
  assert.equal(await composer.inputValue(),'Unsent draft');
  await switcher.click();
  await menu.getByRole('button',{name:'New session'}).click();
  assert.equal(await composer.inputValue(),'');
  await switcher.click();
  await menu.getByText('Private chat').click();
  assert.equal(await composer.inputValue(),'Unsent draft');
  const quickNew=page.locator('section:has(textarea[aria-label="Message"]) button[title="New session"]');
  await quickNew.click();
  assert.equal(await menu.count(),0);
  assert.equal(await composer.inputValue(),'');
  assert.ok(await quickNew.isDisabled());
  await switcher.click();
  await menu.getByText('Private chat').click();
  assert.equal(await composer.inputValue(),'Unsent draft');
  outages=3;
  const reconnect=page.getByText('Reconnecting…',{exact:true});
  await reconnect.waitFor();
  assert.ok(await page.getByText('Test reply').isVisible());
  assert.equal(await composer.inputValue(),'Unsent draft');
  assert.ok(await button('Send').isDisabled());
  await reconnect.waitFor({state:'hidden'});
  assert.equal(await composer.inputValue(),'Unsent draft');
  const picker=page.waitForEvent('filechooser');
  await button('Add attachment').click();
  await (await picker).setFiles({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
  await page.getByText('Choose a nonempty JPEG, PNG, HEIC, HEIF or PDF.').waitFor();
  denied=true;
  await page.getByText(/Couldn’t load conversations/).waitFor();
  assert.equal(await page.getByText('Test reply').count(),0);
  const loggedOut = page.waitForResponse(gateway+'auth/logout');
  await page.getByText('Logout').click();
  await loggedOut;
  assert.ok(stopped && logout && exchanges===3);
  assert.deepEqual(errors,[]);
  console.log('PASS hosted handoff, personal Codex flow, send, renewal, stop and logout');
} finally {await browser.close();}
