import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Image as ImageIcon, Plug, RefreshCw } from 'lucide-react';
import { SearchInput } from '../../components/Detail';
import { PageHeader } from '../../components/Layout';
import { Segmented, useRememberedChoice } from '../../components/DocLayout';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fileSize } from '../../files';
import { fmtDate, plural } from '../../model';
import type { StatusReply } from '../../files-server/api';
import { linkedGroups, tagGroups, type FileEntry, type FileRow } from './files';
import { useFileEntries } from './useFileEntries';
import type { FilesDb } from './types';
import { FilePanel } from './FilePanel';
import { ChosenFiles, TagPill } from './Tagging';
import { FoldersView } from './FoldersView';
import { askFiles, FilesFailure, hasFilesService, useFilesAdmin } from './client';
import { DropboxPlace } from './dropbox';
import { useFreshNames } from './useFreshNames';
import { FolderReport, FolderReportButton } from './FolderReport';

/** Rows drawn per group until Show all: about 200 rows (four groups) draw in 80 ms, 2,000 would take several times that. */
const GROUP_ROWS = 50;

const SOURCES = [
  { id: 'dropbox', label: 'Dropbox' },
  { id: 'stored', label: 'BuildTrack storage' },
] as const;
type Source = (typeof SOURCES)[number]['id'];

const LISTS = [
  { id: 'linked', label: 'Linked to' },
  { id: 'tags', label: 'Tags' },
] as const;
const DROPBOX_VIEWS = [{ id: 'folders', label: 'Folders' }, ...LISTS] as const;
type View = (typeof DROPBOX_VIEWS)[number]['id'];

/**
 * Files from two sources. Dropbox: the chosen folders to browse and search (Folders), and its
 * tagged or linked files under their records or tags. BuildTrack storage: every stored file, under
 * the records it's on or linked to, or under its tags. Either side: choose files to tag or link,
 * and a side panel.
 */
