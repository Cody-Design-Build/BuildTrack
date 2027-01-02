import { useState } from 'react';
import type { CollectionData, ConnectedRow } from '../connected';
import type { CollectionRow } from '../custom-collections';
import { CollectionRowEditor } from './CollectionRowEditor';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

export function CollectionAction({
  data,
  item,
  jobId,
}: {
  data: CollectionData;
  item?: CollectionRow;
  jobId?: string;
}) {
  const [open, setOpen] = useState<CollectionRow | 'new'>();
  const { collection } = data;
  if (item ? !collection.update : !collection.create) return null;
  // Keep the original revision even if a background refresh replaces the displayed row.
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(item ?? 'new')}>
        {item ? 'Edit record' : 'New record'}
      </Button>
      {open && (
        <CollectionRowEditor
          collection={collection}
          item={open === 'new' ? undefined : open}
          jobId={jobId}
          onClose={() => setOpen(undefined)}
          onSaved={() => setOpen(undefined)}
        />
      )}
    </>
  );
}

export function CollectionRecords({
  data,
  rows,
  title,
  edit,
}: {
  data: CollectionData;
  rows: ConnectedRow[];
  title: string;
  edit: boolean;
}) {
  const { collection, items, display } = data;
  const [limit, setLimit] = useState(20);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const records = rows.flatMap(({ id }) => {
    const item = items.get(id);
    if (!item) return [];
    const cells = item.values.map((value, i) => (item.restricted?.includes(i) ? 'Restricted' : display(i, value)));
    return !needle || cells.some((cell) => cell.toLowerCase().includes(needle)) ? [{ item, cells }] : [];
  });
  const editable = edit && collection.update;
  return (
    <div className="min-w-0 space-y-2">
      <Input
        type="search"
        aria-label={'Search ' + title}
        placeholder="Search records"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setLimit(20);
        }}
      />
      {!records.length ? (
        <p role="status">No matching records.</p>
      ) : (
        <Table aria-label={title}>
          <TableHeader>
            <TableRow>
              {editable && <TableHead>Actions</TableHead>}
              {collection.fields.map((name) => (
                <TableHead key={name}>{name}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.slice(0, limit).map(({ item, cells }) => (
              <TableRow key={item.id}>
                {editable && (
                  <TableCell>
                    <CollectionAction item={item} data={data} />
                  </TableCell>
                )}
                {cells.map((cell, i) => (
                  <TableCell key={i} className="min-w-24 max-w-80 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {cell || '—'}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {records.length > limit && (
        <Button variant="ghost" onClick={() => setLimit(limit + 20)}>
          Show more records ({records.length - limit})
        </Button>
      )}
    </div>
  );
}
