import { Page } from './Page';
import { useState } from 'react';
import { PageEvidence } from '../../components/PageEvidence';
import { Button } from '../../components/ui/button';
import { nativeRoute, parseSurface, type Surface } from '../../surface';

const format = {
  name: 'View name',
  pages: [{
    id: 'unique-lowercase-slug',
    title: 'Page title',
    blocks: [
      { kind: 'text', text: 'Plain text' },
      { kind: 'card', title: 'Count', source: 'overdue' },
      { kind: 'table', title: 'Rows', source: 'lookahead' },
      { kind: 'link', title: 'Jobs', to: '/jobs' },
    ],
  }],
};

export function SurfaceEditor({ value, onSave }: { value: Surface; onSave: (next: Surface) => void }) {
  const pretty = JSON.stringify(value, null, 2);
  const [initial] = useState(() => pretty.length > 50000 ? JSON.stringify(value) : pretty);
  const [draft, setDraft] = useState(initial);
  const [preview, setPreview] = useState<Surface>();
  const [error, setError] = useState('');
  // Only the definition is shared with Agent, never the records behind its blocks.
  const rows = [];
  for (let offset = 0; offset < Math.min(draft.length, 72000); offset += 3000)
    rows.push({ offset, text: draft.slice(offset, offset + 3000) });

  return <div className="space-y-3">
    <PageEvidence label="Surface · Sidebar editor" rows={rows} scope={{
      unsaved: draft !== initial, truncated: draft.length > 72000, example: format,
      sources: { jobs: 'active jobs', tasks: 'open tasks', overdue: 'overdue open tasks', lookahead: 'open tasks due today through the next 13 days' }, links: ['/jobs', '/tasks', '/schedule'], nativePages: nativeRoute.options, error,
    }} />
    <p className="text-sm text-muted-foreground">
      Ask Agent to design these pages or edit the JSON below. Messages sent from this editor include the draft.
      Save to apply changes in this browser.
    </p>
    <textarea aria-label="Surface definition" data-template-source="surface" data-unsaved={draft !== initial} spellCheck={false}
      className="w-full rounded-md border bg-background p-3 font-mono text-sm" rows={18}
      value={draft} onChange={event => { setPreview(undefined); setDraft(event.target.value); setError(''); }} />
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex gap-2">
    <Button variant="outline" onClick={() => {
      try { setPreview(preview ? undefined : parseSurface(draft)); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid definition.'); }
    }}>{preview ? 'Hide preview' : 'Preview pages'}</Button>
    <Button key={draft} onClick={() => {
      try { onSave(parseSurface(draft)); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save sidebar.'); }
    }}>Save view</Button>
    </div>
    {preview && <section aria-label="Page preview" className="space-y-6 border-t pt-5">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Preview · {preview.name}</h2>
      {preview.pages.map(page => <div key={page.id} inert><Page page={page}/></div>)}
    </section>}
  </div>;
}
