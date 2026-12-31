import { useEffect, useState } from 'react';
import { useWorkspaceStartup } from '../components/NativeAgent';
import { hostedAgent, openAgentSettings, type ToolRequest, WorkspaceError } from '../nativeWorkspace';
import { SettingsCard } from './SettingsCard';

type Memory = { enabled: boolean; instructions: string; memories: string[]; revision: number };

export function MemorySettings() {
  const startup = useWorkspaceStartup();
  const [saved, setSaved] = useState<Memory>();
  const [draft, setDraft] = useState<Memory>();
  const [request, setRequest] = useState<ToolRequest>();
  const [loading, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!hostedAgent || startup !== 'ready') return;
    let live = true;
    setError('');
    setBusy(true);
    setStatus('');
    void openAgentSettings<Memory>('api/memory', () => live).then(({ data, request }) => {
      if (!live) return;
      setRequest(() => request);
      setSaved(data);
      setDraft(data);
    }).catch(() => {
      if (live) setError('Personal memory unavailable. Check workspace access and reload.');
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [startup, loading]);

  if (!hostedAgent || startup !== 'ready') return <SettingsCard title="Personal memory">
    {!hostedAgent ? 'Personal memory requires a hosted Agent workspace.' : startup === 'failed' ?
      <p role="alert">Sign in to your Agent workspace and reload.</p> : 'Loading personal memory…'}
  </SettingsCard>;

  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const texts = draft?.memories.map(text => text.trim()) ?? [];
  const invalid = texts.some(text => !text) ? 'Enter a preference or remove the empty row.' :
    new Set(texts).size !== texts.length ? 'Remove duplicate preferences before saving.' : '';
  function edit(change: Partial<Memory>) {
    if (!draft) return;
    setStatus('');
    setDraft({ ...draft, ...change });
  }
  async function save() {
    if (!draft || !request || busy || invalid) return;
    setBusy(true);
    setError('');
    try {
      const data = await request<Memory>('api/memory', { ...draft, memories: texts });
      setSaved(data);
      setDraft(data);
      setStatus('Personal memory saved.');
    } catch (e) {
      setError(e instanceof WorkspaceError && e.status === 409 ?
        'Your memory changed in another tab or chat. Copy your edits, reload and try again.' :
        'Could not confirm changes. Reload to check what was saved.');
    } finally {
      setBusy(false);
    }
  }
  return <div data-agent-ui>
    <SettingsCard title="Personal memory" action={
      <button type="button" className="btn" disabled={busy} onClick={() => {
        if (!dirty || confirm('Discard unsaved changes and reload personal memory?')) reload(n => n + 1);
      }}>Reload</button>}>
      {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
      {!draft && !error && <p>Loading personal memory…</p>}
      {draft && <fieldset disabled={busy} className="min-w-0 space-y-5 text-sm">
        <div>
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" checked={draft.enabled} onChange={e => edit({enabled: e.target.checked})}/>
            Use personal memory
          </label>
          <p className="mt-1 text-muted-foreground">When enabled, Agent sends these instructions and preferences to the model for your chats in this workspace. Turning it off keeps saved entries. Earlier messages stay in chat history.</p>
        </div>
        <label className="block space-y-1">
          <span className="font-medium">Personal instructions</span>
          <textarea aria-label="Personal instructions" className="block w-full rounded-md border bg-background p-2" rows={4}
            maxLength={2000} value={draft.instructions} onChange={e => edit({instructions:e.target.value})}
            placeholder="Start with the decision I need to make. Keep summaries short."/>
          <span className="block text-right text-xs text-muted-foreground">{draft.instructions.length} / 2,000</span>
        </label>
        <div className="space-y-3">
          <h3 className="font-medium">Saved preferences · {texts.length} / 32</h3>
          <p className="text-muted-foreground">Add a preference here or ask Agent to remember or forget one and review the change in chat. Agent won’t save preferences automatically. Keep secrets out and put shared project decisions in job notes.</p>
          {draft.memories.map((text, i) => <div key={i} className="flex items-center gap-2">
            <input type="text" aria-label={'Preference ' + (i + 1)} maxLength={300}
              className="min-w-0 flex-1 rounded-md border bg-background p-2" value={text}
              placeholder="Show exclusions first in bid comparisons."
              onChange={e => edit({memories:draft.memories.map((entry,index) => index === i ? e.target.value : entry)})}/>
            <button type="button" className="btn" aria-label={'Forget preference ' + (i + 1)}
              onClick={() => edit({memories:draft.memories.filter((_,index) => index !== i)})}>Forget</button>
          </div>)}
          <button type="button" className="btn" disabled={texts.length>=32 || texts.includes('')}
            onClick={() => edit({memories:[...draft.memories,'']})}>Add preference</button>
          {invalid && <p role="status" className="text-muted-foreground">{invalid}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <span role="status">{dirty ? 'Unsaved changes' : status}</span>
          <button type="button" className="btn primary" disabled={!dirty || !!invalid} onClick={() => void save()}>Save changes</button>
        </div>
      </fieldset>}
    </SettingsCard>
  </div>;
}
