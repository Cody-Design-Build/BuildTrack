import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AddToSurface } from '../components/AddToSurface';
import { useSettingsDetail } from '../components/SettingsContext';
import {
  createCollection, loadCollections, loadCollectionRows, writeRow,
  type Collection, type CollectionRow,
} from '../custom-collections';
import { SettingsCard } from './SettingsCard';

type Draft =
  | { kind: 'collection'; name: string; fields: string[] }
  | { kind: 'record'; item?: CollectionRow; values: string[] }
  | { kind: 'delete'; item: CollectionRow };

function issue(error: unknown) {
  return error instanceof Error ? error.message : 'Could not load collections.';
}

export function CollectionsSettings() {
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadCollections>>>();
  const [active, setActive] = useState<Collection>();
  const [rows, setRows] = useState<CollectionRow[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useSettingsDetail(draft ? {
    label: draft.kind === 'collection' ? 'New collection' : 'Collection record',
    target: draft.kind === 'collection' ? { id: 'new', unsaved: true } : {
      id: draft.item?.id ?? active?.id, version: draft.item?.revision, unsaved: true,
    },
  } : undefined);

  // Recheck the viewer on return. Keep a pending edit at its original revision
  // so concurrent changes cannot silently overwrite it.
  useEffect(() => {
    if (busy || !catalog) return;
    let closed = false;
    let request = 0;
    const recheck = async () => {
      const token = ++request;
      try {
        const next = await loadCollections();
        const selected = next.collections.find(item => item.id === active?.id);
        const latest = selected && !draft ? await loadCollectionRows(selected.id) : undefined;
        if (closed || request !== token) return;
        setCatalog(next);
        setActive(selected);
        if (latest) setRows(latest);
        if ((active && !selected) || (draft?.kind === 'collection' && !next.owner)) {
          setRows([]);
          setDraft(undefined);
          setReview(false);
          setMessage('Access changed. This collection is no longer available.');
        }
      } catch {
        if (closed || request !== token) return;
        setCatalog(undefined);
        setRows([]);
        setMessage('Could not verify access. Retry to continue.');
      }
    };
    window.addEventListener('focus', recheck);
    return () => {
      closed = true;
      window.removeEventListener('focus', recheck);
    };
  }, [active, busy, catalog, draft]);

  function edit(next?: Draft) {
    setDraft(next);
    setReview(false);
    setMessage('');
  }
  async function refresh(id?: string) {
    setBusy(true);
    setMessage('');
    setRows([]);
    setActive(undefined);
    setCatalog(undefined);
    try {
      const next = await loadCollections();
      const selected = next.collections.find(item => item.id === id);
      if (selected) {
        setRows(await loadCollectionRows(selected.id));
        setActive(selected);
      } else if (id) {
        setDraft(undefined);
        setReview(false);
        setMessage('Collection unavailable. Check your access.');
      } else if (!next.owner) {
        setDraft(undefined);
        setReview(false);
      }
      setCatalog(next);
    } catch (error) {
      setMessage(issue(error));
    } finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function save() {
    if (!draft || !review) return;
    setBusy(true);
    try {
      let id;
      if (draft.kind === 'collection') {
        id = await createCollection(draft.name.trim(), draft.fields.map(field => field.trim()));
      } else {
        if (!active) return;
        id = active.id;
        await writeRow(id, draft.item, draft.kind === 'delete' ? null : draft.values);
      }
      edit();
      await refresh(id);
    } catch (error) {
      setMessage(issue(error));
    } finally { setBusy(false); }
  }

  const fieldNames = draft?.kind === 'collection' ? draft.fields.map(field => field.trim().toLowerCase()) : [];
  const invalid = draft?.kind === 'collection'
    ? !draft.name.trim() || fieldNames.includes('') || new Set(fieldNames).size !== fieldNames.length
    : draft?.kind === 'record' && !draft.values.some(value => value.trim());
  const title = draft?.kind === 'collection' ? 'New collection' : draft?.kind === 'delete' ? 'Delete row'
    : draft?.item ? 'Edit row' : 'New row';

  return <div data-agent-ui className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
    {message && <p role="alert">{message}</p>}
    {!catalog ? busy ? <p>Loading collections…</p> : <Button onClick={() => refresh(active?.id)}>Retry</Button>
      : draft ? <SettingsCard title={review ? 'Review changes' : title}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          {draft.kind === 'collection' ? <>
            <p>Choose up to 12 unique text fields. Field names are fixed after creation. Only owners have access until you grant a role access in Permissions.</p>
            <label>Collection name<Input readOnly={review} maxLength={80} value={draft.name}
              onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
            {draft.fields.map((field, i) => <div key={i} className="flex items-end gap-2">
              <label className="min-w-0 flex-1">Field {i + 1}<Input readOnly={review} maxLength={60} value={field}
                onChange={e => setDraft({ ...draft, fields: draft.fields.map((v, j) => j === i ? e.target.value : v) })} /></label>
              {!review && draft.fields.length > 1 && <Button variant="outline" aria-label={'Remove field ' + (i + 1)}
                onClick={() => setDraft({ ...draft, fields: draft.fields.filter((_, j) => i !== j) })}>Remove</Button>}
            </div>)}
            {!review && draft.fields.length < 12 && <Button variant="outline" onClick={() => setDraft({ ...draft, fields: [...draft.fields, ''] })}>Add field</Button>}
          </> : <>
            <strong>{active?.name}</strong>
            {draft.kind === 'delete' && <p>This permanently removes the following row.</p>}
            {active?.fields.map((field, i) => review || draft.kind === 'delete'
              ? <div key={field}><b>{field}</b>
                <p className="whitespace-pre-wrap">{draft.kind === 'delete' ? draft.item.values[i] : draft.values[i]}</p></div>
              : <label key={field}>{field}<Input maxLength={2000} value={draft.values[i]}
                onChange={e => setDraft({ ...draft, values: draft.values.map((v, j) => j === i ? e.target.value : v) })} /></label>)}
          </>}
          <div className="flex flex-wrap gap-2">
            {review ? <Button variant={draft.kind === 'delete' ? 'destructive' : 'default'}
              onClick={e => { if (e.isTrusted) void save(); }}>{draft.kind === 'delete' ? 'Delete row' : 'Save'}</Button>
              : <Button disabled={invalid} onClick={() => setReview(true)}>Review changes</Button>}
            {review && draft.kind !== 'delete' && <Button variant="outline" onClick={() => setReview(false)}>Back</Button>}
            <Button variant="outline" onClick={() => edit()}>Cancel</Button>
          </div>
        </fieldset>
      </SettingsCard>
      : active ? <SettingsCard title={active.name} action={<AddToSurface view={{ source: 'custom', collection: active.id, title: active.name }} />}>
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => refresh()}>All collections</Button>
          <Button size="sm" variant="outline" onClick={() => refresh(active.id)}>Refresh</Button>
          {active.create && <Button size="sm" onClick={() => edit({ kind: 'record', values: active.fields.map(() => '') })}>New row</Button>}
        </div>
        {!rows.length && <p>No rows yet.</p>}
        {rows.map((row, index) => <div key={row.id} className="grid gap-2 border-t py-3">
          <dl className="grid gap-2 sm:grid-cols-2">{active.fields.map((field, i) => <div key={field}>
            <dt className="text-muted-foreground">{field}</dt><dd className="whitespace-pre-wrap">{row.values[i] || '—'}</dd>
          </div>)}</dl>
          <div className="flex gap-2">
            {active.update && <Button size="sm" variant="outline" aria-label={'Edit row ' + (index + 1)}
              onClick={() => edit({ kind: 'record', item: row, values: row.values })}>Edit</Button>}
            {active.delete && <Button size="sm" variant="ghost" aria-label={'Delete row ' + (index + 1)}
              onClick={() => { edit({ kind: 'delete', item: row }); setReview(true); }}>Delete</Button>}
          </div>
        </div>)}
      </SettingsCard>
      : <SettingsCard title="Collections" action={catalog.owner && <Button size="sm"
        onClick={() => edit({ kind: 'collection', name: '', fields: [''] })}>New collection</Button>}>
        {!catalog.collections.length && <p>No collections available.</p>}
        {catalog.collections.map(item => <div key={item.id} className="flex items-center justify-between gap-2 border-b py-3">
          <div><strong>{item.name}</strong><p className="text-muted-foreground">{item.fields.join(' · ')}</p></div>
          <Button variant="outline" size="sm" aria-label={'Open ' + item.name} onClick={() => refresh(item.id)}>Open</Button>
        </div>)}
      </SettingsCard>}
  </div>;
}
