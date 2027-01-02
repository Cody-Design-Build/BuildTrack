import { openAgentSettings } from './SettingsContext';
import { SidebarReview } from './SidebarReview';
import { jobHref } from '../urls';
import { readable } from './AgentActivity';
import { PageChat } from './PageEvidence';
import { useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ToolRequest } from '../nativeWorkspace';

export type Action = { awaitingDisplay?: boolean; changes?: {label:string; before:string; after:string}[]; automatic?: boolean; rememberable?: boolean; preapproved?: boolean; id: string; conversation: string; source: string; tool: string; args: Record<string, unknown>; expires: number };
type Target = { draft?: string; path?: string; owner: string; href?: string; conversation: string; expires: number; node: HTMLElement; page: string; label: string };
const targets = new Map<string, Target>();

function label(node: HTMLElement) {
  if (!node.isConnected || node.closest('[data-agent-ui], [hidden], [inert], [aria-hidden=true], [aria-disabled=true]') ||
    node.matches(':disabled, input[type=password], input[type=file], input[type=hidden], [autocomplete*=password], [autocomplete=one-time-code]') ||
    !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !node.getClientRects().length) return '';
  const control = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement;
  const text = node.getAttribute('aria-label') || node.title || (control ?
    node.labels?.[0]?.innerText || node.getAttribute('placeholder') : node.innerText);
  return text?.trim().replace(/\s+/g, ' ').slice(0, 80) || '';
}

function controls(action: Action, owner: string) {
  const offset = Number(action.args.offset) || 0;
  let index = 0;
  targets.clear();
  const result = [];
  const selector = 'button, a[href], summary, input, select, textarea, [role=button], [role=switch], [role=tab], [role=option]';
  for (const node of document.querySelectorAll<HTMLElement>(selector)) {
    const text = label(node);
    if (!text) continue;
    if (index++ < offset) continue;
    const id = crypto.randomUUID();
    const row = { id, label: text, type: node.getAttribute('type') || node.tagName.toLowerCase() };
    if (new TextEncoder().encode(JSON.stringify([...result, row])).length > 7200) return { controls: result, nextOffset: index - 1 };
    targets.set(id, { draft: node instanceof HTMLTextAreaElement ? node.value : undefined,
      path: node.dataset.templateSource, owner, href: node.getAttribute("href") ?? undefined, conversation: action.conversation, expires: Date.now() + 180000, node, page: location.href, label: text });
    result.push(row);
  }
  return { controls: result };
}

function valid(target: Target | undefined): target is Target {
  return !!target && target.path === target.node.dataset.templateSource &&
    (!(target.node instanceof HTMLTextAreaElement) || target.draft === target.node.value) &&
    target.expires > Date.now() && target.page === location.href && target.href === (target.node.getAttribute("href") ?? undefined) && label(target.node) === target.label;
}

function apply(target: Target, action: Action) {
  if (!valid(target)) throw Error();
  const node = target.node;
  if (action.tool === 'click') {
    if (node instanceof HTMLAnchorElement && node.origin !== location.origin) throw Error();
    node.click();
    return;
  }
  if (action.tool !== 'fill' || typeof action.args.value !== 'string' ||
    !(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) ||
    node.matches('[readonly],input[type=checkbox],input[type=radio]')) throw Error();
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set;
  if (!setter) throw Error();
  let value = action.args.value;
  if (action.args.find !== undefined) {
    const find = action.args.find;
    if (!target.path || typeof find !== 'string' || !find || node.value.split(find).length !== 2) throw Error();
    value = node.value.replace(find, () => value);
  }
  setter.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
}

function Fields({value, depth=0}: {value: unknown; depth?:number}) {
  if (value === null) return <>Clear value</>;
  if (typeof value !== 'object') return <span className="whitespace-pre-wrap">{value === '' ? 'Empty text' : String(value)}</span>;
  if (depth>=8) return <strong>Nested values — review technical details before approving</strong>;
  if (Array.isArray(value)) return <ol className="list-decimal space-y-2 pl-5">{value.length ? value.map((v,i)=><li key={i}><Fields value={v} depth={depth+1}/></li>) : 'Empty list'}</ol>;
  return <dl>{Object.entries(value).map(([key,v])=><div key={key} className="border-t py-1">
    <dt className="text-xs font-medium text-muted-foreground">{key==='find'?'Replace':key==='value'?'New value':readable(key)}</dt>
    <dd className="pl-2"><Fields value={v} depth={depth+1}/></dd>
  </div>)}</dl>;
}

