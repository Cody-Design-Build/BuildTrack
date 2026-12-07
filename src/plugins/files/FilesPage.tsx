import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Image as ImageIcon } from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { Segmented, useRememberedChoice } from '../../components/DocLayout';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import { linkedGroups, tagGroups, type FileEntry, type FileRow } from './files';
import { useFileEntries } from './useFileEntries';
import type { FilesDb } from './types';
import { FilePanel } from './FilePanel';
import { ChosenFiles, TagPill } from './Tagging';

/** Rows drawn per group until Show all: about 200 rows (four groups) draw in 80 ms, 2,000 would take several times that. */
const GROUP_ROWS = 50;

const LISTS = [
  { id: 'linked', label: 'Linked to' },
  { id: 'tags', label: 'Tags' },
] as const;
type View = (typeof LISTS)[number]['id'];

/**
 * Every stored file in BuildTrack: under the records it's on or linked to, or under its tags,
 * with search, bulk tagging/linking, and a side panel.
 */
export function FilesPage() {
  const [view, setView] = useRememberedChoice<View>('buildtrack-files-view', ['linked', 'tags'], 'linked');
  const [q, setQ] = useState('');
  const { entries } = useFileEntries();
  return (
    <div className="page scroll">
      <PageHeader title="Files" />
      <div className="detail">
        {entries.length === 0 ? (
          <div className="card b-empty mt-4">
            <p>Files attached to bills, bid packages and bids, signed copies of proposals and change orders, and files uploaded from Local Files show here. Attach one on any of those pages, then tag it and link it to any job, person, company or document.</p>
          </div>
        ) : (
          <>
            <div className="toolbar mt-3 flex-wrap">
              <Segmented label="Show files by" options={[...LISTS]} value={view} onChange={setView} />
              <SearchInput compact value={q} onChange={setQ} placeholder="Search files" />
            </div>
            <GroupedFiles entries={entries} view={view} q={q} dateLabel="Added" />
          </>
        )}
      </div>
    </div>
  );
}

/** Files under the records they're on or linked to, or under their tags; search, choose files to tag or link, and a side panel. */
function GroupedFiles({ entries, view, q, dateLabel }: { entries: FileEntry[]; view: View; q: string; dateLabel: string }) {
  const { db } = useStoreOf<FilesDb>();
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const groups = useMemo(() => (view === 'tags' ? tagGroups(db, entries, q) : linkedGroups(db, entries, q)), [view, db, entries, q]);
  const count = new Set(groups.flatMap((g) => g.rows.map((r) => r.entry.ref))).size;
  const selected = entries.filter((e) => chosen.includes(e.ref));
  const panel = entries.find((e) => e.ref === shown);
  const show = (ref: string) => (setShown(ref), setOpen(true));
  const choose = (ref: string, on: boolean) => setChosen((c) => (on ? [...c, ref] : c.filter((x) => x !== ref)));
  return (
    <>
      {count > 0 && <p className="mt-2 muted small-text">{plural(count, 'file')}</p>}
      {selected.length > 0 && <ChosenFiles files={selected} onClear={() => setChosen([])} />}
      {groups.length === 0 && <div className="card b-empty mt-4"><p>{q.trim() ? `No files match “${q.trim()}”.` : 'No files here yet.'}</p></div>}
      {groups.map((g) => {
        const key = `${view}:${g.id}`;
        const rows = whole.includes(key) ? g.rows : g.rows.slice(0, GROUP_ROWS);
        return (
          <section key={key} aria-label={g.label}>
            <div className="toolbar b-toolbar mt-6">
              <h2 className="text-base font-semibold">{g.tag ? <TagPill tag={g.tag} /> : g.label}</h2>
              <span className="muted small-text">{g.rows.length}</span>
            </div>
            <FileTable rows={rows} chosen={chosen} onChoose={choose} onOpen={show} dateLabel={dateLabel} />
            {rows.length < g.rows.length && (
              <button type="button" className="btn btn-sm mt-2" onClick={() => setWhole([...whole, key])}>Show all {g.rows.length}</button>
            )}
          </section>
        );
      })}
      <FilePanel entry={panel} open={open && !!panel} onOpenChange={setOpen} />
    </>
  );
}

function FileTable({ rows, chosen, onChoose, onOpen, dateLabel }: { rows: FileRow[]; chosen: string[]; onChoose: (ref: string, on: boolean) => void; onOpen: (ref: string) => void; dateLabel: string }) {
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
            <th>{dateLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => <Row key={r.key} row={r} chosen={chosen.includes(r.entry.ref)} onChoose={onChoose} onOpen={onOpen} />)}
        </tbody>
      </table>
    </div>
  );
}

function Row({ row: { entry, places }, chosen, onChoose, onOpen }: { row: FileRow; chosen: boolean; onChoose: (ref: string, on: boolean) => void; onOpen: (ref: string) => void }) {
  const L = useLookups();
  const { file } = entry;
  const Icon = file.type.startsWith('image/') ? ImageIcon : FileText;
  const [first] = places;
  const jobs = [...new Set(places.flatMap((p) => (p.jobId ? [p.jobId] : [])))];
  return (
    <tr>
      <td><input type="checkbox" checked={chosen} onChange={(e) => onChoose(entry.ref, e.target.checked)} aria-label={`Choose ${file.name}`} /></td>
      <td className="bt-wrap">
        <button type="button" className="inline-flex max-w-full items-center gap-1.5 text-left font-medium text-primary hover:underline" onClick={() => onOpen(entry.ref)}>
          <Icon size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-all">{file.name}</span>
        </button>
      </td>
      <td className="bt-wrap">
        {first ? (
          <>
            <Link to={first.href} className="text-primary hover:underline">{first.label}</Link>
            {places.length > 1 && <span className="text-xs text-muted-foreground"> and {places.length - 1} more</span>}
            {(first.link || (first.partyId && first.partyId !== first.record.id)) && (
              <div className="text-xs text-muted-foreground">{[first.link && places.length === 1 && 'Linked', first.partyId && L.party.get(first.partyId)?.name].filter(Boolean).join(' · ')}</div>
            )}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">Not linked</span>
        )}
      </td>
      <td className="bt-wrap">{jobs.map((j) => L.job.get(j)?.name).join(', ')}</td>
      <td><span className="flex max-w-[8rem] flex-wrap gap-1">{/* a definite width, so a long tag truncates instead of widening the table */}{entry.tags.map((t) => <TagPill key={t.id} tag={t} />)}</span></td>
      <td className="num whitespace-nowrap">{fileSize(file.size)}</td>
      <td className="whitespace-nowrap">{file.uploaded ? fmtDate(file.uploaded) : ''}</td>
    </tr>
  );
}
