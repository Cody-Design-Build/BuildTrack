import { useEffect, useState } from 'react';
import type { Receipt } from './AgentContext';

export type Step = {outcome?: string; tool: string; status: 'pending' | 'returned' | 'error'};

const labels = new Map(Object.entries({
  read_current_page: 'Reviewing this page', read_linked_jobs: 'Checking linked jobs',
  get_budget: 'Reading the budget', update_budget: 'Updating the budget',
  add_budget_lines: 'Adding budget items', price_estimate_line: 'Calculating pricing',
  drive_create: 'Creating a Drive file or folder', drive_rename: 'Renaming a Drive item', drive_move: 'Moving a private Drive file',
  docs_append: 'Adding text to a Google Doc', docs_replace_text: 'Replacing text in a Google Doc',
  slides_add: 'Adding a slide', slides_replace_text: 'Updating presentation text', sheets_write: 'Writing spreadsheet cells',
  calendar_create_event: 'Creating a calendar event', calendar_update_event: 'Updating a calendar event',
  contacts_create: 'Creating a contact', contacts_update: 'Updating a contact',
  drive_search: 'Searching Google Drive', drive_list_folder: 'Listing Drive files', drive_metadata: 'Checking a Drive file',
  docs_read: 'Reading a Google Doc', slides_read: 'Reading a presentation', sheets_list_tabs: 'Listing sheet tabs', sheets_read: 'Reading spreadsheet cells',
  calendar_list: 'Listing calendars', calendar_events: 'Finding events', calendar_event: 'Reading an event', calendar_free_busy: 'Checking availability',
  contacts_search: 'Finding Google contacts', contacts_get: 'Reading a Google contact',
  gmail_reply: 'Preparing a reply', gmail_compose: 'Preparing email', gmail_modify_message: 'Reviewing a mailbox change',
  gmail_read_thread: 'Reading an email thread', gmail_read_draft: 'Reading a draft', gmail_list_drafts: 'Finding drafts', gmail_list_labels: 'Listing labels',
  gmail_email_proposal: 'Preparing proposal email',
  gmail_search: 'Searching email', gmail_read: 'Reading email',
  search_records: 'Searching records', list_records: 'Checking records',
  controls: 'Checking page controls', fill: 'Preparing a page edit', click: 'Using a page control',
  load_skill: 'Reading instructions', update_task: 'Updating a task', create_task: 'Creating a task',
  truss_getContact: 'Reading a Truss contact', truss_getCompany: 'Reading the Truss company',
}));
export function readable(tool: string) {
  return tool.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g,' ').replace(/^./, c=>c.toUpperCase());
}
const discovery = new Set(['list','describe','list_skills']);
export function activityLabel(step: Step) {
  return labels.get(step.tool) ?? (discovery.has(step.tool) ? 'Checking available actions' : 'Working on your request');
}
export function AgentActivity({steps, running}: {steps: Step[]; running: boolean}) {
  const visible = steps.filter(step=>!discovery.has(step.tool) || step.status==='error');
  if (!visible.length) return null;
  const latest = visible[visible.length-1];
  const failed = visible.some(s=>s.status==='error');
  return <details className="my-2 rounded-lg border px-3 py-2 text-sm text-muted-foreground">
    <summary className="cursor-pointer">{running && latest.status==='returned' && <>{activityLabel(latest)} · </>}{visible.length} {visible.length===1?'step':'steps'}{failed?' · Check errors':''}</summary>
    <ol className="mt-2 space-y-2">{visible.map((step,i)=><li key={i}>
      <span className="font-medium text-foreground">{labels.get(step.tool) ?? readable(step.tool)}</span>
      <div className="break-all text-xs">{step.tool} · {step.outcome ?? (step.status==='error'?'Tool error':step.status==='returned'?'Response received':running?'In progress':'No result')}</div>
    </li>)}</ol>
  </details>;
}

export function ChatFile({file, load, download}: {file: Receipt; load: ()=>Promise<Blob>; download: ()=>void}) {
  const [open,setOpen] = useState(false);
  const [url,setUrl] = useState('');
  const [failed,setFailed] = useState(false);
  const pdf = /\.pdf$/i.test(file.name);
  // Load only on request. Polls replace file objects but keep receipt IDs stable.
  useEffect(()=>{
    if (!open) return;
    let disposed = false, src = '';
    setFailed(false);
    setUrl('');
    void load().then(blob=>{
      if (disposed) return;
      src = URL.createObjectURL(blob.slice(0,blob.size,pdf?'application/pdf':blob.type));
      setUrl(src);
    }).catch(()=>{if(!disposed)setFailed(true)});
    return ()=>{disposed=true;if(src)URL.revokeObjectURL(src)};
  },[open,file.id]);
  return <div className="mt-2 max-w-full rounded-lg border p-2 text-sm">
    <button className="btn max-w-full break-all" onClick={download}>Download {file.name}{file.page ? ' · page ' + file.page : ''}</button>
    <button className="btn" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Close preview':'Preview'}</button>
    {open && (failed ? <p>Preview unavailable. Download to view.</p> : !url ? <p>Loading preview…</p> :
      pdf ? <iframe title={file.name} className="h-80 w-full" src={url+'#page='+(file.page??1)}/> :
      <img alt={file.name} className="max-h-80 max-w-full" src={url} onError={()=>setFailed(true)}/>)}
  </div>;
}
