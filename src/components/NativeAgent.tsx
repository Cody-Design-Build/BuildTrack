import { useConnectedData } from '../useConnectedData';
import { viewQuestion, ViewQuestion } from './ViewQuestion';
import { viewCatalog } from '../viewCatalog';
import { useSurfaceDestinations } from './SurfaceDestinations';
import { useSessionSnooze } from './useSessionSnooze';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';
import { quickSearch, quickTaskStatus, quickView } from '../agent-view';
import { AgentTabLabels, AgentTabBody, OpenAgentTab, useAgentTabs } from './AgentTabs';
import { CollectionProposal, parseCollectionProposal } from './CollectionProposal';
import { AgentViewSuggestion } from './AgentViewSuggestion';
import { AgentActivity, ChatFile, activityLabel, readable } from './AgentActivity';
import { useActiveView } from '../useActiveView';
import { useSurfaceAccess } from '../useSurfaceAccess';
import { ActionReview, automaticSettings, type Action } from './ActionReview';
import { Connections } from '../pages/Connections';
import { TaskAgentDraft } from './TaskAgentDraft';
import { AgentWorkflows, type Library, type SkillOption } from './AgentWorkflows';
import type {ToolRequest} from '../nativeWorkspace';
import { PageChat, currentPage, type ViewSearch, type Evidence } from './PageEvidence';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import { RightSidebar } from './SidebarResize';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './ui/popover';
import { AgentReply } from './AgentReply';
import { Pencil, MessageSquare, ChevronDown, Plus, ArrowUp, Settings, PanelRight, Maximize2, Minimize2, X } from 'lucide-react';
import { AgentTerminal } from './AgentTerminal';
import { TeamDropbox } from './TeamDropbox';
import { appendFiles, Attachments, JobContext, encodeFile, type ContextAction, type Receipt, type Upload } from './AgentContext';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { SessionMenu, type SettingsSection, RenameSession, elapsed, SessionRail, SessionSettings, type Session } from './SessionRail';
import { cloud, currentCompany } from '../cloud';
import { hostedAgent, hostedRequest, WorkspaceError } from '../nativeWorkspace';

export const offlineAgent = import.meta.env.DEV && import.meta.env.VITE_NATIVE_AGENT === true && !cloud;
export const nativeAgent = offlineAgent || hostedAgent;
type Account = { key: string; username: string };

async function request(path: ContextAction | 'auth/login' | 'auth/logout' | 'api' | 'api/send' | 'api/stop', account?: Account, body: object = {}, workspace = '') {
  if (hostedAgent) {
    if (!account || path === 'auth/login') throw Error();
    const response = await hostedRequest(path, account.key, path === 'api' || path === 'api/context' ? undefined : body, workspace);
    if (path.startsWith('api') && response.headers.get('X-Employee') !== account.username) throw Error();
    if (path === 'api') return response.text();
    return path === 'api/file' || (path === 'api/dropbox' && 'file' in body) ? response.blob() : response.json();
  }
  const response = await fetch('/__agent/' + path, {
    method: 'POST', headers: { Authorization: account?.key ?? '', 'Content-Type': 'application/json', 'X-Workspace': workspace },
    body: JSON.stringify(body), signal: AbortSignal.timeout(100000),
  });
  if (!response.ok || (path.startsWith('api') && response.headers.get('X-Employee') !== account?.username)) throw Error();
  if (path === 'api') return response.text();
  return path === 'api/file' || (path === 'api/dropbox' && 'file' in body) ? response.blob() : response.json();
}

function transient(error: unknown) {
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError') ||
    (error instanceof WorkspaceError && (error.status === 429 || error.status === 408 || error.status >= 500));
}

