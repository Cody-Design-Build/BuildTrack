import { retainedCollections } from "../seed";
// Settings → Data: clean Backups & Recovery screen (instant backup, named checkpoints,
// automatic hourly/daily restore points from History, and admin-gated restore/reset).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Cloud,
  Download,
  HardDrive,
  History,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useHistorySource, useStore } from '../store';
import { readBackup } from '../seed';
import type { BackupCheckpoint, Db } from '../data';
import { installedPlugins } from '../plugins/registry';
import { cloud, hasPartialRecords, signedInAccount } from '../cloud';
import { fileSize, getFile, MISSING_FILE, putFile } from '../files';
import { useIsAdmin } from '../lib/useIsAdmin';
import { meOf, uid } from '../model';
import {
  backupFilename,
  buildRestorePoints,
  diffBackupSummary,
  mergeCheckpointsOnRestore,
  readHistoryForBackups,
  reconstructDbAtSeq,
  summarizeDbCounts,
  type RestorePoint,
} from '../core/history/backups';
import type { ResolvedEntry } from '../core/history/source';
import { SettingsCard } from './SettingsCard';
import { cn } from '@/lib/utils';

type Table = { key: string; label: string; what: string };

/** Core's lists. Each plugin describes its own (`collectionNotes`); kept for Changes page labels. */
const TABLES: (Table & { key: keyof Db })[] = [
  { key: 'people', label: 'people', what: 'People (first/last name, email, phone, address, notes) — one record per real person' },
  { key: 'accounts', label: 'accounts', what: 'Households, companies, vendors and other organisations (name, types, phone, email, address, trade, notes)' },
  { key: 'memberships', label: 'account memberships', what: 'Which people belong to which accounts, with their title and whether they are the main contact' },
  { key: 'jobLinks', label: 'job links', what: 'Which people and accounts are involved in each job, and their role (Customer, Architect, Subcontractor…)' },
  { key: 'jobs', label: 'jobs', what: 'Jobs (name, site address, status, contract total, dates)' },
  { key: 'budgets', label: 'budgets', what: 'Proposals and change orders per job (number, title, status, who it is addressed to, notes)' },
  { key: 'budgetLines', label: 'budget lines', what: 'Line items of each budget (group, cost code, cost type, vendor, qty, unit cost, markup)' },
  { key: 'costCodes', label: 'cost codes', what: 'Job-costing codes that budget lines and expenses are recorded against' },
  { key: 'expenses', label: 'expenses', what: 'Money spent per job and cost code, optionally linked to a budget line' },
  { key: 'invoices', label: 'invoices', what: 'Progress invoices per job: which approved budgets they bill, percent complete to date per line, status and dates' },
  { key: 'bills', label: 'bills', what: 'Bills from vendors and subcontractors per job: their invoice number, dates, charges by cost code, status and attachments' },
  { key: 'payments', label: 'payments', what: 'Money received against invoices and paid out against bills (date, amount, method, check or reference number, notes)' },
];
const LAST: (Table & { key: keyof Db })[] = [
  { key: 'notes', label: 'notes', what: 'The log on jobs, people, companies and documents: calls, emails, meetings, site visits, decisions and notes, each linked to the records it is about' },
  { key: 'abouts', label: 'abouts', what: 'A short summary of where things stand on a job, person or company, with the notes it was drawn from and its version' },
  { key: 'documentBundles', label: 'document template versions', what: 'Each uploaded version of the company\'s document templates: its number, note, who made it and when, and which file each path of the kit is' },
  { key: 'bundleFiles', label: 'document template files', what: 'The templates, stylesheets, images and fonts of those versions, one record per distinct file (an image or font is a stored file)' },
  { key: 'backupCheckpoints', label: 'backup checkpoints', what: 'Named workspace backup checkpoints saved from Settings → Data' },
  { key: 'activity', label: 'activity', what: 'Document events shown in the Home feed' },
  { key: 'team', label: 'team', what: 'Your own team members' },
];

