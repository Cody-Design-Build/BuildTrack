import { useEffect, useRef, useState } from 'react';
import { usePlugins } from '../plugins/registry';
import { sidebarProposal } from '../sidebarProposal';
import { useSurfaces } from '../useSurfaces';
import type { ToolRequest } from '../nativeWorkspace';
import type { Action } from './ActionReview';

export function SidebarReview({ action, request }: { action: Action; request: ToolRequest }) {
  const { items, key, save, enabled } = useSurfaces();
  const Page = usePlugins().find(plugin => plugin.surfacePage)?.surfacePage;
  const review = useRef<HTMLElement>(null);
  const submitted = useRef(false);
  const [warning, setWarning] = useState('');
  const [status, setStatus] = useState('');
  const [initial] = useState(() => {
    try {
      const plan = sidebarProposal(items, action.tool, action.args);
      if (new TextEncoder().encode(JSON.stringify(plan.reply)).length > 7200)
        throw Error('Too large to share in chat. Use the sidebar editor.');
      return { plan, items, key };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Invalid sidebar.' };
    }
  });
  useEffect(() => { review.current?.scrollIntoView({ block: 'center' }); }, []);
  const { plan } = initial;
  const stale = initial.items !== items || initial.key !== key;
  const unavailable = !plan || stale || !Page;
  async function answer(approve: boolean) {
    if (submitted.current || (approve && unavailable) || Date.now() >= action.expires) return;
    submitted.current = true;
    setStatus('Working…');
    try {
      if (approve && plan?.saveId && location.pathname.startsWith('/surface/' + plan.saveId + '/') &&
          document.querySelector('[data-template-source="surface"][data-unsaved="true"]')) {
        submitted.current = false;
        setStatus('');
        setWarning('Save or cancel the open draft first.');
        return;
      }
      await request('api/action', { id: action.id, reply: approve ? plan?.reply : false });
      if (approve && plan?.saveId && plan.preview) save(plan.saveId, plan.preview);
      setStatus(approve ? 'Approved' : 'Declined');
    } catch {
      setStatus('Could not verify this action. Check the view switcher before retrying.');
    }
  }
  useEffect(() => {
    if (!enabled) void answer(false);
  }, [enabled]);
  if (!enabled) return null;
  return <section ref={review} data-agent-ui aria-label="Review sidebar" className="min-w-0 space-y-3 rounded-lg border bg-background p-4 text-sm break-words">
    <strong>{plan?.title ?? 'Cannot apply sidebar request'}</strong>
    {unavailable ? <p role="alert">{initial.error ?? 'Sidebar storage changed. Decline and ask Agent to refresh.'}</p> : <>
      <p className="text-muted-foreground">{plan.saveId ? 'Saves a private surface in this browser’s switcher.' :
        'Only the information below is shared. Live records stay in BuildTrack.'}</p>
      {plan.saveId && plan.preview ? <div className="max-h-80 space-y-4 overflow-auto rounded-lg bg-muted/40 p-3">
        <strong>{plan.preview.name}</strong>
        <p>{plan.preview.layout === 'conversation' ? 'Conversation-first · Shared sessions and right-panel tabs' : 'Application-first · Sidebar pages and Agent panel'}</p>
        <details><summary className="cursor-pointer">Page definitions</summary>
          <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(plan.preview, null, 2)}</pre>
        </details>
        {plan.preview.pages.map(page => <div inert key={page.id}><Page page={page}/></div>)}
      </div> : <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(plan.reply, null, 2)}</pre>}
    </>}
    {warning && !status && <p role="alert">{warning}</p>}
    {status ? <p role="status">{status}</p> : <div className="flex flex-wrap gap-2">
      <button className="btn" onClick={() => void answer(false)}>Decline</button>
      <button className="btn primary" disabled={unavailable} onClick={() => void answer(true)}>{plan?.saveId ? 'Approve and save' : 'Share once'}</button>
    </div>}
  </section>;
}