function useWorkspace(account: Account | undefined, active:boolean) {
  const { enabled: surfaceEnabled } = useSurfaceAccess();
  const view = useActiveView();
  const destinations = useSurfaceDestinations();
  const {catalog:connected,canDesignCollections} = useConnectedData();
  const identity = useContext(Identity)!;

  const [panel,setPanel]=useState(false);
  const [views,showViews]=useState(false);
  const conversationSurface = view.entry?.versions[0].layout === 'conversation' ? view.entry : undefined;
  const inAgent = useLocation().pathname === '/agent';
  useLayoutEffect(() => {
    if (inAgent && conversationSurface) showViews(true);
  }, [inAgent, conversationSurface?.id]);
  const [section,setSection]=useState<SettingsSection>('settings');
  function openSettings(target:SettingsSection) { setSection(target); setPanel(true); }
  function show(open:boolean) { if(open) openSettings('settings'); else setPanel(false); }

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const positions = useRef(new Map<string, {index:number; offset:number}>());
  const [snapshot, setSnapshot] = useState<Library & {actions?:Action[];rules?:{conversation:string;source:string;tool:string}[];workspaceId: string; sessions: Session[]}>();
  const [selected, select] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string,string>>({});
  const [choices,setChoices]=useState<Record<string,string>>({});
  const skill=choices[selected??'new']||'';
  function choose(value:string){setChoices(old=>({...old,[selected??'new']:value}))}
  const [uploads, setUploads] = useState<Record<string, Upload[]>>({});
  const [instructions,setInstructions]=useState('');
  const [jobs,setJobs]=useState(new Map<string,string[]>());
  const [linkedNames,setNames]=useState(new Map<string,string>());
  function reportJobs(labels:Map<string,string[]>,names:Map<string,string>){setJobs(labels);setNames(names)}
  const [draftLinks, setLinks] = useState<string[]>([]);
  const files = uploads[selected ?? 'new'] ?? [];
  function attach(next: Upload[]) { setUploads(old => ({ ...old, [selected ?? 'new']: next })); }
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const sessions = snapshot?.sessions ?? [];
  const snoozes = useSessionSnooze(snapshot?.workspaceId,sessions);
  const current = sessions.find(s => s.id === selected);
  const runningSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (current && runningSession.current === current.id && !current.running) {
      window.dispatchEvent(new Event('buildtrack:agent-finished'));
      const turn = current.messages.slice(current.messages.map(m => m.role).lastIndexOf('user') + 1);
      if (turn.some(m => m.activity?.some(step => step.status === 'returned' &&
        ['create_job', 'create_job_with_owners', 'rename_and_create_job'].includes(step.tool))))
        window.dispatchEvent(new Event('buildtrack:jobs-created'));
    }
    runningSession.current = current?.running ? current.id : undefined;
  }, [current?.id, current?.running]);
  const storageKey=hostedAgent&&account&&snapshot?'bt-agent:'+account.key+':'+snapshot.workspaceId:null;
  const [reconnecting,setReconnecting]=useState(false);
  const [permissions,setPermissions]=useState<Record<string,string>>({});
  const permissionKey=storageKey && storageKey+':permission';
  function permissionForWorkspace() {
    if (!permissionKey) return 'ask';
    try { return permissions[permissionKey] ?? localStorage.getItem(permissionKey) ?? 'automatic'; }
    catch { return permissions[permissionKey] ?? 'ask'; }
  }
  const permission=permissionForWorkspace();
  function changePermission(value:string) {
    if (!permissionKey) return;
    setPermissions(old=>({...old,[permissionKey]:value}));
    try { localStorage.setItem(permissionKey,value); } catch { /* Keep in memory. */ }
  }
  const restored=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(!storageKey||storageKey===restored.current)return;
    restored.current=storageKey;
    try {
      const saved=JSON.parse(sessionStorage.getItem(storageKey)||'{}');
      if(saved.drafts && typeof saved.drafts==='object' && Object.values(saved.drafts).every(v=>typeof v==='string'))setDrafts(saved.drafts);
      const id=location.pathname==='/agent' && location.hash.slice(1) || saved.selected;
      if(sessions.some(s=>s.id===id))select(id);
    } catch {}
  },[storageKey]);
  useEffect(()=>{
    if(!storageKey)return;
    try{sessionStorage.setItem(storageKey,JSON.stringify({drafts,selected}))}catch{}
  },[storageKey,drafts,selected]);
  useEffect(()=>{
    if(!active||!current?.unread||current.running||document.hidden||!hostedAgent)return;
    void context('api/update',{id:current.id,unread:false}).catch(()=>{});
  },[active,current]);
  const draft = drafts[selected ?? 'new'] ?? '';
  function edit(value: string) { setDrafts(old => ({ ...old, [selected ?? 'new']: value })); }
  useEffect(() => {
    if (!account) {
      if (hostedAgent) { setSnapshot(undefined); setReconnecting(false); }
      return;
    }
    if (!active && (!hostedAgent || snapshot)) return;
    let stopped = false;
    let failures = 0;
    let timer: number;
    // Keep renewal and the follow-up read inside the same retry boundary.
    async function readConversations() {
      try {
        return await request('api', account);
      } catch (e) {
        if (stopped || !cloud || !account || !(e instanceof WorkspaceError) || e.status !== 401) throw e;
        const { data: { session } } = await cloud.auth.getSession();
        if (stopped || session?.user.id !== account.key) throw e;
        await hostedRequest('auth/handoff', account.key, undefined, '', session.access_token);
        if (stopped) return;
        return request('api', account);
      }
    }
    let idleResponse: string | undefined;
    async function poll() {
      try {
        const raw: string = await readConversations();
        if (stopped) return;
        // Skip parsing and broadcasting identical idle conversations to the whole sidebar.
        if (raw === idleResponse) {
          timer = window.setTimeout(poll, 2500);
          return;
        }
        const data = JSON.parse(raw);
        if (!data.workspaceId || (snapshot && snapshot.workspaceId !== data.workspaceId)) throw Error();
        failures = 0;
        setReconnecting(false);
        setSnapshot(data);
        setError(old => old.startsWith('Couldn’t load conversations') ? '' : old);
        const running = data.sessions.some((s: Session) => s.running);
        idleResponse = running ? undefined : raw;
        if (active) timer = window.setTimeout(poll, running ? 450 : 2500);
      } catch (e) {
        if (stopped) return;
        idleResponse = undefined;
        // A truncated JSON response can recover on the next read. Bound retries for invalid data.
        const retryable = transient(e) ? active || failures < 2 : e instanceof SyntaxError && failures < 2;
        if (hostedAgent && retryable) {
          if (++failures >= 3) setReconnecting(true);
          timer = window.setTimeout(poll, Math.min(5000, failures * 600));
          return;
        }
        if (hostedAgent && account && e instanceof WorkspaceError && e.status === 403) {
          try {
            const response = await hostedRequest('auth/codex', account.key);
            const status: Device = await response.json();
            if (!stopped && status.username === account.username && status.connected === false) {
              identity.reconnect();
              return;
            }
          } catch { /* Show the access error below. */ }
        }
        if (!stopped) {
          setReconnecting(false);
          setSnapshot(undefined);
          setError('Couldn’t load conversations. Check your connection or access.');
        }
      }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, account, revision]);
  async function send(page?:Evidence, started?:(id:string)=>void) {
    if (!account || !snapshot || reconnecting || busy || (!draft.trim() && !files.length) || current?.running) return;
    setSending(true);
    setBusy(true);
    setError('');
    try {
      const encoded = await Promise.all(files.map(encodeFile));
      if (!mounted.current) return;
      const result = await request('api/send', account, {
        id: selected, text: draft.trim() || 'Review the attached material and flag any uncertainties.',
        skill:skill||undefined,
        ...(surfaceEnabled || page?.label === 'Agent workspace' ? {
          design: viewCatalog(destinations, surfaceEnabled, page?.label === 'Agent workspace', permission === 'read-only', connected, canDesignCollections && !current?.external),
        } : {}),
        permission, files: encoded, page, ...(surfaceEnabled ? { surfaceEnabled } : {}),
        ...(surfaceEnabled && view.entry ? { activeView: { id: view.entry.id, page: view.page } } : {}),
        ...(!selected && instructions ? {instructions} : {}),
        ...(!selected && draftLinks.length ? {links: draftLinks} : {}),
      }, snapshot.workspaceId);
      attach([]);
      if (!selected) {
        const workflow = snapshot.skills?.some(item => item.id === skill && item.workflow);
        setChoices(old => ({ ...old, new: '', ...(workflow ? { [result.id]: skill } : {}) }));
      }
      if (!selected) {setLinks([]);setInstructions('');}
      edit('');
      if (!selected) started?.(result.id);
      select(result.id);
    } catch (e) { setError(e instanceof WorkspaceError && e.status === 400 ?
      'Message rejected. Check file formats, PDF pages and linked records.' : 'Delivery uncertain. Check the conversation before retrying.'); }
    finally { setSending(false); setBusy(false); refresh(n => n + 1); }
  }
  async function stop() {
    if (!account || !snapshot || !current?.running || busy) return;
    setBusy(true);
    try { await request('api/stop', account, {id: current.id}, snapshot.workspaceId); }
    catch { setError('Could not confirm that the reply stopped.'); }
    finally { setBusy(false); refresh(n => n + 1); }
  }
  async function context(path: ContextAction, body?: object) {
    if (!snapshot || !account) throw Error();
    return request(path, account, body, snapshot.workspaceId);
  }
  async function download(file: Receipt) {
    try {
      const blob = await context('api/file', {id: selected, file: file.id});
      if (!mounted.current || !(blob instanceof Blob)) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch { setError('Could not download this file.'); }
  }
  async function save(id:string, change:Partial<Pick<Session,'title'|'pinned'|'settled'|'instructions'>>) {
    if (busy) return false;
    setBusy(true);
    try {
      await context('api/update',{id,...change});
      setSnapshot(old=>old && {...old,sessions:old.sessions.map(s=>s.id===id?{...s,...change}:s)});
      refresh(n=>n+1);
      return true;
    } catch { setError('Could not save session settings. Try again.'); return false; }
    finally { setBusy(false); }
  }
  const tool:ToolRequest=async(path,body)=>{
    if(!account || !snapshot) throw Error('Sign in again.');
    const res=await hostedRequest(path,account.key,body,snapshot.workspaceId);
    if(res.headers.get('X-Employee')!==account.username)throw Error('Account changed.');
    return res.json();
  };
  function start(item: SkillOption){
    const prompt = `Start the “${item.title}” workflow. Ask me for any missing details.`;
    const existing = drafts.new ?? '';
    const next = existing.includes(prompt) ? existing : [existing,prompt].filter(Boolean).join('\n\n');
    if(next.length>32000){setError('Shorten the new session draft first.');return}
    setChoices(old=>({...old,new:item.id}));
    setDrafts(old=>({...old,new:next}));
    select(null);
  }
  async function forget() {
    try {
      await tool('api/action',{forget:true});
      setSnapshot(old=>old && {...old,rules:[]});
    } catch { setError('Could not clear permissions. Reconnect and try again.'); }
  }
  return { canDesignCollections, conversationSurface, snoozes, positions, forget, permission, changePermission, reconnecting, tool, snapshot, start, skill, choose, jobs, linkedNames, reportJobs, panel, show, section, openSettings, views, showViews, save, instructions, setInstructions, revision, files, attach, draftLinks, setLinks, context, download, stop, sessions, selected, select, current, draft, edit, busy, sending, send, error, ready: !!snapshot, retry: () => refresh(n => n + 1) };
}

const Workspace = createContext<ReturnType<typeof useWorkspace> | null>(null);
type Device = { connected: boolean; username: string; pending?: boolean; code?: string; error?: boolean };
/** Open an unsent suggestion without overwriting an existing conversation draft. */
export function useNewViewDraft() {
  const workspace = useContext(Workspace);
  const chat = useContext(PageChat);
  if (!workspace || !chat || workspace.busy || workspace.draft || workspace.current?.running || workspace.files.length) return;
  return (target?: { name: string; id: string; page?: string } | {native:string;route:string}) => {
    if(target && 'native' in target){
      workspace.edit(`Create a new personal surface with one view based on the built-in ${target.native} (${target.route}). Keep the company page unchanged. I want to `);
      chat.show();
      return;
    }
    if(target?.page){
      workspace.edit(`Modify only view ${JSON.stringify(target.name)} (page ${target.page}) in my personal surface ${target.id}. Keep all other pages unchanged. I want to `);
      chat.show();
      return;
    }
    workspace.edit(target ? `Edit my private surface ${JSON.stringify(target.name)} (ID ${target.id}). Keep the other views unchanged. I want to ` : 'Help me design a surface or view. I want to ');
    chat.show();
  };
}

const Identity = createContext<{reconnect: () => void; device?: Device;account?: Account; change: (name?: string) => void; pending: boolean; failed: boolean} | null>(null);

// The workspace cookie is ready even when the member hasn't connected Codex yet.
export function useWorkspaceStartup() {
  const identity = useContext(Identity);
  if (identity?.failed) return 'failed';
  return identity?.device ? 'ready' : 'pending';
}

export function AgentProvider({children}: {children: ReactNode}) {
  const [account, setAccount] = useState<Account>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [device, setDevice] = useState<Device>();
  const [connect, setConnect] = useState(false);
  const [attempt, retry] = useState(0);
  const full = useLocation().pathname === '/agent';
  const [open,setOpen]=useState(false);
  const [epoch,reset]=useState(0);
  const [searches] = useState(() => new Set<ViewSearch>());
  const [evidence,publish]=useState<Evidence>();
  const active=full || open;
  useEffect(() => {
    if (!hostedAgent || !cloud || account) return;
    const auth = cloud.auth;
    let cancelled = false;
    let failures = 0;
    let timer: number;
    async function open() {
      setPending(true);
      setFailed(false);
      try {
        const { data: { session } } = await auth.getSession();
        if (cancelled) return;
        if (!session) throw Error();
        const id = session.user.id;
        if (!connect) await hostedRequest('auth/handoff', id, undefined, '', session.access_token);
        async function check(start: boolean) {
          if (cancelled) return;
          const response = await hostedRequest('auth/codex', id, start ? {} : undefined);
          const status: Device = await response.json();
          if (cancelled) return;
          if (!status.username || status.username.toLowerCase() !== session?.user.email?.toLowerCase()) throw Error();
          setDevice(status);
          setPending(false);
          if (status.connected) setAccount({key: id, username: status.username});
          else if (status.pending) timer = window.setTimeout(() => void check(false).catch(fail), 2500);
        }
        await check(connect);
      } catch (error) { fail(error); }
    }
    function fail(error: unknown) {
      if (!cancelled && !connect && transient(error) && failures++ < 2) {
        timer = window.setTimeout(open, failures * 600);
        return;
      }
      if (!cancelled) { setDevice(undefined); setFailed(true); setPending(false); }
    }
    void open();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [account, attempt, connect]);
  async function change(username?: string) {
    if(account) reset(n=>n+1);
    if (hostedAgent) {
      setAccount(undefined);
      setDevice(undefined);
      setConnect(username === 'connect');
      retry(n => n + 1);
      return;
    }
    setPending(true);
    setFailed(false);
    setAccount(undefined);
    try {
      if (account) await request('auth/logout', account);
      if (username) setAccount({ username, key: (await request('auth/login', undefined, {username})).key });
    } catch { setFailed(true); }
    finally { setPending(false); }
  }
  return <Identity.Provider value={{account, change, pending, failed, device, reconnect: () => { setAccount(undefined); setDevice(undefined); setConnect(false); }}}>
    <PageChat.Provider value={{searches,open:open && !full,show:()=>setOpen(true),toggle:()=>setOpen(v=>!v),publish}}>
      <Employee key={epoch} active={active} account={account}>
        <EvidenceContext.Provider value={evidence}>{children}</EvidenceContext.Provider>
      </Employee>
    </PageChat.Provider>
  </Identity.Provider>;
}
const EvidenceContext=createContext<Evidence|undefined>(undefined);
function Employee({account, children, active}: {active:boolean;account?: Account; children: ReactNode}) {
  const w = useWorkspace(account,active);
  return <Workspace.Provider value={w}>
    <TaskAgentDraft ready={w.ready} skills={w.snapshot?.skills} activeSkill={w.skill}
      blocked={!!(w.busy || w.current?.running || w.draft || w.files.length || w.draftLinks.length)}
      draft={(text,skill)=>{
        w.choose(skill);
        w.edit(text);
        w.showViews(false);
      }}>
      {children}
    </TaskAgentDraft>
  </Workspace.Provider>;
}

export function Sessions({collapsed}: {collapsed: boolean}) {
  const workspace=useContext(Workspace)!;
  return <SessionRail {...workspace} collapsed={collapsed}/>;
}

export const AgentHeader = createContext<ReactNode>(null);

function SessionPicker({onOpen}:{onOpen?:()=>void}) {
  const w=useContext(Workspace)!;
  const [switching,setSwitching]=useState(false);
  const [editing,setEditing]=useState<string>();
  const session=w.current;
  const inline=onOpen && session;
  useEffect(()=>setEditing(undefined),[w.selected]);
  if (inline && editing===session.id) return <RenameSession session={session} busy={w.busy} save={w.save} close={()=>setEditing(undefined)}/>;
  return (
    <Popover open={switching} onOpenChange={open=>{
      if (open) onOpen?.();
      setSwitching(open);
    }}>
      <PopoverAnchor asChild>
        <div className={onOpen ? "flex items-center gap-1 border-b border-[var(--surface-border)] p-1" : "flex min-w-0"}>
          {inline && <button type="button" title={session.title} aria-label="Rename current session" disabled={w.busy}
            className="min-h-9 flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-[var(--row-pad-y)] text-left text-sm font-medium hover:bg-muted"
            onClick={()=>{onOpen();setEditing(session.id);}}>
            <span className="line-clamp-2 min-w-0 flex-1 break-words">{session.title}</span>
            {session.settled && <small className="text-muted-foreground">Settled</small>}
            <Pencil aria-hidden="true" className="size-4 shrink-0 text-muted-foreground"/>
          </button>}
          {inline && <span aria-hidden="true" className="h-6 shrink-0 border-l border-[var(--surface-border)]"/>}
          <PopoverTrigger asChild>
            <button type="button" disabled={w.busy} title="Switch sessions"
              aria-label={'Switch sessions, '+(session?.title || 'New session')}
              className={'flex items-center gap-2 rounded-md hover:bg-muted data-[state=open]:bg-muted '+(inline?'size-9 shrink-0 justify-center':'w-full min-w-0 px-2 py-[var(--row-pad-y)] font-medium')}>
              {!inline && <>
                {!onOpen && <MessageSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden="true"/>}
                <span className="truncate">{session?.title || 'New session'}</span>
                {session?.settled && <span>· Settled</span>}
              </>}
              <ChevronDown className="size-4 shrink-0 ml-auto only:mr-auto"/>
            </button>
          </PopoverTrigger>
          {onOpen && <button type="button" title="New session" aria-label="New session" disabled={w.busy || !session}
            className="grid size-9 shrink-0 place-items-center rounded-md hover:bg-muted disabled:opacity-40"
            onClick={()=>{onOpen();w.select(null);}}>
            <Plus className="size-4" aria-hidden="true"/>
          </button>}
        </div>
      </PopoverAnchor>
      <PopoverContent data-agent-ui aria-label="Switch sessions" align="start" side="bottom" sideOffset={0} collisionPadding={0}
        style={onOpen ? undefined : {width:"min(22rem, 94vw)"}} className="flex h-[min(22rem,55dvh)] max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] flex-col rounded-t-none border-t-0 p-2">
        <SessionRail {...w} openSettings={undefined} picker allowRename={!onOpen} collapsed={false} select={id=>{
          w.select(id);
          setSwitching(false);
        }}/>
      </PopoverContent>
    </Popover>
  );
}

export function AgentTitle({collapsed}:{collapsed:boolean}) {
  const w=useContext(Workspace)!;
  const [editing,setEditing]=useState<string>();
  useEffect(()=>setEditing(undefined),[w.selected,collapsed]);
  if (!w.ready) return null;
  const session=w.current;
  if (session && editing===session.id) return <RenameSession session={session} save={w.save} busy={w.busy} close={()=>setEditing(undefined)}/>;
  return <div className="flex min-w-0 flex-1 items-center gap-1">
    <span className="hidden text-sm text-muted-foreground sm:inline">Agent /</span>
    {session ? <button type="button" className="flex min-w-0 items-center gap-2 rounded-md px-2 py-[var(--row-pad-y)] text-sm hover:bg-muted" disabled={w.busy}
      aria-label="Rename current session" onClick={()=>setEditing(session.id)}>
      <span className="truncate">{session.title}</span>
      {session.settled && <small className="text-muted-foreground">Settled</small>}
      <Pencil className="size-4 shrink-0 text-muted-foreground"/>
    </button> : <span className="truncate px-2 text-sm">New session</span>}
    <SessionMenu session={session} busy={w.busy} save={w.save} open={w.openSettings} rename={()=>setEditing(session?.id)}/>
  </div>;
}

export function AgentToolbar() {
  const {account} = useContext(Identity)!;
  const w = useContext(Workspace)!;
  const {ready, views, showViews}=w;
  if (!account || !ready) return null;
  return <>
    <button aria-label="Open views" hidden={views} title="Open views" aria-controls="agent-views"
      className="rounded-md p-2 hover:bg-muted" onClick={()=>showViews(true)}><PanelRight className="size-[18px]"/></button></>;
}

export function PageAssistant() {
  const chat=useContext(PageChat);
  const { pathname } = useLocation();
  const [expanded, expand] = useState(false);
  if(!chat?.open)return null;
  if (expanded && pathname === '/settings') return <div className="fixed inset-0 z-[51] flex flex-col bg-background" data-agent-ui>
    <button className="btn self-start" onClick={() => expand(false)}>Return to Settings</button>
    <AgentPage settingsWorkspace />
  </div>;
  return <RightSidebar flush id="page-agent" label="Page Agent">
    <AgentPage compact expandSettings={() => expand(true)}/>
  </RightSidebar>;
}

export function AgentPage({compact=false, settingsWorkspace=false, expandSettings}:{compact?:boolean; settingsWorkspace?:boolean; expandSettings?:()=>void}={}) {
  const header=useContext(AgentHeader);
  const evidence=useContext(EvidenceContext);
  const searches = useContext(PageChat)?.searches;
  const { pathname } = useLocation();

  const [view,setView]=useState<string>(compact ? 'Files' : 'Session settings');
  const {account, change, pending, failed, device} = useContext(Identity)!;
  const w = useContext(Workspace)!;
  const {panel,show}=w;
  const full = !compact && !settingsWorkspace;
  const tabs = useAgentTabs(full && account && w.snapshot ? JSON.stringify([currentCompany(),offlineAgent ? account.username : account.key,w.snapshot.workspaceId]) : '',w.selected, full ? w.conversationSurface : undefined);
  const [expanded,setExpanded]=useState(false);
  useLayoutEffect(() => setExpanded(false), [w.conversationSurface?.id]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const tabRef = useRef(tabs);
  tabRef.current=tabs;
  const replaceable = w.views && !tabs.editing && (tabs.selected?.kind==='data' || tabs.selected?.kind==='composition');
  const latest=useRef(w);
  latest.current=w;
  const ready=account && w.ready;
  const validPages = w.files.every(({page})=>page===undefined || (Number.isInteger(page) && page>=1 && page<=9999));
  const settingsOpen = view==='Session settings' && (compact || panel);
  const last = w.current?.messages.slice(-1)[0];
  const allowProposal = w.canDesignCollections && w.permission !== 'read-only' && !w.current?.external;
  // Typing in the composer doesn't change the transcript.
  const messages = useMemo(() => w.current?.messages.map((m,i) => {
    const proposal = allowProposal && last===m && !w.current?.running && m.role==='assistant' && parseCollectionProposal(m.text);
    const question = m.role === 'assistant' && viewQuestion(m.text);
    return <div data-chat-row key={(w.selected??"")+":"+i} className={m.role === 'user' ? 'max-w-[85%] self-end whitespace-pre-wrap rounded-xl bg-muted p-[var(--pad-card)] break-words' : 'min-w-0'}>{m.skill&&<small className="block">{m.skill}</small>}
          {m.activity && <AgentActivity steps={m.activity} running={!!w.current?.running && last===m}/>}
          {proposal ? <CollectionProposal proposal={proposal} open={full ? view=>{
            tabRef.current.openSuggestion(view);
            latest.current.showViews(true);
          } : undefined}/> : question ? <ViewQuestion value={question} choose={last===m && !w.current?.running ? answer => {
            const current = latest.current;
            const draft = [current.draft, answer].filter(Boolean).join(' ');
            if (!current.busy && draft.length <= 32000) current.edit(draft);
            composer.current?.focus();
          } : undefined}/> : m.role==='assistant' ? full ? <AgentViewSuggestion text={m.text}
            open={view=>{tabRef.current.openSuggestion(view);latest.current.showViews(true);}}
            replace={replaceable ? view=>{tabRef.current.openSuggestion(view,true);latest.current.showViews(true);} : undefined}/>
            : <AgentReply text={m.text}/> : m.text}
          {m.role==='assistant'&&m.text&&!w.current?.running&&<ResponseActions text={m.text}/>}
          {m.files?.map(file =>
          <ChatFile key={file.id} file={file} load={()=>latest.current.context('api/file',{id:w.selected,file:file.id})} download={()=>void latest.current.download(file)}/>)}</div>}), [w.current, w.selected, full, replaceable, allowProposal]);
  const currentStep = last?.activity?.find(step=>step.status==='pending');
  const reviewCard = useRef<HTMLDivElement>(null);
  const reviewing = w.snapshot?.actions?.some(action=>action.conversation===w.selected && !automaticSettings(action));
  const history = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  useLayoutEffect(() => {
    const node = history.current;
    const id = w.selected;
    const positions = w.positions.current;
    const saved = id && positions.get(id);
    followLatest.current = !saved;
    const rows = () => node?.querySelectorAll<HTMLElement>('[data-chat-row]');
    if (saved && node) {
      const row = rows()?.[saved.index];
      if (row) node.scrollTop += row.getBoundingClientRect().top-node.getBoundingClientRect().top-saved.offset;
    }
    return ()=>{
      if (!node || !id) return;
      if (followLatest.current) {positions.delete(id);return}
      const top=node.getBoundingClientRect().top;
      rows()?.forEach((row,index)=>{
        const rect=row.getBoundingClientRect();
        if(rect.top<=top+10 && rect.bottom>=top-10)positions.set(id,{index,offset:rect.top-top});
      });
    };
  }, [w.selected,compact,ready]);
  useLayoutEffect(() => {
    const node = history.current;
    if (!node) return;
    const follow = () => {
      if (followLatest.current) node.scrollTop = node.scrollHeight;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [compact, ready, w.selected, w.current?.messages.length]);
  const [connections, setConnections] = useState<{message: typeof last; open: boolean}>();
  const showConnections = connections && connections.message?.text === last?.text ? connections.open :
    last?.role === 'assistant' && last.text.includes('/settings?section=connections');
  const fileInput=useRef<HTMLInputElement>(null);
  const attachmentSection=useRef<HTMLFieldSetElement>(null);
  function revealAttachments() {
    setView('Session settings');
    if (!compact) w.openSettings('attachments');
    requestAnimationFrame(()=>attachmentSection.current?.scrollIntoView({block:'nearest'}));
  }
  const dialog=useRef<HTMLDialogElement>(null);
  const [chips,setChips]=useState<HTMLDivElement|null>(null);
  useLayoutEffect(()=>{
    const node=dialog.current;
    if(!node) return;
    if(!panel){node.close();return;}
    if(!node.open) node.showModal();
    const selector = {
      links: '[data-links] button',
      attachments: '[data-attachments]',
      settings: 'button',
    }[w.section];
    const target=node.querySelector<HTMLElement>(selector);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'center'});
    if(w.section==='settings')node.scrollTop=0;
  },[full,ready,panel,w.section,w.selected]);
  const permissionSelector = hostedAgent && <select aria-label="Permissions" title="Permission mode for this workspace in this browser"
    className={full ? "max-w-full rounded-md bg-transparent px-1 py-2 text-xs hover:bg-muted" : "mt-1 block w-full rounded-md border bg-background p-2"}
    disabled={w.busy || w.current?.running} value={w.permission} onChange={e=>w.changePermission(e.target.value)}>
    <option value="automatic">Automatic</option><option value="ask">Ask first</option><option value="read-only">Read only</option>
  </select>;
  const settings = <div className="divide-y text-sm">
    <div className="space-y-3 py-3">
      {compact && (pathname === '/settings'
        ? <button className="block underline" onClick={expandSettings}>Open full workspace</button>
        : <Link className="block underline" to="/agent">Open full workspace</Link>)}
      {hostedAgent && !full && <label className="block font-medium">Permissions
        {permissionSelector}
      </label>}
      {hostedAgent && <p className="text-xs text-muted-foreground">{w.permission==='automatic'
        ? 'Routine job edits, Google files, guest-free events and Gmail drafts save immediately. Sending and sensitive changes require approval.'
        : w.permission==='ask' ? 'Review every change before it is applied.' : 'Agent can read records and suggest changes only.'}</p>}
      {hostedAgent && !settingsWorkspace && <Link className="block underline" to="/settings?section=memory">Personal memory</Link>}
      {!!w.snapshot?.rules?.length && <details className="text-sm">
        <summary className="cursor-pointer">Remembered permissions ({w.snapshot.rules.length})</summary>
        {w.snapshot.rules.map(rule=><p key={JSON.stringify(rule)}>{readable(rule.tool)} · {rule.conversation ? (w.sessions.find(s=>s.id===rule.conversation)?.title || 'One chat') : 'All chats'}</p>)}
        <button className="btn" onClick={()=>void w.forget()}>Forget all permissions</button>
      </details>}
      {!!w.snapshot?.skills?.length && <span className="block font-medium">Skill</span>}
        {!!w.snapshot?.skills?.length && <select aria-label="Skill" disabled={w.busy} className="w-full bg-background text-sm" value={w.skill} onChange={e=>w.choose(e.target.value)}>
          <option value="">{w.snapshot.skillDiscovery?'Choose automatically':'No skill'}</option>
          {w.snapshot.skills.map(skill=><option key={skill.id} value={skill.id}>{skill.title}</option>)}
        </select>}
        {ready && hostedAgent && import.meta.env.VITE_CONNECTIONS==='1' && <button type="button" className="btn" onClick={()=>{setConnections({message:last,open:!showConnections});if(compact)setView('Files');else if(full) show(false);}}>{showConnections ? 'Hide connections' : 'My connections'}</button>}
    </div>
      <SessionSettings key={w.selected ?? 'new'} session={w.current} draft={w.instructions} change={w.setInstructions} save={w.save}/>
    <fieldset data-links disabled={w.busy} className="min-w-0 space-y-3 py-4">
      <h3 className="font-semibold">Linked records</h3>
      <p className="text-xs text-muted-foreground">Link up to 20 records for this session. Changes apply immediately.</p>
          <JobContext expandLinks={full && panel && w.section==='links'} chips={full && !panel?chips:null} busy={w.busy} showLinks={full?()=>w.openSettings('links'):undefined} reportJobs={w.reportJobs} key={(w.selected ?? 'new') + '-' + w.revision} id={w.selected} draftLinks={w.draftLinks} change={w.setLinks}
            load={() => w.context('api/context')}
            save={links => w.context('api/update', {id: w.selected, links})}
            brief={async id => (await w.context('api/brief', {id})).text}
            insert={text => w.edit([w.draft, text].filter(Boolean).join('\n\n'))}/>
    </fieldset>
    <fieldset data-attachments tabIndex={-1} ref={attachmentSection} disabled={w.busy} className="min-w-0 space-y-3 py-4">
      <h3 className="flex items-center justify-between font-semibold">Attachments <span className="text-xs font-normal text-muted-foreground">{w.files.length} / 3</span></h3>
      <p className="text-xs text-muted-foreground">Sent with your next message. Choose images or PDFs, up to 12 MiB total.</p>
      <Attachments reveal={revealAttachments} inputRef={fileInput} key={'files-' + w.selected} files={w.files} change={w.attach}/>
      {!validPages && <p role="alert">Enter a PDF page from 1 to 9999.</p>}
    </fieldset>
  </div>;
  const canSend = ready && validPages && (w.draft.trim() || w.files.length) && w.draft.length <= 32000 && !w.busy && !w.reconnecting && !w.current?.running;
  const chat = <section className={"mx-auto flex min-w-0 w-full flex-col "+(compact?(ready?"h-full gap-[var(--row-pad-y)]":"h-full overflow-auto gap-5 p-3"):"min-h-0 flex-1 overflow-auto gap-[var(--row-pad-y)] "+(ready?"":"p-6 max-w-3xl"))}>
    <h1 className="sr-only">Agent</h1>
    {hostedAgent && !account && (failed || (!pending && device)) ? <>
      {failed ? <><p role="alert">Couldn’t open Agent. Check your access or try again.</p>
        <button className="btn" onClick={() => change()}>Retry</button></> :
        !device ? null :
        <><p>Connect your own Codex account for {device.username}.</p>
          {device.error && <p role="alert">Connection failed. Check device code login in ChatGPT security settings.</p>}
          {device.pending ? device.code ? <>
            <p>Enter this code only if you requested it here.</p><strong>{device.code}</strong>
            <a className="btn primary" target="_blank" rel="noreferrer" href="https://auth.openai.com/codex/device">Continue at OpenAI</a>
          </> : <p>Requesting a code…</p> :
          <button className="btn primary" onClick={() => change('connect')}>Connect my Codex account</button>}
        </>}
    </> : !hostedAgent && !account ? <>
      <p>Choose a test employee. Replies are scripted and sessions last until the preview server stops.</p>
      {['field','office'].map(name => <button key={name} disabled={pending} className="btn" onClick={() => change(name)}>Open {name}</button>)}
      {failed && <p role="alert">Couldn’t change accounts. Try again.</p>}
    </> : !w.ready && w.error ? <><p role="alert">{w.error}</p><button className="btn" onClick={w.retry}>Retry</button></> : <>

        {compact && ready && <div className="w-full min-w-0 shrink-0 bg-card">
          <SessionPicker onOpen={()=>setView('Files')}/>
        </div>}
      <div ref={history} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3"
        onScroll={e=>{
          const node=e.currentTarget;
          followLatest.current=node.scrollHeight-node.scrollTop-node.clientHeight < 32;
        }}>
      <div className={'flex min-h-full flex-col gap-[var(--section-gap)] '+(compact?'':'mx-auto max-w-[calc(48rem-1.5rem)] py-[var(--pad-card)]')}>
      <div className="flex flex-1 flex-col gap-[var(--section-gap)]">
        {!w.selected && <h2 className="my-auto text-center text-xl">Start a conversation</h2>}
        {messages}
        {ready && w.current?.running && w.snapshot?.actions?.filter(a=>a.conversation===w.selected).map(action=>
          <div key={action.id} ref={reviewCard} tabIndex={-1}>
            <ActionReview owner={account.key} action={action} request={w.tool}/>
          </div>)}
        {hostedAgent && import.meta.env.VITE_CONNECTIONS==='1' && ready && showConnections &&
          <div data-agent-ui><Connections inline /></div>}
        {w.sending && <p role="status">Sending…</p>}
        {w.current?.running && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><span className="size-2 rounded-full bg-primary motion-safe:animate-pulse"/>{reviewing?'Waiting for your review':currentStep?activityLabel(currentStep):'Working'} · {elapsed(w.current.started)} {hostedAgent && <button className="btn" disabled={w.busy} onClick={() => void w.stop()}>Stop</button>}</p>}
        {(w.error || w.current?.error) && <p role="alert">{w.error || w.current?.error}</p>}
      </div>

      </div>
      </div>
      <div className={compact ? 'relative mx-3 mb-3 shrink-0' : 'relative mx-auto w-full max-w-3xl shrink-0 px-3 pb-[var(--pad-card)]'}
        onKeyDown={e=>{if (compact && e.key==='Escape') setView('Files');}}>
        {compact && ready && <div id="page-session-settings" className="absolute inset-x-0 bottom-full z-10 mb-1 max-h-[min(55dvh,calc(100dvh-18rem))] overflow-auto rounded-lg border border-[var(--surface-border)] bg-popover p-3 shadow-[var(--shadow)]" hidden={!settingsOpen}>{settings}</div>}
      {ready && reviewing && w.current?.running && <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-primary bg-card px-3 py-2 text-sm">
        <strong>Approval needed</strong>
        <button type="button" className="btn btn-sm underline" onClick={() => {
          reviewCard.current?.focus({preventScroll:true});
          reviewCard.current?.scrollIntoView({block:'start'});
        }}>Show review</button>
      </div>}
      {full && <div ref={setChips}/>}
      <form className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-card text-card-foreground p-[var(--row-pad-y)] shadow-[var(--card-shadow)] focus-within:border-ring" onSubmit={e => {
        e.preventDefault();
        if (!canSend) return;
        const data = full && w.views && tabs.selected?.kind === 'data' ? tabs.selected.view : null;
        const target = searches?.size === 1 && (compact || (full && w.views && (tabs.selected?.kind === 'dashboard' || tabs.selected?.kind === 'composition')))
          ? [...searches][0] : undefined;
        if (!w.files.length && !w.skill && !w.draftLinks.length) {
          const next = data && quickView(data, w.draft);
          const search = quickSearch(w.draft);
          const status = quickTaskStatus(w.draft);
          if (next) {
            tabs.open({kind:'data',view:next}, true);
            return w.edit('');
          }
          if (target && search !== undefined) {
            target.apply(search);
            return w.edit('');
          }
          if (target?.taskStatus && status) {
            target.taskStatus(status);
            if (status === 'all') target.apply('');
            return w.edit('');
          }
        }
        if (compact) setView('Files');
        followLatest.current = true;
        const composition = full && w.views ? tabs.composedView : undefined;
        const display = JSON.stringify({path:'/agent',view:composition ?? data});
        const page = full ? {
          label:'Agent workspace', rows:[],
          scope:display.length <= 6000 ? display : JSON.stringify({path:'/agent',viewOmitted:true}),
        } : currentPage(pathname, evidence);
        if (target?.value && target.value.length <= 160) {
          const scope = JSON.stringify({...JSON.parse(page.scope), search: target.value});
          if (scope.length <= 6000 && JSON.stringify({...page, scope}).length <= 600000) page.scope = scope;
        }
        void w.send(page, full ? tabs.started : undefined);
      }}>
        {w.reconnecting && <small className="w-full text-muted-foreground" role="status">Reconnecting…</small>}
        {w.draft.length > 32000 && <span role="alert" className="w-full pr-10">Shorten this draft to 32,000 characters before sending.</span>}
        {!validPages && <span role="alert" className="w-full pr-10">Check PDF pages in session settings.</span>}
        <textarea ref={composer} rows={1} maxLength={32000} className="min-w-0 w-full resize-none field-sizing-content min-h-[calc(2lh+1rem)] max-h-[min(10lh,30dvh)] overflow-y-auto overscroll-contain bg-transparent p-2 outline-none" aria-label="Message" placeholder="Message Agent" disabled={w.busy} value={w.draft} onChange={e => w.edit(e.target.value)}
          onKeyDown={e=>{
            if(window.matchMedia('(max-width: 740px)').matches || e.key!=='Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode===229) return;
            e.preventDefault();
            if(canSend && !e.repeat) e.currentTarget.form?.requestSubmit();
          }}/>
        {full && ready && <DropdownMenu modal={false}>
          <DropdownMenuTrigger aria-label="Add to message" title="Add to message" disabled={w.busy} className="rounded-md p-2 hover:bg-muted"><Plus className="size-4"/></DropdownMenuTrigger>
          <DropdownMenuContent style={{animation:"none"}} align="start" side="top">
            <DropdownMenuItem onSelect={()=>fileInput.current?.click()}>Attach files</DropdownMenuItem>
            <DropdownMenuItem onSelect={()=>w.openSettings('links')}>Link records</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
        {!full && ready && <button type="button" aria-label="Add attachment"  title="Add attachment" disabled={w.busy}
          className="grid size-[var(--control-h-sm)] place-items-center rounded-md hover:bg-muted" onClick={()=>fileInput.current?.click()}><Plus className="size-4"/></button>}
        {!full && ready && <button type="button" title="Session settings" aria-label="Open session settings"
          aria-controls={compact ? "page-session-settings" : "session-sidebar"} aria-expanded={settingsOpen}
          className="grid size-[var(--control-h-sm)] place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={()=>{setView(compact && settingsOpen ? 'Files' : 'Session settings');if(!compact) show(!settingsOpen);}}><Settings className="size-4"/></button>}
        {ready && hostedAgent && w.snapshot && <AgentTerminal key={account.key + ':' + w.snapshot.workspaceId} request={w.tool}/>}
        {ready && hostedAgent && w.snapshot && <AgentWorkflows key={account.key} busy={w.busy} skills={w.snapshot.skills} start={w.start}/>}
        {full && ready && permissionSelector}
        {!!w.files.length && <button type="button" className="text-xs text-muted-foreground underline" onClick={revealAttachments}>{w.files.length} file{w.files.length===1?'':'s'} attached</button>}
        <button type="submit" aria-label="Send" title="Send" className="ml-auto grid size-[var(--control-h-sm)] place-items-center rounded-md bg-primary text-primary-foreground disabled:opacity-40" disabled={!canSend}><ArrowUp className="size-4"/></button>
      </form>
      </div>
    </>}
  </section>;
  const sessionSettings = account && <>
    {settings}
    {offlineAgent && <button className="btn" onClick={() => change()}>{account.username} · Sign out</button>}
      {hostedAgent && <p className="break-all text-xs text-muted-foreground">Codex · {account.username}</p>}
      {hostedAgent && <button className="btn" disabled={w.busy||!!w.current?.running} onClick={()=>{if(confirm('Reconnect your personal Codex account? Unsent attachments will need to be added again.'))change('connect')}}>Reconnect Codex</button>}
  </>;
  const fileBrowser = <>
    {w.current?.messages.some(m=>m.files?.length) && <section className="space-y-2">
      <h3 className="text-sm font-semibold">Sent in this session</h3>
      {w.current.messages.flatMap(m=>m.files ?? []).map(file=>
        <button className="btn block max-w-full truncate" key={file.id} onClick={()=>void w.download(file)}>
          {file.name}{file.page ? ' · page '+file.page : ''}
        </button>)}
    </section>}
    <TeamDropbox key={'dropbox-' + w.selected} load={w.context} busy={w.busy} add={file=>{
      const current=latest.current;
      if(current.selected!==w.selected || current.busy) throw Error();
      current.attach(appendFiles(current.files,[file]));
      setView('Session settings');
      w.openSettings('attachments');
    }}/>
  </>;
  const filesTab = tabs.tabs.find(t=>t.content.kind==='files');
  function askForView() {
    if (!w.draft) w.edit('Create a view in this Agent workspace showing ');
    w.showViews(false);
    requestAnimationFrame(()=>composer.current?.focus());
  }
  const wide = full && w.views && expanded;
  const workspace = full && ready && <RightSidebar fullHeight flush workspace expanded={wide} id="agent-views" hidden={!w.views} label="Views">
  <Tabs value={tabs.active} className="h-full min-w-0 gap-0" onValueChange={tabs.focus}>
    <div className="flex h-14 shrink-0 items-center gap-1 border-b px-2">
      <TabsList id="agent-tabs" variant="line" onWheel={event=>{
        const strip=event.currentTarget;
        if (!event.deltaX && strip.scrollWidth>strip.clientWidth) strip.scrollLeft+=event.deltaY;
      }} aria-label="Agent views" className="h-full min-w-0 shrink justify-start overflow-x-auto overflow-y-hidden rounded-none p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <AgentTabLabels workspace={tabs}/>
      </TabsList>
      <OpenAgentTab workspace={tabs} ask={askForView}/>
      <button className="ml-auto hidden rounded-md p-2 hover:bg-muted lg:block" aria-label={wide?'Restore split':'Expand views'}
        title={wide?'Restore split':'Expand views'} onClick={()=>setExpanded(!expanded)}>{wide?<Minimize2 className="size-4"/>:<Maximize2 className="size-4"/>}</button>
      <button className="max-lg:ml-auto rounded-md bg-muted p-2" aria-label="Hide views" title="Hide views" onClick={()=>{setExpanded(false);w.showViews(false);}}><PanelRight className="size-[18px]"/></button>
    </div>
    {tabs.failed && <p role="alert">Browser storage unavailable. Changes may not persist.</p>}
    <div className="flex min-h-0 flex-1 overflow-auto">
      {w.views && !tabs.selected && <OpenAgentTab inline workspace={tabs} ask={askForView}/>}
      {tabs.selected && tabs.selected.kind!=='files' && <div className="min-w-0 flex-1 overflow-auto p-3"><AgentTabBody workspace={tabs}/></div>}
      {filesTab && <TabsContent forceMount value={filesTab.id} className="min-w-0 space-y-3 overflow-auto p-3 data-[state=inactive]:hidden">

        {fileBrowser}
      </TabsContent>}
    </div>
  </Tabs></RightSidebar>;
  return <div data-agent-ui className={compact ? 'flex h-full min-w-0' : 'flex min-w-0 h-[calc(100dvh-var(--tabs-h))] sm:h-dvh'}>
  <div className={'flex min-h-0 min-w-0 flex-1 flex-col '+(wide?'lg:hidden':'')}>
  {!compact && header}
  {chat}
  </div>
  {workspace}
  {full && ready && <dialog closedby="any" ref={dialog} id="session-sidebar" aria-labelledby="session-heading" onCancel={()=>show(false)} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();show(false);}}}
    className="m-auto max-h-[85dvh] w-[min(34rem,94vw)] overflow-auto rounded-xl border bg-background px-5 pb-5 text-foreground shadow-xl backdrop:bg-black/40">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-background py-3">
      <h2 id="session-heading" className="min-w-0 truncate font-semibold">Session settings · {w.current?.title || 'New session'}</h2>
      <button type="button" aria-label="Close settings" title="Close settings" className="shrink-0 rounded-md p-2 hover:bg-muted" onClick={()=>show(false)}><X className="size-5"/></button>
    </div>
    {sessionSettings}
  </dialog>}
  {settingsWorkspace && ready && <RightSidebar fullHeight id="session-sidebar" hidden={!panel} label="Session settings">
    <div className="flex items-center justify-between">
      <h2 className="font-semibold">Session settings</h2>
      <button type="button" aria-label="Close settings" title="Close settings" className="shrink-0 rounded-md p-2 hover:bg-muted" onClick={()=>show(false)}><X className="size-5"/></button>
    </div>
    <Tabs value={view} onValueChange={setView}>
      <TabsList aria-label="Sidebar view" className="w-full">
        <TabsTrigger value="Files">Files</TabsTrigger>
        <TabsTrigger value="Session settings">Context</TabsTrigger>
      </TabsList>
      <TabsContent forceMount value="Session settings" className="data-[state=inactive]:hidden">{sessionSettings}</TabsContent>
      <TabsContent value="Files">{fileBrowser}</TabsContent>
    </Tabs>
  </RightSidebar>}
  </div>;
}

function ResponseActions({text}:{text:string}){
  return <span className="mt-2 flex gap-3 text-xs text-muted-foreground">
    <button onClick={()=>{
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
      a.download='Agent response.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    }}>Download response</button>
    <button onClick={()=>{
      const copy=document.createElement('pre');
      copy.className='agent-print';copy.textContent=text;
      document.body.append(copy);
      try{window.print()}finally{copy.remove()}
    }}>Print response</button>
  </span>
}
