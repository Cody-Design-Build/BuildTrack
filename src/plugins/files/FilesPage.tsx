import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Image as ImageIcon } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { Segmented, useRememberedChoice } from '../../components/DocLayout';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { useNotable } from '../../notable';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import { fileUses, usePlugins } from '../registry';
import { fileEntries, linkedGroups, tagGroups, type FileRow } from './files';
import type { FilesDb } from './types';
import { FilePanel } from './FilePanel';
import { LinkButton, TagMenu, TagPill } from './Tagging';

/** Rows drawn per group until Show all: 2,000 rows take about 350 ms to draw, 200 about 45 ms. */
const GROUP_ROWS = 50;

const VIEWS = [
  { id: 'linked', label: 'Linked to' },
  { id: 'tags', label: 'Tags' },
] as const;
type View = (typeof VIEWS)[number]['id'];

/** Every stored file, under the records it's on or linked to, or under its tags; search, choose files to tag or link, and a side panel. */
export function FilesPage() {
  const { db } = useStoreOf<FilesDb>();
  const [view, setView] = useRememberedChoice<View>('buildtrack-files-view', ['linked', 'tags'], 'linked');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const plugins = usePlugins();
  const notable = useNotable();
  const uses = useMemo(() => fileUses(db), [db, plugins]);
  const entries = useMemo(() => fileEntries(db, notable, uses), [db, notable, uses]);
  const groups = useMemo(() => (view === 'tags' ? tagGroups(db, entries, q) : linkedGroups(db, entries, q)), [view, db, entries, q]);
  const count = new Set(groups.flatMap((g) => g.rows.map((r) => r.entry.file.fileId))).size;
  const selected = entries.filter((e) => chosen.includes(e.file.fileId));
  const panel = entries.find((e) => e.file.fileId === shown);
  const show = (fileId: string) => {
    setShown(fileId);
    setOpen(true);
  };
  const choose = (fileId: string, on: boolean) => setChosen((c) => (on ? [...c, fileId] : c.filter((x) => x !== fileId)));
  return (
    <div className="page scroll">
      <PageHeader title="Files" />
      <div className="detail">
        {uses.length === 0 ? (
          <div className="card b-empty"><p>Files attached to bills, bid packages and bids, and signed copies of proposals and change orders, show here. Attach one on any of those pages, then tag it and link it to any job, person, company or document.</p></div>
        ) : (
          <>
            <div className="toolbar flex-wrap">
              <Segmented label="Show files by" options={[...VIEWS]} value={view} onChange={setView} />
              <SearchInput compact value={q} onChange={setQ} placeholder="Search files" />
              <span className="grow" />
              {count > 0 && <span className="muted small-text">{plural(count, 'file')}</span>}
            </div>
            {selected.length > 0 && (
              <div className="toolbar flex-wrap rounded-md border bg-muted/40 px-3 py-2" role="group" aria-label="Chosen files">
                <span className="text-sm font-medium">{plural(selected.length, 'file')} chosen</span>
                <TagMenu files={selected} />
                <LinkButton files={selected} onLinked={() => setChosen([])} />
                <span className="grow" />
                <button type="button" className="btn btn-sm" onClick={() => setChosen([])}>Clear</button>
              </div>
            )}
            {groups.length === 0 && <div className="card b-empty"><p>No files match “{q.trim()}”.</p></div>}
            {groups.map((g) => {
              const key = `${view}:${g.id}`;
              const rows = whole.includes(key) ? g.rows : g.rows.slice(0, GROUP_ROWS);
              return (
                <section key={key} aria-label={g.label}>
                  <div className="toolbar b-toolbar mt-6">
                    <h2 className="text-base font-semibold">{g.tag ? <TagPill tag={g.tag} /> : g.label}</h2>
                    <span className="muted small-text">{g.rows.length}</span>
                  </div>
                  <FileTable rows={rows} chosen={chosen} onChoose={choose} onOpen={show} />
                  {rows.length < g.rows.length && (
                    <button type="button" className="btn btn-sm mt-2" onClick={() => setWhole([...whole, key])}>Show all {g.rows.length}</button>
                  )}
                </section>
              );
            })}
          </>
        )}
      </div>
      <FilePanel entry={panel} open={open && !!panel} onOpenChange={setOpen} />
    </div>
  );
}

function FileTable({ rows, chosen, onChoose, onOpen }: { rows: FileRow[]; chosen: string[]; onChoose: (fileId: string, on: boolean) => void; onOpen: (fileId: string) => void }) {
  return (
    <div className="table-wrap">
      <table className="grid-table bt-table table-fixed">
        <colgroup>
          <col className="w-10" />
          <col className="w-[28%]" />
          <col className="w-[22%]" />
          <col className="w-[18%]" />
          <col className="w-[9rem]" />
          <col className="w-[6rem]" />
          <col className="w-[8rem]" />
        </colgroup>
        <thead>
          <tr>
            <th><span className="sr-only">Choose</span></th>
            <th>File</th>
            <th>On</th>
            <th>Job</th>
            <th>Tags</th>
            <th className="num">Size</th>
            <th>Added</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => <Row key={r.key} row={r} chosen={chosen.includes(r.entry.file.fileId)} onChoose={onChoose} onOpen={onOpen} />)}
        </tbody>
      </table>
    </div>
  );
}

function Row({ row: { entry, places }, chosen, onChoose, onOpen }: { row: FileRow; chosen: boolean; onChoose: (fileId: string, on: boolean) => void; onOpen: (fileId: string) => void }) {
  const L = useLookups();
  const { file } = entry;
  const Icon = file.type.startsWith('image/') ? ImageIcon : FileText;
  const [first] = places;
  const jobs = [...new Set(places.flatMap((p) => (p.jobId ? [p.jobId] : [])))];
  return (
    <tr>
      <td><Checkbox checked={chosen} onCheckedChange={(on) => onChoose(file.fileId, on === true)} aria-label={`Choose ${file.name}`} /></td>
      <td className="bt-wrap">
        <button type="button" className="inline-flex max-w-full items-center gap-1.5 text-left font-medium text-primary hover:underline" onClick={() => onOpen(file.fileId)}>
          <Icon size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-all">{file.name}</span>
        </button>
      </td>
      <td className="bt-wrap">
        <Link to={first.href} className="text-primary hover:underline">{first.label}</Link>
        {places.length > 1 && <span className="text-xs text-muted-foreground"> and {places.length - 1} more</span>}
        {(first.link || (first.partyId && first.partyId !== first.record.id)) && (
          <div className="text-xs text-muted-foreground">{[first.link && places.length === 1 && 'Linked', first.partyId && L.party.get(first.partyId)?.name].filter(Boolean).join(' · ')}</div>
        )}
      </td>
      <td className="bt-wrap">{jobs.map((j) => L.job.get(j)?.name).join(', ')}</td>
      <td><span className="flex flex-wrap gap-1">{entry.tags.map((t) => <TagPill key={t.id} tag={t} />)}</span></td>
      <td className="num whitespace-nowrap">{fileSize(file.size)}</td>
      <td className="whitespace-nowrap">{fmtDate(file.uploaded)}</td>
    </tr>
  );
}