/** Every installed plugin's lists, on or off, in plain words. The Changes page labels record types with it. */
export function dataLists(): Table[] {
  const tables: Table[] = [...TABLES, ...LAST];
  for (const n of installedPlugins().flatMap((p) => p.collectionNotes ?? [])) {
    const after = n.after ? tables.findIndex((t) => t.key === n.after) : -1;
    tables.splice(after < 0 ? tables.length - LAST.length : after + 1, 0, n);
  }
  return tables;
}

type Notice = { kind: 'ok' | 'error'; text: string };

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatRestorePointTime(point: RestorePoint): string {
  const ms = Date.parse(point.at);
  if (Number.isNaN(ms)) return point.at;
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  if (point.granularity === 'hourly') {
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (sameDay) return `Today, ${time}`;
    if (isYesterday) return `Yesterday, ${time}`;
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function confirmRestoreMessage(label: string, currentDb: Db, targetDb: Db): string {
  const diff = diffBackupSummary(currentDb, targetDb);
  const scope = cloud
    ? 'This replaces your company’s shared data for everyone on the team.'
    : 'This replaces all current data in this browser.';
  const changes = diff.lines.length ? `\n\nChanges:\n• ${diff.lines.join('\n• ')}` : '\n\nRecord counts are unchanged (field values may differ).';
  return `Restore workspace to ${label}?\n\n${scope}${changes}\n\nYour named checkpoints are kept, and this restore is logged in History so it can be undone.`;
}

export function DataSettings() {
  if (hasPartialRecords()) {
    return <SettingsCard title="Backups"><p className="text-sm">Backups and recovery require access to the full workspace.</p></SettingsCard>;
  }
  return <WorkspaceDataSettings />;
}

function WorkspaceDataSettings() {
  const { db, update, reset } = useStore();
  const historySource = useHistorySource();
  const isAdmin = useIsAdmin();
  const fileRef = useRef<HTMLInputElement>(null);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [creatingCheckpoint, setCreatingCheckpoint] = useState(false);
  const [checkpointName, setCheckpointName] = useState('');
  const [checkpointNote, setCheckpointNote] = useState('');
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Automatic hourly & daily restore points from History
  const [historyEntries, setHistoryEntries] = useState<ResolvedEntry[]>([]);
  const [historyTruncated, setHistoryTruncated] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [restoreTab, setRestoreTab] = useState<'all' | 'hourly' | 'daily'>('all');

  const retained = isAdmin ? retainedCollections(db) : [];
  const counts = useMemo(() => summarizeDbCounts(db), [db]);
  const checkpoints = useMemo(
    () => [...(db.backupCheckpoints ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [db.backupCheckpoints],
  );

  const loadRestorePoints = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError('');
    try {
      const { entries, truncated } = await readHistoryForBackups(historySource);
      setHistoryEntries(entries);
      setHistoryTruncated(truncated);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Could not load change history.');
    } finally {
      setLoadingHistory(false);
    }
  }, [historySource]);

  useEffect(() => {
    void loadRestorePoints();
  }, [loadRestorePoints]);

  const allRestorePoints = useMemo(() => buildRestorePoints(historyEntries), [historyEntries]);
  const hourlyPoints = useMemo(() => allRestorePoints.filter((p) => p.granularity === 'hourly'), [allRestorePoints]);
  const dailyPoints = useMemo(() => allRestorePoints.filter((p) => p.granularity === 'daily'), [allRestorePoints]);
  const visiblePoints =
    restoreTab === 'hourly' ? hourlyPoints : restoreTab === 'daily' ? dailyPoints : allRestorePoints;

  const handleDownloadCurrent = () => {
    downloadJson(backupFilename(new Date()), db);
    setNotice({ kind: 'ok', text: 'Downloaded current workspace backup.' });
  };

  const handleRestoreFile = async (file: File) => {
    if (!isAdmin) return;
    setNotice(null);
    try {
      const next = readBackup(await file.text());
      if (!window.confirm(confirmRestoreMessage(`"${file.name}"`, db, next))) return;
      update((cur) => mergeCheckpointsOnRestore(cur, next));
      setNotice({ kind: 'ok', text: `Restored backup from ${file.name}.` });
    } catch {
      setNotice({
        kind: 'error',
        text: 'That file is not a valid BuildTrack backup, or it was saved before BuildTrack went live.',
      });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleCreateCheckpoint = async () => {
    if (!isAdmin) return;
    const trimmedName = checkpointName.trim();
    if (!trimmedName) return;
    setSavingCheckpoint(true);
    setNotice(null);
    try {
      const nowIso = new Date().toISOString();
      const fileId = uid('bk');
      const filename = backupFilename(nowIso, trimmedName);
      const snapshotPayload = JSON.stringify(db, null, 2);
      const blob = new Blob([snapshotPayload], { type: 'application/json' });
      await putFile(fileId, blob);

      const actor = signedInAccount()?.name || meOf(db)?.name || 'Admin';
      const checkpoint: BackupCheckpoint = {
        id: uid('cp'),
        name: trimmedName,
        ...(checkpointNote.trim() ? { note: checkpointNote.trim() } : {}),
        createdAt: nowIso,
        createdBy: actor,
        counts: summarizeDbCounts(db),
        file: {
          fileId,
          name: filename,
          type: 'application/json',
          size: blob.size,
          uploaded: nowIso,
        },
      };

      update((d) => ({ ...d, backupCheckpoints: [checkpoint, ...(d.backupCheckpoints ?? [])] }));
      setCheckpointName('');
      setCheckpointNote('');
      setCreatingCheckpoint(false);
      setNotice({ kind: 'ok', text: `Saved checkpoint "${trimmedName}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not save checkpoint.' });
    } finally {
      setSavingCheckpoint(false);
    }
  };

  const handleDownloadCheckpoint = async (cp: BackupCheckpoint) => {
    setBusyId(`dl:${cp.id}`);
    setNotice(null);
    try {
      const blob = await getFile(cp.file.fileId);
      if (!blob) {
        setNotice({ kind: 'error', text: `${cp.file.name} ${MISSING_FILE}` });
        return;
      }
      const parsed = readBackup(await blob.text());
      downloadJson(cp.file.name, parsed);
      setNotice({ kind: 'ok', text: `Downloaded checkpoint "${cp.name}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not download checkpoint.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreCheckpoint = async (cp: BackupCheckpoint) => {
    if (!isAdmin) return;
    setBusyId(`rs:${cp.id}`);
    setNotice(null);
    try {
      const blob = await getFile(cp.file.fileId);
      if (!blob) {
        setNotice({ kind: 'error', text: `${cp.file.name} ${MISSING_FILE}` });
        return;
      }
      const target = readBackup(await blob.text());
      if (!window.confirm(confirmRestoreMessage(`checkpoint "${cp.name}"`, db, target))) return;
      update((cur) => mergeCheckpointsOnRestore(cur, target));
      setNotice({ kind: 'ok', text: `Restored workspace to checkpoint "${cp.name}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not restore checkpoint.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCheckpoint = (cp: BackupCheckpoint) => {
    if (!isAdmin) return;
    if (!window.confirm(`Delete checkpoint "${cp.name}"? This only removes the saved snapshot, not your live data.`)) return;
    update((d) => ({ ...d, backupCheckpoints: (d.backupCheckpoints ?? []).filter((x) => x.id !== cp.id) }));
    setNotice({ kind: 'ok', text: `Deleted checkpoint "${cp.name}".` });
  };

  const handleDownloadRestorePoint = (point: RestorePoint) => {
    setBusyId(`dl:${point.id}`);
    setNotice(null);
    try {
      const snapshot = reconstructDbAtSeq(db, historyEntries, point.seq);
      const filename = backupFilename(point.at);
      downloadJson(filename, snapshot);
      setNotice({ kind: 'ok', text: `Downloaded backup from ${formatRestorePointTime(point)} (${filename}).` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not build restore point.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRestorePoint = (point: RestorePoint) => {
    if (!isAdmin) return;
    setBusyId(`rs:${point.id}`);
    setNotice(null);
    try {
      const target = reconstructDbAtSeq(db, historyEntries, point.seq);
      if (!window.confirm(confirmRestoreMessage(formatRestorePointTime(point), db, target))) return;
      update((cur) => mergeCheckpointsOnRestore(cur, target));
      setNotice({ kind: 'ok', text: `Restored workspace to ${formatRestorePointTime(point)}.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not restore point.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      {cloud && !isAdmin && (
        <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          <Lock className="mt-0.5 size-4 shrink-0 text-foreground" />
          <div>
            <span className="font-medium text-foreground">Download-only access.</span>{' '}
            You can download any current or historical backup. Saving checkpoints, restoring data, and resetting the
            workspace are limited to <span className="font-medium text-foreground">Owners and Admins</span> — manage
            roles in{' '}
            <Link to="/settings?section=members" className="font-medium text-primary underline underline-offset-4">
              Settings → Members
            </Link>
            .
          </div>
        </div>
      )}

      {notice && (
        <div
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-sm',
            notice.kind === 'ok'
              ? 'border-transparent bg-[var(--success-soft)] text-[var(--success-strong)]'
              : 'border-destructive/30 bg-destructive/10 text-destructive',
          )}
        >
          {notice.kind === 'ok' && <CheckCircle2 className="size-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {isAdmin && <SettingsCard
        title="Retained collections" note="Turning off a module keeps its records. Collections without a current module are listed here by name and count."
      >
        {retained.length ? retained.map(r => <div key={r.key} className="flex justify-between gap-4 py-1 text-sm"><span>{r.key} · {r.owner ? r.owner + " (off)" : "No registered module"}</span><strong>{r.count}</strong></div>) : <p className="text-sm">No inactive collections contain records.</p>}
      </SettingsCard>}
      <SettingsCard
        title="Backups"
        note={
          cloud
            ? 'Your company’s workspace is synced online in real time. Download a JSON backup anytime, or save a named checkpoint before major changes.'
            : 'This workspace is stored locally in this browser. Download a backup file to keep a copy on disk or move it to another computer.'
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">Backups and checkpoints exclude private Crew records. Restoring a backup leaves Crew hours, assignments and payroll unchanged.</p>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Jobs</div>
                <div className="text-base font-semibold tabular-nums">{counts.jobs}</div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Companies</div>
                <div className="text-base font-semibold tabular-nums">{counts.accounts}</div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">People</div>
                <div className="text-base font-semibold tabular-nums">{counts.people}</div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Documents</div>
                <div className="text-base font-semibold tabular-nums">{counts.documents}</div>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground ring-1 ring-border">
              {cloud ? <Cloud className="size-3.5 text-primary" /> : <HardDrive className="size-3.5 text-primary" />}
              {cloud ? 'Cloud synced' : 'Local browser'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn primary" onClick={handleDownloadCurrent}>
              <Download className="size-4" />
              Download backup
            </button>
            {isAdmin && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setCreatingCheckpoint((v) => !v)}
                >
                  <BookmarkPlus className="size-4" />
                  Save checkpoint
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => e.target.files?.[0] && void handleRestoreFile(e.target.files[0])}
                />
                <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                  <Upload className="size-4" />
                  Restore from file
                </button>
              </>
            )}
          </div>

          {isAdmin && creatingCheckpoint && (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                New named checkpoint
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Name</span>
                  <input
                    value={checkpointName}
                    onChange={(e) => setCheckpointName(e.target.value)}
                    placeholder="e.g. Before Q4 cleanup"
                    autoFocus
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span>Note (optional)</span>
                  <input
                    value={checkpointNote}
                    onChange={(e) => setCheckpointNote(e.target.value)}
                    placeholder="Short reason or milestone"
                  />
                </label>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={savingCheckpoint}
                  onClick={() => setCreatingCheckpoint(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm primary"
                  disabled={savingCheckpoint || !checkpointName.trim()}
                  onClick={() => void handleCreateCheckpoint()}
                >
                  {savingCheckpoint ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
                  {savingCheckpoint ? 'Saving…' : 'Save checkpoint'}
                </button>
              </div>
            </div>
          )}
        </div>
      </SettingsCard>

      <SettingsCard
        title="Named checkpoints"
        note="Pinned full snapshots you can download or roll back to anytime. Saved checkpoints stay intact even if you restore an older version."
      >
        {checkpoints.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
            No checkpoints saved yet.{' '}
            {isAdmin ? 'Click Save checkpoint above before imports or major changes.' : 'An owner or admin can save checkpoints here.'}
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {checkpoints.map((cp) => (
              <div key={cp.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                    <span className="truncate">{cp.name}</span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground">
                      {fileSize(cp.file.size)}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {formatDateTime(cp.createdAt)} · by {cp.createdBy} · {cp.counts.jobs} jobs, {cp.counts.accounts} companies, {cp.counts.people} people
                  </div>
                  {cp.note && <div className="text-xs text-muted-foreground/90">{cp.note}</div>}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyId !== null}
                    onClick={() => void handleDownloadCheckpoint(cp)}
                  >
                    {busyId === `dl:${cp.id}` ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                    Download
                  </button>
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyId !== null}
                        onClick={() => void handleRestoreCheckpoint(cp)}
                      >
                        {busyId === `rs:${cp.id}` ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
                        Restore
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`Delete checkpoint ${cp.name}`}
                        disabled={busyId !== null}
                        onClick={() => handleDeleteCheckpoint(cp)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title="Automatic restore points"
        note="Hourly snapshots for the last 48 hours and daily snapshots going further back — built automatically from your workspace’s change history."
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-md border bg-muted/30 p-0.5 text-xs" role="tablist">
              {(
                [
                  ['all', `All (${allRestorePoints.length})`],
                  ['hourly', `Hourly · 48h (${hourlyPoints.length})`],
                  ['daily', `Daily (${dailyPoints.length})`],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={restoreTab === tab}
                  onClick={() => setRestoreTab(tab)}
                  className={cn(
                    'rounded px-2.5 py-1 font-medium transition-colors',
                    restoreTab === tab
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Link
                to="/changes"
                className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                <History className="size-3.5" />
                Full change log
              </Link>
              <button
                type="button"
                className="btn btn-sm"
                disabled={loadingHistory}
                onClick={() => void loadRestorePoints()}
              >
                <RefreshCw className={cn('size-3.5', loadingHistory && 'animate-spin')} />
                Refresh
              </button>
            </div>
          </div>

          {historyError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {historyError}
            </div>
          )}

          {loadingHistory ? (
            <div className="flex items-center justify-center gap-2 rounded-lg border py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading restore points…
            </div>
          ) : visiblePoints.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              No restore points recorded yet. Hourly and daily points appear automatically as your team makes changes.
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {visiblePoints.map((point) => (
                <div key={point.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      <Clock className="size-3.5 shrink-0 text-muted-foreground" />
                      <span>{formatRestorePointTime(point)}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground">
                        {point.granularity === 'hourly' ? 'Hourly' : 'Daily'}
                      </span>
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {point.changeCount} change{point.changeCount === 1 ? '' : 's'}
                      {point.actors.length > 0 ? ` · ${point.actors.slice(0, 3).join(', ')}${point.actors.length > 3 ? ` +${point.actors.length - 3}` : ''}` : ''}
                      {point.summary ? ` · ${point.summary}` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyId !== null}
                      onClick={() => handleDownloadRestorePoint(point)}
                    >
                      <Download className="size-3.5" />
                      Download
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyId !== null}
                        onClick={() => handleRestorePoint(point)}
                      >
                        <RotateCcw className="size-3.5" />
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {historyTruncated && (
            <p className="text-xs text-muted-foreground">
              Showing restore points from the latest 3,000 recorded edits. Use named checkpoints to pin older milestones permanently.
            </p>
          )}
        </div>
      </SettingsCard>

      {isAdmin && (
        <SettingsCard
          title="Danger zone"
          note={
            cloud
              ? 'Resetting replaces your company’s shared data, for everyone on the team, with the built-in sample data. Save a checkpoint or download a backup first.'
              : 'Resetting replaces this browser’s local workspace with the built-in sample data.'
          }
        >
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              if (
                window.confirm(
                  cloud
                    ? 'Reset shared data to the sample data for everyone? Private Crew history will remain, but employee and job links may stop working.'
                    : 'Reset all local data to the sample data?',
                )
              ) {
                reset();
                setNotice({ kind: 'ok', text: 'Workspace reset to sample data.' });
              }
            }}
          >
            Reset sample data
          </button>
        </SettingsCard>
      )}
    </>
  );
}