function budgetContext(action: Action) {
  if (action.source !== 'buildtrack' || !['create_budget', 'clone_budget', 'update_budget'].includes(action.tool)) return;
  if (action.args.skipReason === true) return {skipReason: true};
  const entries = ['internalReason', 'reportedBy', 'previousBudgetId']
    .filter(key => Object.prototype.hasOwnProperty.call(action.args, key))
    .map(key => [key, action.args[key]]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function reviewFields(action: Action, needsTarget: boolean, jobId?: string, linkedName?: string, context?: object) {
  const fields = { ...action.args };
  if (action.source === 'provider' && fields.action === action.tool && fields.requested) {
    // Workspace previews already include the requested fields. Keep raw data under Technical details.
    for (const key of ['action', 'revision', 'revisionId', 'sourceId', 'requested']) delete fields[key];
  }
  for (const key of Object.keys(context ?? {})) delete fields[key];
  if (action.source === 'buildtrack' && action.tool === 'create_job_with_owners') {
    fields.status ??= 'Lead';
    if (Array.isArray(fields.newOwners)) {
      fields.newOwners = fields.newOwners.map((owner: unknown) => {
        if (!owner || typeof owner !== 'object' || !('firstName' in owner)) return owner;
        const { firstName, ...rest } = owner;
        const lastName = 'lastName' in rest ? rest.lastName : '';
        return [firstName, lastName].filter(Boolean).join(' ') + Object.entries(rest)
          .filter(([key, value]) => key !== 'lastName' && value)
          .map(([key, value]) => `\n${readable(key)} · ${value}`).join('');
      });
    }
    if (Array.isArray(fields.existingOwners)) {
      fields.existingOwners = fields.existingOwners.map((owner: unknown) =>
        owner && typeof owner === 'object' && 'name' in owner && typeof owner.name === 'string' ? owner.name : owner);
    }
  }
  if (action.tool === 'gmail_create_draft' || action.tool === 'gmail_send_draft') delete fields.proposalPdf;
  if (needsTarget) delete fields.id;
  if (jobId) delete fields.jobId;
  if (linkedName) {
    delete fields.currentName;
    if (Array.isArray(fields.customers)) {
      fields.customers = fields.customers.length ? fields.customers.map((customer: unknown) =>
        customer && typeof customer === 'object' && 'name' in customer && typeof customer.name === 'string'
          ? customer.name : customer) : 'None';
    }
  }
  return fields;
}

export function automaticSettings(action: Action) {
  return action.automatic === true && action.source === 'page' && action.tool === 'settings' &&
    Object.keys(action.args).every(key => key === 'section') &&
    (action.args.section === undefined ||
      (typeof action.args.section === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(action.args.section)));
}

export function ActionReview({ action, request, owner }: { owner: string; action: Action; request: ToolRequest }) {
  if (action.source === "page" && action.tool.startsWith("sidebar_")) return <SidebarReview key={action.id} action={action} request={request}/>;
  return <StandardReview action={action} request={request} owner={owner}/>;
}

function StandardReview({ action, request, owner }: { owner: string; action: Action; request: ToolRequest }) {
  const [status, setStatus] = useState('');
  const review = useRef<HTMLElement>(null);
  useEffect(() => {
    review.current?.scrollIntoView({ block: 'center' });
  }, [action.id]);
  const [extendedUntil, setExtendedUntil] = useState(0);
  const expires = Math.max(action.expires, extendedUntil);
  useEffect(() => {
    const node = review.current;
    if (!node || !action.awaitingDisplay || extendedUntil) return;
    let visible = false;
    let sent = false;
    function opened() {
      if (!visible || document.visibilityState !== 'visible' || sent) return;
      sent = true;
      void request<{expires:number}>('api/action', { id: action.id, opened: true })
        .then(result => setExtendedUntil(result.expires))
        .catch(() => { sent = false; });
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      opened();
    });
    observer.observe(node);
    document.addEventListener('visibilitychange', opened);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', opened);
    };
  }, [action.id, action.awaitingDisplay, extendedUntil, request]);
  const navigate = useNavigate();
  const chat = useContext(PageChat);
  const gusto = action.source === 'gusto';
  const memory = action.source === 'memory';
  const forget = memory && action.tool === 'forget';
  const context = budgetContext(action);
  const terminal = action.source === 'terminal';
  const page = action.source === 'page';
  const setup = action.source === 'buildtrack' && action.tool === 'create_job_with_owners';
  const warning = action.source === 'buildtrack' && action.args.current ? new Map([
    ['issue_invoice', 'This locks the invoice as Sent. No email will be delivered.'],
    ['record_payment', 'Only record a payment that already happened. No money will move.'],
    ['approve_budget', 'Confirm the customer already signed. Approval changes the job contract total.'],
    ['delete_row', 'This permanently deletes the displayed custom row. There is no undo.'],
  ]).get(action.tool) : undefined;
  const scopedRead = action.source === 'buildtrack' && ['list_jobs', 'list_tasks', 'list_records', 'list_collections', 'list_rows', 'bank_register', 'preview_financial'].includes(action.tool);
  const combined = action.source === 'buildtrack' && action.tool === 'rename_and_create_job';
  const jobId = action.source === 'buildtrack' && (combined || action.tool === 'update_job') &&
    typeof action.args.jobId === 'string' ? action.args.jobId : undefined;
  const linkedName = combined && typeof action.args.currentName === 'string' ? action.args.currentName : undefined;
  const candidate = page ? targets.get(String(action.args.id)) : undefined;
  const target = candidate?.owner === owner && candidate.conversation === action.conversation ? candidate : undefined;
  const needsTarget = page && ['click', 'fill'].includes(action.tool);
  const find = action.args.find;
  const unavailable = needsTarget && (!valid(target) || (find !== undefined &&
    (!target.path || typeof find !== 'string' || !find || target.draft?.split(find).length !== 2)));
  const opening = automaticSettings(action);
  const submitted = useRef(false);
  useEffect(()=>{
    if (!opening && !(action.preapproved && page && action.tool === 'controls')) return;
    function onFocus() {
      if (document.visibilityState==='visible' && document.hasFocus()) void answer(true);
    }
    onFocus();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  },[action.id]);
  async function answer(approve: boolean, scope?: 'chat'|'always') {
    if ((approve && unavailable) || submitted.current || Date.now() >= expires) return;
    submitted.current=true;
    setStatus('Working…');
    try {
      if (approve && needsTarget && !valid(target)) throw Error();
      if (approve && page && action.tool === 'settings') {
        setStatus('Opening Settings…');
        await openAgentSettings(action.id, String(action.args.section || 'general'), request, navigate, chat?.show);
        return;
      }
      const reply = approve && page && action.tool === 'controls' ? controls(action, owner) :
        approve && page ? { approved: true, verifyResult: true } : approve;
      await request('api/action', { id: action.id, reply, scope });
      if (approve && needsTarget && target) apply(target, action);
      setStatus(approve ? 'Approved' : 'Declined');
    } catch { setStatus('Could not verify the action. Check the page before retrying.'); }
  }
  if (opening) return <p role="status" className="text-sm text-muted-foreground">
    {status || 'Focus this tab to open Settings.'}
  </p>;
  return <section ref={review} data-agent-ui className="rounded-lg border bg-background p-4 text-sm space-y-3" aria-label="Review Agent action">
    <strong>{scopedRead ? 'Share records with Agent?' : gusto ? 'Review Gusto request' : memory ? (forget ? 'Forget this preference?' : 'Remember this preference across chats?') : action.tool === 'gmail_send_draft' ? (action.args.proposalPdf ? 'Send this email and attached PDF now?' : 'Send this email now?') : action.tool === 'gmail_modify_message' ? 'Apply this change in Gmail?' : action.tool === 'gmail_create_draft' ? 'Save this unsent draft in Gmail?' : terminal ? 'Run this command in your private workspace?' : combined ? 'Rename a job and create another at the same address?' : page && action.tool === 'controls' ? 'Share visible control labels with Agent?' :
      page ? 'Review page action' : 'Review ' + (action.source === 'provider' ? 'connected app' : 'BuildTrack') + ' change'}</strong>
    <p>Review by {new Date(expires).toLocaleTimeString()} to continue.</p>
    {!combined && !terminal && !memory && <div className="font-medium break-words">{readable(action.tool)} {target?.label}</div>}
    {jobId && <p className="break-words">Existing job · <a href={jobHref(jobId)} target="_blank" rel="noopener noreferrer"
      className="font-medium text-primary underline underline-offset-2">{linkedName || jobId}</a></p>}
    <p className="text-muted-foreground">{warning ?? (scopedRead ? 'This shares one page of matching records with Agent. Results can appear in chat history. No records will change.' : memory ? (forget ?
      'Removes this entry from your personal memory. Earlier messages stay in chat history.' :
      'Agent will receive this preference in future chats for your account here. Manage it in Settings → Personal memory.') : terminal ? 'This command can read, change or delete any file in your private workspace. Its output goes to the AI model and may appear in chat history.' : setup ? 'One approval creates the job, adds new contacts and links all owners as customers.' : combined ? 'One approval covers both changes. Existing records stay with the renamed job.' : page ? (action.tool==='controls'?'Share labels of visible buttons and fields on this page.':'This action uses the open page and needs your confirmation.') :
      gusto ? 'Approval applies only to this request. Payroll information may appear in your chat history.' :
      action.rememberable ? 'Allow this connected app operation in Automatic mode?' :
      action.automatic ? 'This action falls outside automatic access. Review it before continuing.' : 'Your current permissions require review.')}</p>
    {context && <div className="rounded border p-3 [overflow-wrap:anywhere]">
      {context.skipReason ? <p className="font-medium">Create without an internal note</p> : <>
      <h4 className="mb-1 font-medium">Shared job context</h4>
      <p className="mb-2 text-xs text-muted-foreground">Saved in the internal log for the team. Excluded from the customer document.</p>
      <Fields value={context} />
      </>}
    </div>}
    {!!action.changes?.length && <div className="max-h-60 overflow-auto">
      <table className="w-full table-fixed text-left [overflow-wrap:anywhere]"><thead><tr><th>Item</th><th>Current</th><th>Proposed</th></tr></thead>
        <tbody>{action.changes.map((change,i)=><tr key={i} className="border-t align-top whitespace-pre-wrap">
          <td>{change.label}</td><td>{change.before}</td><td>{change.after}</td>
        </tr>)}</tbody>
      </table></div>}
    {memory ? <blockquote className="whitespace-pre-wrap break-words rounded bg-muted p-3">{String(action.args.text)}</blockquote> : terminal ? <pre dir="ltr" className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{String(action.args.command)}</pre> : <div className={combined
      ? '[overflow-wrap:anywhere] [&_dl>div]:grid [&_dl>div]:grid-cols-[7rem_1fr] [&_dd]:min-w-0'
      : 'max-h-64 overflow-auto [overflow-wrap:anywhere]'}><Fields value={reviewFields(action, needsTarget, jobId, linkedName, context)}/></div>}
    {(action.tool === 'gmail_create_draft' || action.tool === 'gmail_send_draft') &&
      typeof action.args.proposalPdf === 'string' && action.args.proposalPdf.startsWith('https://') &&
      <a className="block font-medium underline" href={action.args.proposalPdf} target="_blank" rel="noopener noreferrer">Review attached PDF</a>}
    {unavailable && <p>This control changed. Decline and ask Agent to refresh the page controls.</p>}
    <details><summary className="cursor-pointer text-muted-foreground">Technical details</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(action.args, null, 2)}</pre></details>
    {status ? <p role="status">{status}</p> : <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" onClick={() => void answer(false)}>Decline</button>
      <button type="button" className="btn primary" disabled={unavailable} onClick={() => void answer(true)}>{action.tool === 'gmail_send_draft' ? 'Send email' : action.tool === 'gmail_create_draft' ? 'Save draft' : action.source === 'buildtrack' ? 'Approve' : 'Approve once'}</button>
      {!memory && !gusto && action.rememberable && <>
        <button className="btn" onClick={()=>void answer(true,'chat')}>Allow for this chat</button>
        <button className="btn" onClick={()=>void answer(true,'always')}>Always allow this action</button>
      </>}
    </div>}
  </section>;
}
