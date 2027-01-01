import { useSurfaceDestinations } from './SurfaceDestinations';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { viewLinks } from '../surface';
import { PageChat } from './PageEvidence';
import { usePlugins } from '../plugins/registry';
import { sidebarProposal } from '../sidebarProposal';
import { confirmSurfaceOpen } from '../useActiveView';
import { useSurfaces } from '../useSurfaces';
import type { ToolRequest } from '../nativeWorkspace';
import type { Action } from './ActionReview';

export function SidebarReview({ action, request }: { action: Action; request: ToolRequest }) {
  const { items, key, save, enabled } = useSurfaces();
  const Page = usePlugins().find(plugin => plugin.surfacePage)?.surfacePage;
  const navigate = useNavigate();
  const available = useSurfaceDestinations();
  const [selected, select] = useState(0);
  const review = useRef<HTMLElement>(null);
  const submitted = useRef(false);
  const [refining, refine] = useState(false);
  const [feedback, setFeedback] = useState('');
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
  const previewPages = plan?.preview?.pages.filter(p => !plan.pageId || p.id === plan.pageId) ?? [];
  const creating = action.tool === 'sidebar_create';
  const landing = plan?.preview && viewLinks(plan.preview, available)[0]?.page;
  const origin = useRef(location.href);
  const stale = initial.items !== items || initial.key !== key;
  const unavailable = !plan || stale || !Page;
  async function answer(approve: boolean, open = false, changes?: string) {
    if (submitted.current || (approve && unavailable) || Date.now() >= action.expires) return;
    submitted.current = true;
    setStatus('Working…');
    try {
      if (changes) {
        await request('api/action', { id: action.id, reply: { saved: false, feedback: changes } });
        setStatus('Changes requested. Nothing saved.');
        return;
      }
      if (approve && plan?.saveId && location.pathname.startsWith('/surface/' + plan.saveId + '/') &&
          document.querySelector('[data-template-source="surface"][data-unsaved="true"]')) {
        submitted.current = false;
        setStatus('');
        setWarning('Save or cancel the open draft first.');
        return;
      }
      const canLeave = () => location.href === origin.current && !document.querySelector('[data-unsaved="true"]');
      if (open && !canLeave()) {
        submitted.current = false;
        setStatus('');
        setWarning('The page changed or has unsaved work. Choose Save only to stay here.');
        return;
      }
      if (creating && approve && plan?.saveId && plan.preview) {
        const id = plan.saveId;
        const { claim } = await request<{ claim?: string }>('api/action', { id: action.id, claimSurface: true });
        if (!claim) throw Error('Review unavailable.');
        let revision: string | undefined;
        try {
          if (review.current?.isConnected && Date.now() < action.expires) revision = save(id, plan.preview);
        } catch { /* Report an unconfirmed save to Agent. Never repeat the write. */ }
        const opened = !!revision && open && !!landing && canLeave() &&
          await confirmSurfaceOpen(id, () => navigate(`/surface/${id}/${landing.id}`));
        await request('api/action', {
          id: action.id, surfaceClaim: claim,
          reply: { approved: true, id, revision, saved: !!revision, opened, requestedOpen: open },
        });
        if (!revision) throw Error('Save unconfirmed.');
        if (open && !opened) {
          setStatus('Saved. Open the surface from the switcher.');
          return;
        }
      } else {
        await request('api/action', { id: action.id, reply: approve ? plan?.reply : false });
        if (approve && plan?.saveId && plan.preview) save(plan.saveId, plan.preview);
      }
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
        <div role="group" aria-label="Preview pages" className="flex flex-wrap gap-1">
          {previewPages.map((page, index) => <button key={page.id} type="button"
            aria-pressed={(selected) === index} onClick={() => select(index)}
            className="max-w-full rounded border px-2 py-1 text-left text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground">
            {page.title}
          </button>)}
        </div>
        <PageChat.Provider value={null}>
          <div inert key={selected}><Page page={previewPages[selected]}/></div>
        </PageChat.Provider>
      </div> : <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(plan.reply, null, 2)}</pre>}
    </>}
    {refining && !status && !unavailable && <label className="block">What should change?
      <textarea autoFocus maxLength={1000} className="mt-1 block w-full rounded border bg-background p-2"
        value={feedback} onChange={event => setFeedback(event.target.value)} />
    </label>}
    {warning && !status && <p role="alert">{warning}</p>}
    {status ? <p role="status">{status}</p> : <div className="flex flex-wrap gap-2">
      <button className="btn" onClick={() => void answer(false)}>Decline</button>
      {plan?.saveId && !unavailable && <button className="btn" onClick={() => refine(!refining)}>
        {refining ? 'Back to preview' : 'Request changes'}
      </button>}
      {refining && !unavailable ? <button className="btn primary" disabled={!feedback.trim()}
        onClick={() => void answer(false, false, feedback.trim())}>Send changes</button>
        : !plan ? null : creating && plan.saveId ? <>
        <button className="btn" disabled={unavailable} onClick={() => void answer(true)}>Save only</button>
        <button className="btn primary" disabled={unavailable || !landing} onClick={() => void answer(true, true)}>Approve and open</button>
      </> : <button className="btn primary" disabled={unavailable} onClick={() => void answer(true)}>{plan?.saveId ? 'Approve and save' : 'Share once'}</button>}
    </div>}
  </section>;
}
