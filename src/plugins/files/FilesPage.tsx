import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Image as ImageIcon } from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import { fileUses, usePlugins } from '../registry';
import type { FileUse } from '../sdk';
import { fileGroups, usesOf } from './files';
import { FilePanel } from './FilePanel';

/** Rows drawn per kind until Show all: 2,000 rows take about 350 ms to draw, 200 about 45 ms. */
const GROUP_ROWS = 50;

/** Every stored file, grouped by the kind of record that holds it, with search and a side panel. */
export function FilesPage() {
  const { db } = useStore();
  const [q, setQ] = useState('');
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState<string[]>([]);
  const plugins = usePlugins();
  const uses = useMemo(() => fileUses(db), [db, plugins]);
  const groups = useMemo(() => fileGroups(db, uses, q), [db, uses, q]);
  const count = new Set(groups.flatMap((g) => g.uses.map((u) => u.file.fileId))).size;
  const panelUses = usesOf(uses, shown);
  const show = (fileId: string) => {
    setShown(fileId);
    setOpen(true);
  };
  return (
    <div className="page scroll">
      <PageHeader title="Files" />
      <div className="detail">
        {uses.length === 0 ? (
          <div className="card b-empty"><p>Files attached to bills, bid packages and bids, and signed copies of proposals and change orders, show here. Attach one on any of those pages.</p></div>
        ) : (
          <>
            <div className="toolbar flex-wrap">
              <SearchInput compact value={q} onChange={setQ} placeholder="Search files" />
              <span className="grow" />
              {count > 0 && <span className="muted small-text">{plural(count, 'file')}</span>}
            </div>
            {groups.length === 0 && <div className="card b-empty"><p>No files match “{q.trim()}”.</p></div>}
            {groups.map((g) => {
              const rows = whole.includes(g.kind) ? g.uses : g.uses.slice(0, GROUP_ROWS);
              return (
                <section key={g.kind}>
                  <div className="toolbar b-toolbar mt-6">
                    <h2 className="text-base font-semibold">{g.kind}</h2>
                    <span className="muted small-text">{g.uses.length}</span>
                  </div>
                  <FileTable uses={rows} onOpen={show} />
                  {rows.length < g.uses.length && (
                    <button type="button" className="btn btn-sm mt-2" onClick={() => setWhole([...whole, g.kind])}>Show all {g.uses.length}</button>
                  )}
                </section>
              );
            })}
          </>
        )}
      </div>
      <FilePanel file={panelUses[0]?.file} uses={panelUses} open={open && panelUses.length > 0} onOpenChange={setOpen} />
    </div>
  );
}

function FileTable({ uses, onOpen }: { uses: FileUse[]; onOpen: (fileId: string) => void }) {
  const L = useLookups();
  return (
    <div className="table-wrap">
      <table className="grid-table bt-table table-fixed">
        <colgroup>
          <col className="w-[34%]" />
          <col className="w-[24%]" />
          <col className="w-[22%]" />
          <col className="w-[8rem]" />
          <col className="w-[9rem]" />
        </colgroup>
        <thead>
          <tr>
            <th>File</th>
            <th>Attached to</th>
            <th>Job</th>
            <th className="num">Size</th>
            <th>Added</th>
          </tr>
        </thead>
        <tbody>
          {uses.map((u) => {
            const Icon = u.file.type.startsWith('image/') ? ImageIcon : FileText;
            return (
              <tr key={`${u.record.collection}:${u.record.id}:${u.file.fileId}`}>
                <td className="bt-wrap">
                  <button type="button" className="inline-flex max-w-full items-center gap-1.5 text-left font-medium text-primary hover:underline" onClick={() => onOpen(u.file.fileId)}>
                    <Icon size={14} className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all">{u.file.name}</span>
                  </button>
                </td>
                <td className="bt-wrap">
                  <Link to={u.href} className="text-primary hover:underline">{u.label}</Link>
                  {u.partyId && <div className="text-xs text-muted-foreground">{L.party.get(u.partyId)?.name}</div>}
                </td>
                <td className="bt-wrap">{u.jobId ? L.job.get(u.jobId)?.name : ''}</td>
                <td className="num whitespace-nowrap">{fileSize(u.file.size)}</td>
                <td className="whitespace-nowrap">{fmtDate(u.file.uploaded)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
