import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AddToSurface } from '../components/AgentTabs';
import { useSettingsDetail } from '../components/SettingsContext';
import {
  loadCollections, loadCollectionRows,
  type Collection, type CollectionRow,
} from '../custom-collections';
import { CollectionRowEditor, useCollectionLabels } from '../components/CollectionRowEditor';
import { CollectionDesigner } from '../components/CollectionDesigner';
import { SettingsCard } from './SettingsCard';

type Draft =
  | { kind: 'collection' }
  | { kind: 'record'; item?: CollectionRow }
  | { kind: 'delete'; item: CollectionRow };

function issue(error: unknown) {
  return error instanceof Error ? error.message : 'Could not load collections.';
}

export function CollectionsSettings() {
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadCollections>>>();
  const [active, setActive] = useState<Collection>();
  const [rows, setRows] = useState<CollectionRow[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const {display} = useCollectionLabels(active);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useSettingsDetail(draft ? {
    label: draft.kind === 'collection' ? active ? 'Add fields' : 'New collection' : 'Collection record',
    target: draft.kind === 'collection' ? { id: active?.id ?? 'new', unsaved: true } : {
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
        if ((active && !selected) || (selected && draft && (selected.fields.length!==active?.fields.length ||
            (draft.kind==='record'&&!(draft.item?selected.update:selected.create)) || (draft.kind==='delete'&&!selected.delete))) || (draft?.kind === 'collection' && !next.owner)) {
          setRows([]);
          setActive(undefined);
          setDraft(undefined);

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
    window.addEventListener('buildtrack:collections-changed',recheck);
    return () => {
      closed = true;
      window.removeEventListener('focus', recheck);
      window.removeEventListener('buildtrack:collections-changed',recheck);
    };
  }, [active, busy, catalog, draft]);

  function edit(next?: Draft) {
    setDraft(next);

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

        setMessage('Collection unavailable. Check your access.');
      } else if (!next.owner) {
        setDraft(undefined);

      }
      setCatalog(next);
    } catch (error) {
      setMessage(issue(error));
    } finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);

  function saved(id:string){
    edit();
    void refresh(id);
  }

  return <div data-agent-ui className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
    {message && <p role="alert">{message}</p>}
    {!catalog ? busy ? <p>Loading collections…</p> : <Button onClick={() => refresh(active?.id)}>Retry</Button>
      : draft?.kind==='collection'? <CollectionDesigner collection={active} collections={catalog.collections} onClose={()=>edit()} onSaved={saved}/>
      : draft&&active?<CollectionRowEditor collection={active} item={draft.item} remove={draft.kind==='delete'} onClose={()=>edit()} onSaved={()=>saved(active.id)}/>
      : active ? <SettingsCard title={active.name} action={<AddToSurface view={{ source: 'custom', collection: active.id, title: active.name }} />}>
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => refresh()}>All collections</Button>
          <Button size="sm" variant="outline" onClick={() => refresh(active.id)}>Refresh</Button>
          {catalog.owner && active.fields.length<12 && <Button size="sm" variant="outline" onClick={()=>edit({kind:'collection'})}>Add fields</Button>}
          {active.create && <Button size="sm" onClick={() => edit({ kind: 'record' })}>New row</Button>}
        </div>
        {!rows.length && <p>No rows yet.</p>}
        {rows.map((row, index) => <div key={row.id} className="grid gap-2 border-t py-3">
          <dl className="grid gap-2 sm:grid-cols-2">{active.fields.map((field, i) => <div key={field}>
            <dt className="text-muted-foreground">{field}</dt><dd className="whitespace-pre-wrap">{row.restricted?.includes(i)?'Restricted link':display(i,row.values[i]) || '—'}</dd>
          </div>)}</dl>
          <div className="flex gap-2">
            {active.update && <Button size="sm" variant="outline" aria-label={'Edit row ' + (index + 1)}
              onClick={() => edit({ kind: 'record', item: row })}>Edit</Button>}
            {active.delete && <Button size="sm" variant="ghost" aria-label={'Delete row ' + (index + 1)}
              onClick={() => edit({ kind: 'delete', item: row })}>Delete</Button>}
          </div>
        </div>)}
      </SettingsCard>
      : <SettingsCard title="Collections" action={catalog.owner && <Button size="sm"
        onClick={() => edit({ kind: 'collection' })}>New collection</Button>}>
        {!catalog.collections.length && <p>No collections available.</p>}
        {catalog.collections.map(item => <div key={item.id} className="flex items-center justify-between gap-2 border-b py-3">
          <div><strong>{item.name}</strong><p className="text-muted-foreground">{item.fields.join(' · ')}</p></div>
          <Button variant="outline" size="sm" aria-label={'Open ' + item.name} onClick={() => refresh(item.id)}>Open</Button>
        </div>)}
      </SettingsCard>}
  </div>;
}
