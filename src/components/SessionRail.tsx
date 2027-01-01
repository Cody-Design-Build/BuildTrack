import type { Recipe } from './AgentWorkflows';
import { useEffect, useState } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Clock, AlarmClockOff, Ellipsis, Check, ChevronRight, CircleDashed, MessageSquare, Pencil, Pin, Plus, X, RotateCcw, Search } from 'lucide-react';
import type { Receipt } from './AgentContext';

export type Session = {
  proposal?:Recipe; workflowRun?:{title:string;revision:number;outcome:string;started:number};
  external?:string;
  unread?:boolean;
  id: string; title: string; running: boolean; error?: string;
  messages: {activity?: import('./AgentActivity').Step[];skill?:string;pageLabel?:string; role: string; text: string; files?: Receipt[]}[];
  pinned: boolean; settled: boolean; updated: number; started: number; instructions: string;
};
type Change = Partial<Pick<Session,'title'|'instructions'|'pinned'|'settled'>>;
type Save = (id: string, change: Change) => Promise<boolean>;

export function elapsed(start: number) {
  const seconds = Math.max(0,Math.floor((Date.now()-start)/1000));
  return seconds < 60 ? seconds+'s' : Math.floor(seconds/60)+'m '+seconds%60+'s';
}

const clientId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function recent(updated: number) {
  const minutes = Math.floor((Date.now() - updated) / 60000);
  if (minutes < 1) return 'Now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  return new Date(updated).toLocaleDateString(undefined, {month:'short',day:'numeric'});
}

export type SettingsSection = 'settings' | 'links' | 'attachments';