export function FilesPage() {
  const [source, setSource] = useRememberedChoice<Source>('buildtrack-files-source', ['dropbox', 'stored'], hasFilesService ? 'dropbox' : 'stored');
  const [view, setView] = useRememberedChoice<View>('buildtrack-files-view', ['folders', 'linked', 'tags'], 'linked');
  const [q, setQ] = useState('');
  const { entries } = useFileEntries();
  const stored = useMemo(() => entries.filter((e) => !e.dropbox), [entries]);
  const dropbox = useMemo(() => entries.filter((e) => e.dropbox), [entries]);
  useFreshNames(dropbox.map((e) => e.ref));
  const list = view === 'folders' ? 'linked' : view; // the storage side has no Folders
  return (
    <div className="page scroll">
      <PageHeader title="Files" />
      <div className="detail">
        <div className="toolbar flex-wrap">
          <Segmented label="Files from" options={[...SOURCES]} value={source} onChange={(s) => (setSource(s), setQ(''))} />
        </div>
        {source === 'dropbox' ? (
          <DropboxSide view={view} setView={setView} q={q} setQ={setQ} entries={dropbox} />
        ) : stored.length === 0 ? (
          <div className="card b-empty mt-4"><p>Files attached to bills, bid packages and bids, and signed copies of proposals and change orders, show here. Attach one on any of those pages, then tag it and link it to any job, person, company or document.</p></div>
        ) : (
          <>
            <div className="toolbar mt-3 flex-wrap">
              <Segmented label="Show files by" options={[...LISTS]} value={list} onChange={setView} />
              <SearchInput compact value={q} onChange={setQ} placeholder="Search files" />
            </div>
            <GroupedFiles entries={stored} view={list} q={q} dateLabel="Added" />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The Dropbox side: whether there is a Dropbox to show (live app, connected, folders chosen), a
 * notice when the connection is refused or passing trouble, and the views. Everyone sees the
 * notice; owners and admins also get the button the status offers (Connect again, or Try again).
 */
function DropboxSide({ view, setView, q, setQ, entries }: { view: View; setView: (v: View) => void; q: string; setQ: (q: string) => void; entries: FileEntry[] }) {
  const admin = useFilesAdmin();
  const [status, setStatus] = useState<StatusReply>();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!hasFilesService) return;
    let live = true;
    setFailure('');
    askFiles({ op: 'status' }).then((s) => live && setStatus(s), (e: Error) => live && setFailure(e.message));
    return () => {
      live = false;
    };
  }, [tries]);
  const reconnect = async () => {
    setBusy(true);
    try {
      window.location.assign((await askFiles({ op: 'start' })).url);
    } catch (e) {
      setFailure(e instanceof FilesFailure ? e.message : String(e));
      setBusy(false);
    }
  };

  if (!hasFilesService) return <div className="card b-empty mt-4"><p>Connect Dropbox on the live app.</p></div>;
  if (failure && !status) return <Notice text={failure} action={<button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}><RefreshCw size={14} /> Try again</button>} />;
  if (!status) return <p role="status" className="mt-4 text-sm text-muted-foreground">Checking the Dropbox connection…</p>;
  if (!status.configured) return <div className="card b-empty mt-4"><p>This BuildTrack has no Dropbox app set up yet. Whoever runs it adds DROPBOX_APP_KEY, DROPBOX_APP_SECRET and FILES_TOKEN_KEY to its settings (docs/files.md).</p></div>;
  const c = status.connection;
  if (!c) {
    return (
      <div className="card b-empty mt-4">
        <p>Dropbox isn't connected. {admin ? <Link className="text-primary hover:underline" to="/settings?section=files">Connect it in Settings → Files.</Link> : 'An owner or admin can connect it in Settings → Files.'}</p>
      </div>
    );
  }
  const problem = status.problem;
  const refused = problem?.fix === 'reconnect';
  const blocked = !!problem && problem.fix !== 'retry'; // refused, or the server can't open the connection: nothing to list
  return (
    <>
      {problem && (
        <Notice
          title={refused ? 'Dropbox is no longer connected' : undefined}
          text={problem.message}
          action={refused
            ? admin && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reconnect()}><Plug size={14} /> {busy ? 'Opening Dropbox…' : 'Connect again'}</button>
            : <button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}><RefreshCw size={14} /> Try again</button>}
        />
      )}
      {failure && status && <p role="alert" className="mt-3 text-sm text-destructive">{failure}</p>}
      <div className="toolbar mt-3 flex-wrap">
        <Segmented label="Show files by" options={[...DROPBOX_VIEWS]} value={view} onChange={(v) => (setView(v), setQ(''))} />
        <SearchInput compact value={q} onChange={setQ} placeholder={view === 'folders' ? 'Search Dropbox' : 'Search files'} />
        {!blocked && c.roots.jobs && !checking && <FolderReportButton onOpen={() => setChecking(true)} />}
      </div>
      {checking && !blocked && <FolderReport roots={c.roots} onClose={() => setChecking(false)} />}
      {view === 'folders' ? (
        blocked ? null : <FoldersView key={tries} q={q} account={c.account.name} clearSearch={() => setQ('')} />
      ) : entries.length === 0 ? (
        <div className="card b-empty mt-4"><p>Dropbox files you tag or link to a job, person, company or document show here. Find them under Folders.</p></div>
      ) : (
        <GroupedFiles entries={entries} view={view} q={q} dateLabel="Modified" />
      )}
    </>
  );
}

function Notice({ title, text, action }: { title?: string; text: string; action?: React.ReactNode }) {
  return (
    <div role="alert" className="mt-4 space-y-2 rounded-md border border-[var(--warning)] p-3 text-sm">
      {title && <p className="font-medium">{title}</p>}
      <p>{text}</p>
      {action}
    </div>
  );
}

/** Files under the records they're on or linked to, or under their tags; search, choose files to tag or link, and a side panel. */
function GroupedFiles({ entries, view, q, dateLabel }: { entries: FileEntry[]; view: 'linked' | 'tags'; q: string; dateLabel: string }) {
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
      <FilePanel entry={panel} open={open && !!panel} onOpenChange={setOpen} onShow={setShown} />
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
        {entry.dropbox && <DropboxPlace facts={entry.dropbox} />}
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
