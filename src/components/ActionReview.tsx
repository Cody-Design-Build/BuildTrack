import { PageChat } from './PageEvidence';
import { useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ToolRequest } from '../nativeWorkspace';

export type Action = { id: string; conversation: string; source: string; tool: string; args: Record<string, unknown>; expires: number };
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

export function ActionReview({ action, request, owner }: { owner: string; action: Action; request: ToolRequest }) {
  const [status, setStatus] = useState('');
  const review = useRef<HTMLElement>(null);
  useEffect(() => {
    review.current?.scrollIntoView({ block: 'center' });
  }, [action.id]);
  const navigate = useNavigate();
  const chat = useContext(PageChat);
  const page = action.source === 'page';
  const candidate = page ? targets.get(String(action.args.id)) : undefined;
  const target = candidate?.owner === owner && candidate.conversation === action.conversation ? candidate : undefined;
  const needsTarget = page && ['click', 'fill'].includes(action.tool);
  const find = action.args.find;
  const unavailable = needsTarget && (!valid(target) || (find !== undefined &&
    (!target.path || typeof find !== 'string' || !find || target.draft?.split(find).length !== 2)));
  async function answer(approve: boolean) {
    if ((approve && unavailable) || status || Date.now() >= action.expires) return;
    setStatus('Working…');
    try {
      if (approve && needsTarget && !valid(target)) throw Error();
      const reply = approve && page && action.tool === 'controls' ? controls(action, owner) :
        approve && page ? { approved: true, verifyResult: true } : approve;
      await request('api/action', { id: action.id, reply });
      if (approve && page) {
        if (action.tool === 'settings') {
          chat?.show();
          navigate('/settings?section=' + encodeURIComponent(String(action.args.section || 'general')));
        }
        else if (needsTarget && target) apply(target, action);
      }
      setStatus(approve ? 'Approved' : 'Declined');
    } catch { setStatus('Could not verify the action. Check the page before retrying.'); }
  }
  return <section ref={review} data-agent-ui className="rounded-lg border bg-background p-4 text-sm space-y-3" aria-label="Review Agent action">
    <strong>{page && action.tool === 'controls' ? 'Share visible control labels with Agent?' :
      page ? 'Review page action' : 'Review ' + (action.source === 'provider' ? 'connected app' : 'BuildTrack') + ' change'}</strong>
    <p>Review by {new Date(action.expires).toLocaleTimeString()} to continue.</p>
    <div>{action.tool} {target?.label}</div>
    {unavailable && <p>This control changed. Decline and ask Agent to refresh the page controls.</p>}
    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(action.args, null, 2)}</pre>
    {status ? <p role="status">{status}</p> : <div className="flex gap-2">
      <button type="button" className="btn" onClick={() => void answer(false)}>Decline</button>
      <button type="button" className="btn btn-primary" disabled={unavailable} onClick={() => void answer(true)}>Approve once</button>
    </div>}
  </section>;
}