export function SessionMenu({session, busy, rename, save, open, rail=false}: {
  session?:Session; busy:boolean; rename:()=>void; save:Save; open:(section:SettingsSection)=>void; rail?:boolean;
}) {
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger disabled={busy} aria-label={rail?'Actions for '+session?.title:'Session actions'}
      title="Session actions" className={'rounded-md hover:bg-muted focus-visible:opacity-100 '+(rail?'p-1 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100':'p-2')}>
      <Ellipsis className="size-4"/>
    </DropdownMenuTrigger>
    <DropdownMenuContent style={{animation:"none"}} align="end" onCloseAutoFocus={e=>{if(document.querySelector('dialog[open]'))e.preventDefault();}}>
      {session && <DropdownMenuItem onSelect={rename}>Rename session</DropdownMenuItem>}
      <DropdownMenuItem onSelect={()=>open('settings')}>Session settings</DropdownMenuItem>
      {session && <DropdownMenuItem disabled={session.running} onSelect={()=>void save(session.id,{settled:!session.settled})}>
        {session.settled?'Reopen':'Settle'} session
      </DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function SessionRail({snoozes,openSettings,jobs, linkedNames, sessions, selected, select, busy, collapsed, save, allowRename = true, picker = false}: {
  snoozes: ReturnType<typeof import('./useSessionSnooze').useSessionSnooze>;
  openSettings?:(section:SettingsSection)=>void;
  jobs: Map<string,string[]>; linkedNames:Map<string,string>; sessions: Session[]; selected: string | null; select: (id: string|null) => void;
  busy: boolean; collapsed: boolean; save: Save; picker?: boolean; allowRename?: boolean;
}) {
  const [editing,setEditing] = useState<string|null>(null);
  const [search,setSearch] = useState('');
  const [settled,setSettled] = useState(false);
  const [showSnoozed,setShowSnoozed] = useState(true);
  const [showMcp,setShowMcp] = useState(false);
  const currentSettled = !!sessions.find(s=>s.id===selected)?.settled;
  useEffect(()=>{ if (!picker && currentSettled) setSettled(true); },[selected,currentSettled,picker]);
  const query = search.trim().toLowerCase();
  const visible = sessions.filter(s => collapsed || [s.title,s.external,linkedNames.get(s.id)].join(' ').toLowerCase().includes(query))
    .sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned) || b.updated-a.updated);
  const active:Session[] = [];
  const snoozed:Session[] = [];
  const mcp:Session[] = [];
  for (const s of visible) {
    if (s.settled) continue;
    if (!query && !collapsed && snoozes.remaining(s.id)) snoozed.push(s);
    else if (!query && !collapsed && s.external && !s.running && !s.pinned && !s.error && s.id!==selected) mcp.push(s);
    else active.push(s);
  }
  const unread = mcp.filter(s=>s.unread).length;
  const history = visible.filter(s=>s.settled);
  const showHistory = settled || !!query;

  function sessionList(rowsToShow:Session[], historyList:boolean) {
    return <>
      {rowsToShow.map(s=>{
        if (!collapsed && editing===s.id) return <RenameSession key={s.id} session={s} busy={busy} save={save} close={saved=>{setEditing(null);if(saved)setSearch('');}}/>;
        const detail = jobs.get(s.id)?.join(' · ') || (s.instructions ? 'Custom instructions' : '');
        const left = s.settled ? 0 : snoozes.remaining(s.id);
        const countdown = left > 3600000 ? Math.ceil(left/3600000)+'h' : Math.ceil(left/60000)+'m';
        const compact = !picker && (s.settled || left > 0);
        const Alarm = left ? AlarmClockOff : Clock;
        const Icon=picker && selected===s.id ? Check : s.running?CircleDashed:s.pinned?Pin:MessageSquare;
        const Action=s.settled?RotateCcw:Check;
        const actionLabel=s.settled?'Reopen':'Settle';
        return <div key={s.id} className={'group relative flex items-center rounded-md hover:bg-sidebar-accent '+(selected===s.id?'bg-sidebar-accent text-sidebar-accent-foreground':'')}>
          <button title={s.title} aria-label={collapsed?s.title:undefined} aria-description={left?'Snoozed for '+countdown:s.running?'Working '+elapsed(s.started):s.unread?'Done, unread':recent(s.updated)} aria-pressed={selected===s.id} disabled={busy} onClick={()=>select(s.id)}
            className={'flex min-w-0 flex-1 items-center gap-2 px-2 text-left '+(compact?'py-1.5 text-muted-foreground':'py-2')}>
            <Icon className={'size-3.5 shrink-0 '+(s.running && Icon===CircleDashed?'animate-spin text-primary':s.unread?'text-primary':'text-muted-foreground')}/>
            {!collapsed && <>
              <span className="min-w-0 flex-1">
                {!compact && s.external && <span title={s.external} className="block truncate text-xs text-muted-foreground">
                  {clientId.test(s.external) ? 'MCP' : 'MCP · '+s.external}
                </span>}
                <span className={'block truncate text-[13px] '+(s.unread?'font-semibold':'')}>{s.title}</span>
                {!compact && detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
              </span>
              <small aria-hidden="true" className={'shrink-0 tabular-nums '+(!picker && !s.running?'group-hover:hidden group-focus-within:hidden ':'')+(s.running||s.unread?'text-primary':'text-muted-foreground')}>
                {left ? <span className="flex items-center gap-1 text-primary"><Clock className="size-3"/>{countdown}</span> : s.running?elapsed(s.started):s.unread?'Done':recent(s.updated)}
              </small>
            </>}
          </button>
          {!collapsed && !s.running && !s.settled && !s.error && <button type="button" disabled={busy}
            title={left?'Unsnooze':'Snooze for 24 hours'} aria-label={(left?'Unsnooze ':'Snooze ')+s.title}
            className="shrink-0 rounded-md p-1.5 hover:bg-background [@media(hover:hover)]:hidden group-hover:flex group-focus-within:flex"
            onClick={()=>snoozes.snooze(s.id,!left)}>
            <Alarm className="size-3.5"/>
          </button>}
          {!picker && !collapsed && !s.running && <button type="button" disabled={busy}
            aria-label={actionLabel+' '+s.title} title={actionLabel+' thread'}
            className="flex shrink-0 items-center gap-1 rounded-md px-1 py-1.5 text-xs hover:bg-background [@media(hover:hover)]:hidden group-hover:flex group-focus-within:flex"
            onClick={()=>void save(s.id,{settled:!s.settled})}>
            <Action className="size-3"/>{actionLabel}
          </button>}
          {openSettings && !collapsed && <SessionMenu rail session={s} busy={busy} save={save}
            rename={()=>setEditing(s.id)} open={section=>{select(s.id);openSettings(section);}}/>}
          {!openSettings && allowRename && !collapsed && <button className="rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
            aria-label={'Rename '+s.title} title="Rename session" disabled={busy} onClick={()=>setEditing(s.id)}><Pencil className="size-4"/></button>}
          {picker && !collapsed && !s.running && <button type="button"
            className="shrink-0 rounded-md px-2 py-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={actionLabel+' '+s.title} title={actionLabel} disabled={busy}
            onClick={()=>void save(s.id,{settled:!s.settled})}>{actionLabel}</button>}
        </div>;
      })}
      {!collapsed && !rowsToShow.length && (historyList || (!mcp.length && !snoozed.length)) && <p className="px-2 py-1 text-xs text-muted-foreground">{query?'No matching sessions':historyList?'No settled sessions yet':'Your active sessions will appear here.'}</p>}
    </>;
  }

  return <div className="flex min-h-0 flex-1 flex-col gap-2 text-sm">
    <div className="flex shrink-0 justify-center gap-2">
      {!collapsed && <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md focus-within:bg-background px-2 py-1.5 text-muted-foreground">
        <Search className="size-4 shrink-0"/>
        <input type="search" aria-label="Search sessions" className="min-w-0 flex-1 bg-transparent text-foreground" placeholder="Search" value={search} onChange={e=>setSearch(e.target.value)}/>
      </label>}
      <button className="btn icon-only" disabled={busy} aria-label="New session" title="New session" onClick={() => {setSearch('');setSettled(false);select(null);}}>
        <Plus className="size-4"/>
      </button>
    </div>
    {picker && !collapsed && (
      <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
        {['Active','Settled'].map(label=><button key={label} aria-pressed={settled===(label==='Settled')}
          className="flex-1 rounded-md py-1 text-xs font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
          onClick={()=>setSettled(label==='Settled')}>{label}</button>)}
      </div>
    )}
    <div role="region" aria-label="Sessions" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sessionList(collapsed ? visible : picker && settled ? history : active, picker && settled)}
      </div>
      {!collapsed && !(picker && settled) && (mcp.length > 0 || snoozed.length > 0) && <div className="flex max-h-[45%] shrink-0 flex-col overflow-y-auto">
        {mcp.length > 0 && <>
          <button type="button" aria-expanded={showMcp} onClick={()=>setShowMcp(!showMcp)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-sidebar-accent">
            MCP sessions
            {unread > 0 && <span className="text-primary">{unread} unread</span>}
            <span className="ml-auto tabular-nums">{mcp.length}</span>
            <ChevronRight className={showMcp?'size-3 rotate-90':'size-3'}/>
          </button>
          {showMcp && <div className="min-h-0 overflow-y-auto">{sessionList(mcp,false)}</div>}
        </>}
        {snoozed.length > 0 && <>
          <button type="button" aria-expanded={showSnoozed} onClick={()=>setShowSnoozed(!showSnoozed)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-sidebar-accent">
            Snoozed
            <span className="ml-auto tabular-nums">{snoozed.length}</span>
            <ChevronRight className={showSnoozed?'size-3 rotate-90':'size-3'}/>
          </button>
          {showSnoozed && <div className="min-h-0 overflow-y-auto">{sessionList(snoozed,false)}</div>}
        </>}
      </div>}
      {!collapsed && !picker && <div className="flex max-h-[45%] shrink-0 flex-col pt-2">
        <button aria-label="Settled" aria-expanded={showHistory} disabled={!!query} onClick={()=>setSettled(!settled)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-sidebar-accent">
          Settled <span className="ml-auto tabular-nums">{history.length}</span>
          <ChevronRight className={showHistory?'size-3 rotate-90':'size-3'}/>
        </button>
        {showHistory && <div className="min-h-0 overflow-y-auto">{sessionList(history,true)}</div>}
      </div>}
    </div>
  </div>;
}

export function SessionSettings({session, save, draft, change}: { session?:Session; save:Save; draft:string; change:(s:string)=>void}) {
  const [saved,setSaved]=useState(false);
  return <form className="space-y-3 pb-4 text-sm" onChange={()=>setSaved(false)} onSubmit={async e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      const instructions=String(form.get('instructions')??'');
      if (!session) change(instructions);
      else if (!await save(session.id,{instructions,title:String(form.get('title')).trim(),pinned:form.has('pin')})) return;
      setSaved(true);
    }}>
      <label className="block font-semibold">Instructions for this session<textarea name="instructions" rows={4} maxLength={2000} defaultValue={session?.instructions ?? draft}
        placeholder="For example, use the homeowner’s terminology and flag open decisions." className="mt-2 font-normal w-full rounded-md border bg-background p-2"/></label>
      {session && <label className="block">Session title<input key={session.title} name="title" required maxLength={120} defaultValue={session.title} className="mt-1 w-full rounded-md border bg-background p-2"/></label>}
      <div className="flex flex-wrap items-center gap-3">
        {session && <><label><input name="pin" type="checkbox" defaultChecked={session.pinned}/> Pin</label>
          <button type="button" className="btn" disabled={session.running} onClick={()=>void save(session.id,{settled:!session.settled})}>{session.settled?'Reopen':'Settle'}</button></>}
        <button className="btn primary ml-auto">Save settings</button>
      </div>
      {saved && <p role="status" className="text-xs text-muted-foreground">Settings saved</p>}
    </form>;
}

export function RenameSession({session:s,busy,save,close}:{session:Session;busy:boolean;save:Save;close:(saved:boolean)=>void}) {
  return <form className="flex min-w-0 flex-1 items-center gap-1 p-1" onSubmit={async e=>{
      e.preventDefault();
      const title=String(new FormData(e.currentTarget).get('title')).trim();
      if (title && await save(s.id,{title})) close(true);
    }}>
      <input autoFocus name="title" aria-label="New session name" required pattern=".*\S.*" maxLength={120} defaultValue={s.title}
        className="min-w-0 flex-1 rounded-md border bg-background p-1" onFocus={e=>e.target.select()}
        onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close(false);}}}/>
      <button disabled={busy} aria-label="Save name" className="p-1"><Check className="size-4"/></button>
      <button type="button" aria-label="Cancel rename" className="p-1" onClick={()=>close(false)}><X className="size-4"/></button>
    </form>;
}
