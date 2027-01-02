// Exercise the production-only client with every network request intercepted.
import { loaders } from './loaders.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const clientId = '00000000-0000-4000-8000-000000000001';
const app = 'https://app.example.test';
const gateway = 'https://ai.example.test/native/';
const bundle = await build({ alias:{"@":process.cwd()+"/src"},
  stdin: {resolveDir: process.cwd(), loader:'tsx', contents:`
    import { createRoot } from 'react-dom/client';
    import { BrowserRouter, useLocation } from 'react-router-dom';
    import { AgentProvider, AgentPage, Sessions } from './src/components/NativeAgent';
    import { MemorySettings } from './src/pages/MemorySettings';
    import { SkillSettings } from './src/pages/SkillSettings';
    import { closeNativeWorkspace } from './src/nativeWorkspace';
    import { useContext, useState } from 'react';
    import { AskAboutTask } from './src/components/TaskAgentDraft';
    import { SettingsContext } from './src/components/SettingsContext';
    function SettingsFixture() {
      const route = useLocation();
      if (route.pathname !== '/settings') return null;
      const section = route.search === '?section=connections' ? 'connections' : 'general';
      return <SettingsContext section={section} label={section}><div>Rendered {section}</div></SettingsContext>;
    }
    function Composer() {
      const ask = useContext(AskAboutTask);
      const [compact, setCompact] = useState(false);
      return <><button onClick={()=>ask({id:'sample/task',name:'Private sample title'})}>Ask about sample</button><input aria-label="Office name" /><input type="password" aria-label="Private"/><button onClick={()=>setCompact(true)}>Show sidebar</button><AgentPage compact={compact}/></>;
    }
    createRoot(document.body).render(<BrowserRouter><AgentProvider>
      {location.pathname === "/settings" && (location.search === "?section=memory" ? <MemorySettings/> : <SkillSettings/>)}
      <Sessions collapsed={false}/><SettingsFixture/><Composer/><button onClick={closeNativeWorkspace}>Logout</button>
    </AgentProvider></BrowserRouter>);`},
  resolveExtensions:['.ts','.tsx','.mjs','.js','.json'], plugins:[...loaders,{name:'fixture',setup(b) {
    // This isolated chat harness has no StoreProvider. Surface integration runs in surface-agent-test.
    b.onResolve({filter:/\/store$/},({importer}) => importer.endsWith('/components/CollectionRowEditor.tsx') || importer.endsWith('/connected-sources.ts') || importer.endsWith('/useConnectedData.ts') || importer.endsWith('/useSurfaces.ts') || importer.endsWith('/components/AgentDataView.tsx') || importer.endsWith('/components/CompositionEditor.tsx') || importer.endsWith('/components/CompositionView.tsx') || importer.endsWith('/components/useSidebarNav.ts')
      ? {path:'store',namespace:'fixture'} : undefined);
    b.onLoad({filter:/^store$/,namespace:'fixture'},()=>({contents:
      'export const useStore = () => ({ db: { team: [], jobs: [], expenses: [], invoices: [], bills: [] } });'}));
    b.onResolve({filter:/\/cloud$/},()=>({path:'cloud',namespace:'fixture'}));
    b.onLoad({filter:/^cloud$/,namespace:'fixture'},()=>({contents:`
      export const cloud={rpc:async(name)=>{if(name!=='files_access') throw Error(name); return {data:'off',error:null};},auth:{getSession:async()=>({data:{session:{user:{id:'employee',email:'test@example.org'},access_token:'example'}}})}};
      export const hasPartialRecords=()=>false, surfaceAccount=()=>null, workspaceTeam=async()=>[], companyTeam=async()=>[], signedInAccount=()=>null;
      export const currentCompany=()=> 'company';`}));
  }}], bundle:true, jsx:'automatic', write:false, define:{'import.meta.env.VITE_CONNECTIONS':'"1"','import.meta.env.DEV':'false','import.meta.env.VITE_WORKSPACE_URL':JSON.stringify('https://ai.example.test'),'import.meta.env.VITE_NATIVE_AGENT':'false'},
});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
try {
  // A direct link mounts Settings and AgentProvider together with no workspace cookie.
  const direct = await browser.newPage();
  let handoffs = 0, beforeLogin = 0, ready = false, mismatch = false;
  let personal = [{id:'weekly-summary', revision:1, enabled:false, markdown:'', proposal:'Group open tasks by job.'}];
  let profile = {revision:0,enabled:false,instructions:'',memories:[]};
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
    if (url === gateway+'api/memory') {
      assert.ok(ready);
      if (route.request().method()==='POST') {
        const next=route.request().postDataJSON();
        if (profile.revision!==next.revision) return route.fulfill({headers,status:409,json:{}});
        profile={...next,revision:next.revision+1};
      }
      return route.fulfill({headers,json:profile});
    }
    if (url === gateway+'api/skills') {
      if (!ready) beforeLogin++;
      if (route.request().method() === 'POST') {
        const skill = route.request().postDataJSON();
        assert.equal(skill.kind,'personal');
        assert.equal(skill.workflow,true);
        assert.equal(skill.enabled,true);
        assert.equal(skill.markdown,'Group open tasks by job.');
        personal = [{...skill, revision:2}];
      }
      return route.fulfill({headers,status:ready ? 200 : 403,json:{admin:true,company:[{active:true,audience:'optional',id:'create-new-job',title:'Create a New Job',workflow:true,markdown:'Check site address'},{active:true,audience:'optional',id:'notes',title:'Notes guidance'}],personal}});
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
  assert.equal(await direct.getByRole('group',{name:'Filter skills'}).count(),0);
  const jobAccess = direct.getByLabel('Create a New Job access');
  assert.equal(await jobAccess.inputValue(),'everyone');
  assert.deepEqual(await jobAccess.locator('option').allTextContents(),['Off','Only me · test','Admins only','Everyone']);
  assert.equal(await direct.getByLabel('Notes guidance access').inputValue(),'optional');
  const job = direct.locator('summary').filter({hasText:'Create a New Job'});
  assert.match(await job.innerText(),/Workflow/);
  assert.match(await direct.locator('summary').filter({hasText:'Notes guidance'}).innerText(),/Knowledge/);
  await job.click();
  await direct.getByText('Check site address').waitFor();
  await direct.getByRole('button',{name:/weekly-summary/}).click();
  await direct.getByText('Use proposal',{exact:true}).click();
  const type = direct.getByLabel('Skill type');
  assert.equal(await type.inputValue(),'knowledge');
  await type.selectOption('workflow');
  await direct.getByRole('checkbox',{name:'Enabled'}).check();
  await direct.getByText('Save skill',{exact:true}).click();
  await direct.getByRole('button',{name:/weekly-summary.*Workflow/}).waitFor({timeout:3000});
  mismatch = true;
  await openSkills();
  await direct.getByText(/Skills unavailable/).waitFor({timeout:3000});
  assert.equal(handoffs,2);
  async function openMemory() {
    ready=false;
    await direct.goto(app+'/settings?section=memory');
    await direct.addScriptTag({content:bundle.outputFiles[0].text});
  }
  await openMemory();
  await direct.getByText(/Personal memory unavailable/).waitFor({timeout:3000});
  mismatch=false;
  await direct.setViewportSize({width:390,height:844});
  await openMemory();
  const enabled = direct.getByLabel('Use personal memory');
  const preference = direct.getByLabel('Preference 1',{exact:true});
  const saveProfile = direct.getByRole('button',{name:'Save changes'});
  await enabled.check();
  await direct.getByLabel('Personal instructions').fill('Keep it short.');
  await direct.getByRole('button',{name:'Add preference'}).click();
  await preference.fill('Show exclusions first.');
  assert.equal(await preference.locator('xpath=ancestor::*[@data-agent-ui]').count(),1);
  await saveProfile.click();
  await direct.getByText('Personal memory saved.').waitFor();
  assert.deepEqual(profile,{revision:1,enabled:true,instructions:'Keep it short.',memories:['Show exclusions first.']});
  await openMemory();
  assert.equal(await preference.inputValue(),'Show exclusions first.');
  await preference.fill('Show totals first.');
  profile.revision++;
  await saveProfile.click();
  await direct.getByText(/memory changed in another tab/).waitFor();
  assert.equal(await preference.inputValue(),'Show totals first.');
  await openMemory();
  await direct.getByRole('button',{name:'Forget preference 1'}).click();
  await direct.getByLabel('Personal instructions').clear();
  await enabled.uncheck();
  await saveProfile.click();
  await direct.getByText('Personal memory saved.').waitFor();
  assert.deepEqual(profile,{revision:3,enabled:false,instructions:'',memories:[]});
  await direct.close();
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  let control, declinedSettings=false, navigated=false, fallback=false, filled=false, outages=0, denied=false;
  const entered=Promise.withResolvers(), latePoll=Promise.withResolvers();
  let shellNumber=0;
  const queue=[
    {source:'memory',tool:'remember',args:{text:'Put exclusions first.'}},
    {source:'memory',tool:'forget',args:{text:'Put exclusions first.'}},
    {source:'buildtrack',tool:'create_budget',args:{skipReason:true}},
    ...['create_budget','clone_budget','update_budget'].map(tool=>({source:'buildtrack',tool,
      args:{internalReason:'Customer requested fewer paint areas.',reportedBy:'Pat',previousBudgetId:'previous-1'},
      changes:[{label:'Paint',before:'300',after:'150'}]})),
  ];
  let commandReviewed=false, shellOpen=false, shellInput='', folder='', saved;
  const extendedUntil = Date.now() + 300000;
  let paymentReviewed=false, scopedReviewed=false, setupReviewed=false, reviewed=false, started=false, sent=false, stopped=false, logout=false, exchanges=0;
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
    if(path==='auth/me')return reply({manageCatalog:true,terminal:true});
    if(path==='api/terminal'){
      assert.equal(req.headers()['x-workspace'],'private');
      const body=req.postDataJSON();
      switch(body.action){
        case 'list': return reply({files:body.path ? saved?[{name:'example.py',directory:false,size:9}]:[] : folder?[{name:folder,directory:true,size:0}]:[]});
        case 'mkdir': folder=body.path; return reply({});
        case 'write': saved=body; return reply({});
        case 'read': return reply({data:saved.data});
        case 'start': shellOpen=true; return reply({id:String(++shellNumber)});
        case 'poll':
          if(body.id==='1'){
            await latePoll.promise;
            return reply({error:'Terminal closed.'},400);
          }
          await new Promise(done=>setTimeout(done,100));
          return reply({output:'$ '});
        case 'input': assert.equal(body.id,String(shellNumber));shellInput+=body.input;if(shellInput.endsWith('\r'))entered.resolve();return reply({});
        case 'stop': assert.equal(body.id,String(shellNumber));shellOpen=false;return reply({});
        default: throw Error(body.action);
      }
    }
    if(path==='api/reviews'||path==='api/copies')return reply([]);
    if(path==='api/admin/catalog')return reply({revision:'sample',release:{enabled:false,head:'v1',history:[]},drafts:[],skills:[],reviews:[],workflows:[]});
    if(path==='api/dropbox'){assert.deepEqual(req.postDataJSON(),{parts:[]});return reply([]);}
    if(path==='api/context')return reply({directory:{status:'live',records:[]},sessions:[]});
    if(path==='api/action'){
      const {id,reply:answer}=req.postDataJSON();
      if (req.postDataJSON().opened && ['open-settings','missing-section'].includes(id))
        return reply({expires:Date.now()+90000});
      if (req.postDataJSON().opened) {
        assert.deepEqual(req.postDataJSON(), {id:'request', opened:true});
        assert.equal(reviewed,false);
        return reply({expires:extendedUntil});
      }
      if (id===queue[0]?.tool+'-'+queue.length) {
        assert.deepEqual(req.postDataJSON(),{id,reply:queue[0].tool!=='forget'});
        queue.shift();
        return reply({});
      }
      if(id==='run'){
        assert.equal(answer,true);
        commandReviewed=true;
        return reply({});
      }
      if(id==='controls'){
        assert.equal(req.postDataJSON().scope,'chat');
        assert.ok(!answer.controls.some(row=>['Private','Approve once','Message'].includes(row.label)));
        control=answer.controls.find(row=>row.label==='Office name').id;
        return reply({});
      }
      if(id==='payment'){assert.equal(answer,false);paymentReviewed=true;return reply({});}
      if(id==='scoped'){assert.equal(answer,false);scopedReviewed=true;return reply({});}
      if(id==='setup'){assert.equal(answer,true);setupReviewed=true;return reply({});}
      if(id==='ask-settings'){
        assert.equal(answer,false);
        declinedSettings=true;
        return reply({});
      }
      if(id==='open-settings'){
        assert.deepEqual(answer,{opened:true,section:'connections'});
        assert.equal(await page.getByText('Rendered connections',{exact:true}).count(),1);
        navigated=true;
        return reply({});
      }
      if(id==='missing-section'){
        assert.deepEqual(answer,{opened:false,section:'general'});
        fallback=true;
        return reply({});
      }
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
      const actions=sent&&!reviewed?['chat','other'].map(conversation=>({id:'request',awaitingDisplay:true,conversation,source:'buildtrack',tool:'rename_and_create_job',args:{jobId:'example',currentName:'Maple Site',renameTo:'Maple Annex',address:'10 Maple Ct',newJobName:'Maple House',newJobStatus:'Estimating',customers:[{id:'sample',name:'Rita Moss'}]},expires:Date.now()+90000})):[];
      if(reviewed&&!scopedReviewed) actions.push({conversation:'chat',id:'scoped',source:'buildtrack',
        tool:'list_jobs',args:{search:'Maple'},expires:Date.now()+90000});
      if(scopedReviewed&&!paymentReviewed) actions.push({conversation:'chat',id:'payment',source:'buildtrack',
        tool:'record_payment',args:{current:{title:'Sample bill'},amount:30,method:'Check'},expires:Date.now()+90000});
      if(paymentReviewed&&!setupReviewed) actions.push({conversation:'chat',id:'setup',source:'buildtrack',tool:'create_job_with_owners',
        args:{name:'Birch Cottage',existingOwners:[{id:'internal-123',name:'Sam Park'}],newOwners:[{firstName:'Lee',lastName:'Park',email:'lee@example.test'}]},expires:Date.now()+90000});
      if(setupReviewed&&!commandReviewed) actions.push({conversation:'chat',id:'run',source:'terminal',tool:'run',args:{command:'python3 example.py'},expires:Date.now()+90000});
      else if(commandReviewed&&queue.length) actions.push({...queue[0],id:queue[0].tool+'-'+queue.length,conversation:'chat',expires:Date.now()+90000});
      else if(setupReviewed&&!filled) actions.push({conversation:'chat',id:control?'fill':'controls',automatic:true,rememberable:!control,source:'page',tool:control?'fill':'controls',args:control?{id:control,value:'North'}:{},expires:Date.now()+90000});
      if(filled&&!declinedSettings) actions.push({conversation:'chat',id:'ask-settings',automatic:false,source:'page',tool:'settings',args:{section:'appearance'},expires:Date.now()+90000});
      else if(filled&&!navigated) actions.push({conversation:'chat',id:'open-settings',automatic:true,source:'page',tool:'settings',args:{section:'connections'},expires:Date.now()+90000});
      else if(navigated&&!fallback) actions.push({conversation:'chat',id:'missing-section',automatic:false,source:'page',tool:'settings',args:{section:'missing'},expires:Date.now()+90000});
      return reply({actions,workspaceId:'private',skills:[{id:'design-actions',title:'Design Actions and Workflows',workflow:true},{id:'buildtrack-operations',title:'BuildTrack Operations'},{id:'create-new-job',title:'Create a New Job',workflow:true},{id:'personal:weekly-summary',title:'Personal · weekly-summary',workflow:true}],workflows:[{id:'example',companyRevision:4,title:'Example starter',prompt:'Hello',inputs:['Trade'],skill:'summary'}],sessions:sent?[
        {id:'old',title:'Archived estimate',external:'Example client',settled:true,messages:[],updated:3},
        {id:'pinned',title:'Weekly review',external:clientId,pinned:true,messages:[],updated:1},
        {updated:2,id:'chat',title:'Private chat',running:!stopped,messages:[{role:'user',text:'Add Avery Reed as an employee'},{role:'assistant',activity:[{tool:stopped?'create_job_with_owners':'get_budget',status:'returned'}],text:'Test reply\n\n## Scope\n\n~~~python\nprint(42)\n~~~\n\n[Open job](/jobs/example)\n\n- **Copper**\n- [Details](/jobs)\n\n|Item|Qty|\n|---|---|\n|Gutter|2|\n|Rename the [existing job](/jobs/example), keeping its history.|1|\n\n[Bad](javascript:alert(1)) ![image](https://example.invalid/pixel) <script>bad()</script>'}]}]:[]});
    }
    if(path==='auth/logout'){logout=true;return reply({});}
    assert.equal(req.headers()['x-workspace'],'private');
    if(path==='api/send'){const data=req.postDataJSON();
      assert.equal(data.surfaceEnabled,undefined);
      assert.equal(data.text,draft);
      assert.equal(JSON.parse(data.page.scope).path,'/agent');assert.equal(data.permission,'automatic');assert.equal(data.workflow,undefined);assert.equal(data.skill,'create-new-job');
      sent=true;return reply({id:'chat'});}
    if(path==='api/stop'){stopped=true;return reply({});}
    throw Error(path);
  });
  await page.goto(app+'/agent');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Connect my Codex account').click();
  await page.getByText('TEST-ONLY').waitFor();
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.getByLabel('Message',{exact:true}).waitFor();
  const messageBox = page.getByLabel('Message',{exact:true});
  const workflow = page.getByRole('combobox',{name:'Workflow',exact:true});
  await button('Workflows').click();
  await button('Design Actions and Workflows').click();
  const original = await messageBox.inputValue();
  assert.ok(original);
  await button('Ask about sample').click();
  await page.getByText(/Finish your current message/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await messageBox.inputValue(),original);
  await messageBox.fill('');
  await button('Ask about sample').click();
  assert.equal(await workflow.inputValue({timeout:2000}),'design-actions');
  await workflow.selectOption('');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'design-actions');
  assert.equal(await messageBox.inputValue(),'');
  await button('Ask about sample').click();
  await workflow.selectOption('personal:weekly-summary');
  await button('Prepare message').click();
  const taskDraft=await page.getByLabel('Message',{exact:true}).inputValue();
  assert.match(taskDraft,/tasks\?id=sample%2Ftask/);
  assert.ok(!taskDraft.includes('Private sample title'));
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'personal:weekly-summary');
  assert.equal(sent,false);
  await page.getByLabel('Message',{exact:true}).fill('Maple remodel');
  await button('Terminal and private files').click();
  await button('New folder').click();
  await page.getByLabel('Folder name').fill('Scripts');
  await button('Create folder').click();
  await button('Scripts').click();
  await page.getByText('/work/Scripts',{exact:true}).waitFor();
  await page.getByLabel('Upload private files').setInputFiles({name:'example.py',mimeType:'text/plain',buffer:Buffer.from('print(42)')});
  await button('Edit example.py').click();
  assert.equal(saved.path,'Scripts/example.py');
  await page.getByLabel('File contents').fill('print(43)');
  await button('Save file').click();
  const downloaded=page.waitForEvent('download');
  await button('Download example.py').click();
  const file=await downloaded;
  assert.equal(file.suggestedFilename(),'example.py');
  assert.equal((await import('node:fs')).readFileSync(await file.path(),'utf8'),'print(43)');
  await button('Start terminal').click();
  await page.locator('.xterm-helper-textarea').waitFor({state:'attached'});
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('pwd');
  await page.keyboard.press('Enter');
  await Promise.race([entered.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing terminal input')),5000))]);
  assert.equal(shellOpen,true);
  await button('Stop terminal').click();
  await button('Start terminal').waitFor();
  assert.equal(shellOpen,false);
  assert.equal(shellInput,'pwd\r');
  await button('Start terminal').click();
  await button('Stop terminal').waitFor();
  const delayed=page.waitForResponse(r=>r.url().endsWith('/api/terminal')&&r.status()===400);
  latePoll.resolve();
  await delayed;
  await page.waitForRequest(r=>r.url().endsWith('/api/terminal')&&r.postDataJSON()?.action==='poll');
  assert.equal(shellOpen,true);
  assert.equal(await page.getByText('Terminal closed.').count(),0);
  const closing=page.waitForResponse(r=>r.url().endsWith('/api/terminal')&&r.request().postDataJSON()?.action==='stop');
  await button('Close').click();
  await closing;
  assert.equal(shellOpen,false);
  assert.equal(sent,false);
  await button('Workflows').click();
  assert.equal(sent,false);
  await button('Create a New Job').waitFor();
  assert.equal(await button('BuildTrack Operations').count(),0);
  assert.equal(await page.getByText('Example starter',{exact:false}).count(),0);
  await button('Personal · weekly-summary').click();
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'personal:weekly-summary');
  assert.equal(sent,false);
  await page.getByLabel('Message',{exact:true}).fill('Maple remodel');
  const mode=page.getByLabel('Permissions',{exact:true});
  await mode.selectOption('read-only');
  assert.equal(await mode.inputValue(),'read-only');
  await mode.selectOption('automatic');
  await button('Show sidebar').click();
  await button('Terminal and private files').click();
  await button('Scripts').waitFor();
  await button('Close').click();
  const context = page.getByLabel('Page context', {exact:true});
  assert.equal(await context.count(),0);
  assert.equal(await button('Workflows').count(),1);
  await button('Workflows').click();
  await button('Create a New Job').click();
  assert.equal(sent,false);
  const draft = await page.getByLabel('Message',{exact:true}).inputValue();
  assert.match(draft,/Maple remodel/);
  assert.match(draft,/Create a New Job/);
  assert.equal(await context.count(),0);
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'create-new-job');
  const permissions=page.getByLabel('Permissions',{exact:true});
  assert.equal(await permissions.inputValue(),'automatic');
  await permissions.selectOption('read-only');
  await permissions.selectOption('ask');
  await permissions.selectOption('automatic');
  await button('Send').click();
  await page.getByText('Test reply').waitFor();
  assert.equal(await page.getByLabel('Skill',{exact:true}).inputValue(),'create-new-job');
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
  await page.getByText('Approval needed', {exact:true}).waitFor();
  await button('Show review').click();
  assert.ok(await review.evaluate(node => node.parentElement === document.activeElement));
  assert.equal(await review.locator('pre').isVisible(),false);
  assert.equal(await review.getByRole('link',{name:'Maple Site'}).getAttribute('href'),'/jobs/example');
  const deadline = await page.evaluate(ms=>new Date(ms).toLocaleTimeString(),extendedUntil);
  await review.getByText('Review by '+deadline+' to continue.',{exact:true}).waitFor();
  await review.getByText('Maple Annex',{exact:true}).waitFor();
  await review.getByText('Maple House',{exact:true}).waitFor();
  await review.getByText('Rita Moss',{exact:true}).waitFor();
  assert.equal(await review.getByRole('button',{name:'Decline'}).count(),1);
  assert.equal(await button('Always allow this action').count(),0);
  await button('Approve').click();
  await review.getByText('Share records with Agent?',{exact:true}).waitFor();
  assert.match(await review.innerText(),/No records will change/);
  await review.getByRole('button',{name:'Decline'}).click();
  await review.getByText(/No money will move/).waitFor();
  await review.getByText('Sample bill',{exact:true}).waitFor();
  await review.getByRole('button',{name:'Decline'}).click();
  await review.getByText('Sam Park',{exact:true}).waitFor();
  assert.match(await review.innerText(),/Lee Park/);
  assert.match(await review.innerText(),/lee@example.test/);
  assert.doesNotMatch(await review.innerText(),/internal-123/);
  assert.match(await review.locator('pre').textContent(),/internal-123/);
  await button('Approve').click();
  await page.getByText('Run this command in your private workspace?').waitFor();
  await page.getByText('python3 example.py',{exact:true}).waitFor();
  assert.equal(await button('Always allow this action').count(),0);
  assert.equal(await button('Allow for this chat').count(),0);
  await button('Approve once').click();
  await review.getByText('Remember this preference across chats?').waitFor();
  await review.getByText('Put exclusions first.',{exact:true}).waitFor();
  assert.equal(await button('Always allow this action').count(),0);
  await button('Approve once').click();
  await review.getByText('Forget this preference?').waitFor();
  await button('Decline').click();
  await review.getByText('Create without an internal note').waitFor();
  assert.doesNotMatch(await review.innerText(),/Saved in the internal log/);
  await button('Approve').click();
  for (let i=0;i<3;i++) {
    await review.getByText('Shared job context').waitFor();
    for (const value of ['Customer requested fewer paint areas.', 'Pat', 'previous-1', 'Paint'])
      await review.getByText(value,{exact:true}).waitFor();
    await button('Approve').click();
  }
  await page.getByText('Share visible control labels with Agent?').waitFor();
  await button('Allow for this chat').click();
  await page.getByText('fill Office name').waitFor();
  await button('Approve once').click();
  await page.getByText('fill Office name').waitFor({state:'hidden'});
  assert.equal(await page.getByLabel('Office name').inputValue(),'North');
  await review.getByText('appearance',{exact:true}).waitFor();
  await button('Decline').click();
  await page.waitForURL(app+'/settings?section=connections',{timeout:5000});
  assert.equal(await page.getByText('Approval needed',{exact:true}).count(),0);
  await review.getByText('missing',{exact:true}).waitFor();
  await button('Approve once').click();
  await page.getByText('Rendered general',{exact:true}).waitFor();
  await review.waitFor({state:'hidden'});
  assert.ok(fallback);
  await button('Open session settings').click();
  assert.equal(await page.getByRole('link',{name:'Personal memory'}).getAttribute('href'),'/settings?section=memory');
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
  assert.equal(await menu.getByTitle(clientId).innerText(),'MCP');
  await menu.getByLabel('Search sessions').fill(clientId);
  assert.equal(await menu.getByTitle('Weekly review').count(),1);
  assert.equal(await menu.getByTitle('Private chat').count(),0);
  await menu.getByLabel('Search sessions').clear();
  assert.equal(await composer.inputValue(),'Unsent draft');
  await menu.getByRole('button',{name:'Settled',exact:true}).click();
  assert.equal(await menu.getByText('MCP · Example client',{exact:true}).count(),1);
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
  console.log('PASS hosted sign-in, private files, terminal, command review, send, renewal, stop and logout');
} finally {await browser.close();}
