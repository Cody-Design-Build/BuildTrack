import { useEffect, useState } from 'react';
import type { AgentView } from '../agent-view';
import { loadCollectionRows, loadCollections, type Collection, type CollectionRow } from '../custom-collections';
import {useCollectionLabels} from './CollectionRowEditor';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

type Snapshot = { collection: Collection; rows: CollectionRow[] };
type Props = { view: Extract<AgentView, { source: 'custom' }>; action?: React.ReactNode };

// Shared pages and Agent bookmarks hold only a reference. Never persist results,
// even in the tab definition, and never put search terms in Agent context.
export function CustomCollectionView({ view, action }: Props) {
  const [result, setResult] = useState<Snapshot | 'loading' | 'unavailable'>('loading');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(50);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let generation = 0;
    async function read() {
      const current = ++generation;
      try {
        const catalog = await loadCollections();
        if (generation !== current) return;
        const definition = catalog.collections.find(c => c.id === view.collection);
        if (!definition) {
          setResult('unavailable');
          return;
        }
        const rows = await loadCollectionRows(definition.id);
        if (generation === current) setResult({ collection:definition, rows });
      } catch {
        if (generation === current) setResult('unavailable');
      }
    }
    void read();
    window.addEventListener('focus', read);
    window.addEventListener('buildtrack:collections-changed',read);
    const timer = window.setInterval(read, 60_000);
    return () => {
      generation++;
      window.removeEventListener('focus', read);
      window.removeEventListener('buildtrack:collections-changed',read);
      window.clearInterval(timer);
    };
  }, [view.collection, version]);

  const {display}=useCollectionLabels(typeof result==='string'?undefined:result.collection);
  const needle = search.trim().toLowerCase();
  const rows = typeof result === 'string' ? [] : result.rows.filter(row =>
    !needle || row.values.some((value,i) => display(i,value).toLowerCase().includes(needle)));
  return <section aria-label={view.title} className="min-w-0 space-y-3 p-4 text-sm">
    <header className="flex flex-wrap items-center gap-3">
      <h2 className="mr-auto break-words text-base font-semibold">{view.title}</h2>
      <Button variant="outline" size="sm" disabled={result === 'loading'} onClick={() => {
        setResult('loading');
        refresh(n => n + 1);
      }}>Refresh</Button>
      {action}
    </header>
    {result === 'loading' ? <p role="status">Loading collection…</p>
      : result === 'unavailable' ? <p role="alert">Collection unavailable. Check your access or refresh.</p>
      : <div data-agent-ui className="min-w-0 space-y-3">
        <Input type="search" aria-label="Search this collection" placeholder="Search this collection"
          value={search} onChange={e => { setSearch(e.target.value); setLimit(50); }} />
        <p role="status">{rows.length ? rows.length + (rows.length === 1 ? ' record' : ' records') : 'No matching records.'}</p>
        {!!rows.length && <Table>
          <TableHeader><TableRow>{result.collection.fields.map(field => <TableHead key={field}>{field}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.slice(0, limit).map(row => <TableRow key={row.id}>
            {result.collection.fields.map((field,i) => <TableCell key={field} className="max-w-80 whitespace-pre-wrap [overflow-wrap:anywhere]">{row.restricted?.includes(i)?'Restricted link':display(i,row.values[i])}</TableCell>)}
          </TableRow>)}</TableBody>
        </Table>}
        {rows.length > limit && <Button variant="ghost" onClick={() => setLimit(n => n + 50)}>Show more ({rows.length - limit} left)</Button>}
      </div>}
  </section>;
}
