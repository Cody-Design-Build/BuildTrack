// Settings → Files → Dropbox: the company's one Dropbox connection. Owners and admins connect it,
// choose the folders BuildTrack may show, and disconnect; everyone sees who it's connected as, what
// kind of Dropbox it is, and can test it. The work is the Files service's (./client.ts).
import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Folder as FolderIcon, Link2, Plug, RefreshCw, Unplug } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { Modal } from '../../components/Page';
import { useStore } from '../../store';
import { fmtDate } from '../../model';
import { ROOT_KINDS, type Folder, type FoldersReply, type RootKind, type Space, type StatusReply, type TestReply } from '../../files-server/api';
import { askFiles, askListed, hasFilesService, rememberedListing, stopWarming, useFilesAdmin, warmListing } from './client';

const ROOT_LABELS: Record<RootKind, { label: string; note: string }> = {
  jobs: { label: 'Jobs', note: 'Required: the folder that holds a folder for each job' },
  customers: { label: 'Customers', note: 'Optional' },
  vendors: { label: 'Vendors', note: 'Optional' },
  company: { label: 'Company', note: 'Optional: insurance, licences, templates' },
};

const spaceLabel = (s: Space) =>
  s.kind === 'personal' ? 'Personal Dropbox' : s.kind === 'team-space' ? `Team space${s.team ? `: ${s.team}` : ''}` : `Dropbox team${s.team ? `: ${s.team}` : ''} (team folders inside each member's folder)`;

export function DropboxSettings() {
  return hasFilesService ? <Connection /> : (
    <SettingsCard title="Dropbox" note="Show the company's Dropbox folders in BuildTrack.">
      <p className="text-sm">Connect Dropbox on the live app.</p>
    </SettingsCard>
  );
}

function Connection() {
  const admin = useFilesAdmin();
  const { db } = useStore();
  const [status, setStatus] = useState<StatusReply>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState<TestReply>();
  const [picking, setPicking] = useState<RootKind>();

  /** Runs one request, showing its problem if it fails; a status reply replaces what's shown. */
  const run = useCallback(async <T,>(what: string, ask: () => Promise<T>, then?: (r: T) => void) => {
    setBusy(what);
    setProblem('');
    try {
      const r = await ask();
      if (r && typeof r === 'object' && 'configured' in r) setStatus(r as unknown as StatusReply);
      then?.(r);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    void run('load', () => askFiles({ op: 'status' }));
  }, [run]);

  const c = status?.connection;
  const who = (email: string) => db.team.find((t) => t.email?.toLowerCase() === email.toLowerCase())?.name || email || 'someone';
  const connect = () => run('connect', () => askFiles({ op: 'start' }), (r) => window.location.assign(r.url));
  const disconnect = () => {
    if (!confirm('Disconnect Dropbox? BuildTrack stops showing its folders until someone connects again. Tags and links on files stay.')) return;
    setTest(undefined);
    void run('disconnect', () => askFiles({ op: 'disconnect' }), (r) => r.warning && setProblem(r.warning));
  };
  const choose = (kind: RootKind, folder: Folder | null) => {
    if (!c) return;
    const ids = Object.fromEntries(ROOT_KINDS.map((k) => [k, c.roots[k]?.id ?? '']));
    ids[kind] = folder?.id ?? '';
    setPicking(undefined);
    setTest(undefined);
    void run('roots', () => askFiles({ op: 'roots', roots: ids }));
  };

  return (
    <SettingsCard title="Dropbox" note="Show the company's Dropbox folders in BuildTrack. One connection for the whole company: everyone sees what that Dropbox account can see, inside the folders chosen here.">
      {!status && !problem && <p role="status" className="text-sm text-muted-foreground">Checking the connection…</p>}
      {status && !status.configured && !c && (
        <p className="text-sm">This BuildTrack has no Dropbox app set up yet. Whoever runs it adds DROPBOX_APP_KEY, DROPBOX_APP_SECRET and FILES_TOKEN_KEY to its settings (docs/files.md).</p>
      )}

      {status?.configured && !c && (admin ? (
        <div className="space-y-3">
          <p className="text-sm">Connect with an admin or shared office Dropbox account that can see every job folder. BuildTrack acts as that account, so if it loses access to a folder, so does everyone here.</p>
          <p className="text-sm text-muted-foreground">Dropbox opens and asks you to allow BuildTrack. Sign in there as the account you want to connect.</p>
          <button type="button" className="btn primary" disabled={!!busy} onClick={connect}><Plug size={14} /> {busy === 'connect' ? 'Opening Dropbox…' : 'Connect Dropbox'}</button>
        </div>
      ) : (
        <p className="text-sm">Dropbox isn't connected. An owner or admin can connect it here.</p>
      ))}

      {c && (
        <div className="space-y-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" aria-label="Dropbox connection">
            <dt className="text-muted-foreground">Connected as</dt>
            <dd className="min-w-0 break-words">{c.account.name}{c.account.email && <span className="text-muted-foreground"> · {c.account.email}</span>}</dd>
            <dt className="text-muted-foreground">Account</dt>
            <dd>{spaceLabel(c.space)}</dd>
            <dt className="text-muted-foreground">Connected</dt>
            <dd>{fmtDate(c.connectedAt)} by {who(c.connectedBy)}</dd>
          </dl>
          {status?.problem && (
            <div role="alert" className="space-y-2 rounded-md border border-[var(--warning)] p-3 text-sm">
              <p>{status.problem.message}</p>
              {status.problem.fix === 'reconnect'
                ? admin && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={connect}><Plug size={14} /> Connect again</button>
                : <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run('load', () => askFiles({ op: 'status' }))}><RefreshCw size={14} /> {busy === 'load' ? 'Trying…' : 'Try again'}</button>}
            </div>
          )}

          <div>
            <h3 className="mb-1 text-sm font-medium">Folders BuildTrack shows</h3>
            <ul className="flex flex-col divide-y" aria-label="Dropbox folders">
              {ROOT_KINDS.map((kind) => {
                const root = c.roots[kind];
                const checked = test?.roots.find((r) => r.kind === kind);
                return (
                  <li key={kind} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 grow">
                      <div className="text-sm font-medium">{ROOT_LABELS[kind].label}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {root ? (checked?.path || root.path) : ROOT_LABELS[kind].note}
                        {checked && (checked.ok ? ' · reachable' : ` · ${checked.problem}`)}
                      </div>
                    </div>
                    {admin && (
                      <>
                        {root && kind !== 'jobs' && <button type="button" className="btn btn-sm" aria-label={`Clear ${ROOT_LABELS[kind].label} folder`} disabled={!!busy} onClick={() => choose(kind, null)}>Clear</button>}
                        <button type="button" className="btn btn-sm" aria-label={`Choose ${ROOT_LABELS[kind].label} folder`} disabled={!!busy || (kind !== 'jobs' && !c.roots.jobs)} onClick={() => setPicking(kind)}>
                          <FolderIcon size={14} /> {root ? 'Change' : 'Choose'}
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {admin && !c.roots.jobs && <p className="form-note mt-1">Choose the Jobs folder first.</p>}
          </div>

          <div className="row-end gap-2">
            {test && <span role="status" className="mr-auto text-sm text-muted-foreground">Dropbox answered as {test.account} in {(test.ms / 1000).toFixed(1)} s</span>}
            <button type="button" className="btn" disabled={!!busy} onClick={() => run('test', () => askFiles({ op: 'test' }), setTest)}><Link2 size={14} /> {busy === 'test' ? 'Testing…' : 'Test'}</button>
            {admin && <button type="button" className="btn" disabled={!!busy} onClick={disconnect}><Unplug size={14} /> {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}</button>}
          </div>
        </div>
      )}

      {problem && <p role="alert" className="mt-3 text-sm text-destructive">{problem}</p>}
      {picking && <FolderPicker kind={picking} onChoose={(f) => choose(picking, f)} onClose={() => setPicking(undefined)} />}
    </SettingsCard>
  );
}

/**
 * Browse the connected Dropbox's folders, by id, and choose one: Use on its row, or open it and
 * Use it from inside. Folders already seen, and the one the pointer rests on, show at once.
 */
function FolderPicker({ kind, onChoose, onClose }: { kind: RootKind; onChoose: (f: Folder) => void; onClose: () => void }) {
  const [trail, setTrail] = useState<Folder[]>([]);
  const at = trail[trail.length - 1];
  const folder = at?.id ?? '';
  const [here, setHere] = useState<FoldersReply | undefined>(() => rememberedListing({ op: 'folders', folder: '' }));
  const [problem, setProblem] = useState('');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let live = true;
    setHere(rememberedListing({ op: 'folders', folder }));
    setProblem('');
    setFilter('');
    askListed({ op: 'folders', folder })
      .then((r) => live && setHere(r))
      .catch((e: Error) => live && setProblem(e.message));
    return () => {
      live = false;
    };
  }, [folder]);

  const label = ROOT_LABELS[kind].label;
  const words = filter.trim().toLowerCase();
  const shown = here ? (words ? here.folders.filter((f) => f.name.toLowerCase().includes(words)) : here.folders) : [];
  const open = (f: Folder) => setTrail([...trail, f]);
  return (
    <Modal title={`Choose the ${label} folder`} onClose={onClose}>
      <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
        <button type="button" className="btn btn-sm" onClick={() => setTrail([])}>Dropbox</button>
        {trail.map((f, i) => (
          <span key={f.id} className="flex items-center gap-1">
            <ChevronRight size={14} className="text-muted-foreground" />
            <button type="button" className="btn btn-sm" onClick={() => setTrail(trail.slice(0, i + 1))}>{f.name}</button>
          </span>
        ))}
      </nav>
      {here && here.folders.length > 8 && (
        <input type="search" className="input" placeholder={`Filter ${here.folders.length} folders`} aria-label="Filter folders" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {!here && !problem && <p role="status" className="text-sm text-muted-foreground">Loading folders…</p>}
      {here && (
        <ul className="flex max-h-80 flex-col overflow-y-auto" aria-label="Folders">
          {shown.map((f) => (
            <li key={f.id} className="group flex items-center gap-1 rounded-md hover:bg-muted">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
                title={`Open ${f.name}`}
                onPointerEnter={() => warmListing({ op: 'folders', folder: f.id })}
                onPointerLeave={stopWarming}
                onFocus={() => warmListing({ op: 'folders', folder: f.id })}
                onClick={() => open(f)}
              >
                <FolderIcon size={14} className="shrink-0 text-muted-foreground" /> <span className="truncate">{f.name}</span>
                <ChevronRight size={14} className="ml-auto shrink-0 text-muted-foreground" />
              </button>
              <button type="button" className="btn btn-sm mr-1 opacity-70 group-hover:opacity-100 focus:opacity-100" aria-label={`Use ${f.name}`} onClick={() => onChoose(f)}>Use</button>
            </li>
          ))}
          {!here.folders.length && <li className="px-2 py-1.5 text-sm text-muted-foreground">No folders inside.</li>}
          {here.folders.length > 0 && !shown.length && <li className="px-2 py-1.5 text-sm text-muted-foreground">No folder here matches “{filter.trim()}”.</li>}
        </ul>
      )}
      <div className="row-end">
        <button type="button" className="btn primary" disabled={!at || !here} onClick={() => here && at && onChoose(here.folder)}>
          {at ? `Use ${at.name}` : 'Use a folder from the list'}
        </button>
      </div>
    </Modal>
  );
}
