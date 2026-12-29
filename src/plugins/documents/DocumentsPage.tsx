// Unified Documents hub (/documents) and Job → Documents tab:
// 1. All (default): Proposals, Change Orders, Invoices, Bid Packages, Bills, and Packets in one
//    searchable, filterable table with Flat and By job grouping.
// 2. Packets: Packet list with filters and Flat / By job grouping.
// 3. Signed & Attached: Clean read-only ledger of all stored files from fileUses(db) — executed
//    contracts & packets, sent packet PDFs, vendor bills, bids, payment receipts, and others —
//    with 1-click Open / Download via getFile().
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Layers,
  LayoutList,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '../../components/Layout';
import { SearchInput } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, money, plural } from '../../model';
import { jobHref } from '../../urls';
import { isLinked, type Job, type StoredFile } from '../../data';
import { fileSize, getFile, MISSING_FILE } from '../../files';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, fileUses, usePlugins } from '../registry';
import type { FileUse } from '../sdk';
import { aboutRef, partsOf } from './packages';
import { NewPackageDialog, PACKAGE_STATUS_COLOR, PackageList } from './PackageList';
import type { DocumentsDb } from './types';

type HubView = 'all' | 'packets' | 'attached';

type AttachedCategoryId = 'executed' | 'sent-packets' | 'bills' | 'bids' | 'receipts' | 'other';

const ATTACHED_CATEGORIES: { id: AttachedCategoryId; label: string }[] = [
  { id: 'executed', label: 'Executed contracts & packets' },
  { id: 'sent-packets', label: 'Sent packets' },
  { id: 'bills', label: 'Vendor bills' },
  { id: 'bids', label: 'Bids' },
  { id: 'receipts', label: 'Payment receipts' },
  { id: 'other', label: 'Other' },
];

function categoryOf(kind: string): AttachedCategoryId {
  switch (kind) {
    case 'Signed proposals and change orders':
    case 'Executed packets':
      return 'executed';
    case 'Sent packets':
      return 'sent-packets';
    case 'Bills':
      return 'bills';
    case 'Bid packages':
    case 'Bids':
      return 'bids';
    case 'Payment receipts':
      return 'receipts';
    default:
      return 'other';
  }
}

function categoryLabel(id: AttachedCategoryId): string {
  return ATTACHED_CATEGORIES.find((c) => c.id === id)?.label ?? 'Other';
}

interface UnifiedDocRow {
  key: string;
  kind: string; // 'packet' | DocumentKind['id']
  typeLabel: string;
  name: string;
  subtitle?: string;
  executed?: boolean;
  jobId: string;
  jobName: string;
  party: string;
  date: string;
  status: string;
  color: string;
  amount?: number;
  href: string;
}

const GROUP_STORAGE_KEY = 'bt-docs-group-by-job';

function readRememberedGroup(): boolean {
  try {
    return localStorage.getItem(GROUP_STORAGE_KEY) === 'job';
  } catch {
    return false;
  }
}

function normalizeView(raw: string | null): HubView {
  if (raw === 'packets' || raw === 'packages') return 'packets';
  if (raw === 'attached') return 'attached';
  return 'all';
}

async function openStored(file: StoredFile, forceDownload = false): Promise<string | null> {
  const blob = await getFile(file.fileId);
  if (!blob) return `${file.name} ${MISSING_FILE}`;
  const url = URL.createObjectURL(blob);
  const link = Object.assign(window.document.createElement('a'), {
    href: url,
    ...(forceDownload || (!file.type.startsWith('image/') && file.type !== 'application/pdf')
      ? { download: file.name }
      : { target: '_blank', rel: 'noopener' }),
    hidden: true,
  });
  window.document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}

/** Shared hook building the unified rows (all DocumentRefs + all Packets), sorted newest first. */
function useUnifiedDocuments(jobId?: string): UnifiedDocRow[] {
  const { db } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const kindLabels = useMemo(() => new Map(kinds.map((k) => [k.id, k.label])), [kinds]);

  return useMemo(() => {
    const docRows: UnifiedDocRow[] = documentRefs(db, kinds, jobId ? { jobId } : {}).map((r) => ({
      key: `${r.kind}:${r.id}`,
      kind: r.kind,
      typeLabel: kindLabels.get(r.kind) ?? r.kind,
      name: r.title?.trim() || r.name,
      subtitle: r.title?.trim() ? r.name : undefined,
      jobId: r.jobId,
      jobName: L.job.get(r.jobId)?.name ?? 'Deleted job',
      party: r.partyId ? L.party.get(r.partyId)?.name ?? '' : '',
      date: r.date,
      status: r.status,
      color: r.color,
      amount: r.amount,
      href: r.href,
    }));

    const packetRows: UnifiedDocRow[] = db.packages
      .filter((p) => !jobId || p.jobId === jobId)
      .map((p) => {
        const about = aboutRef(db, kinds, p);
        const count = partsOf(db, p.id).length;
        return {
          key: `packet:${p.id}`,
          kind: 'packet',
          typeLabel: 'Packet',
          name: p.name,
          subtitle: about ? `With ${about.name}` : plural(count, 'part'),
          executed: !!p.signedCopy,
          jobId: p.jobId,
          jobName: L.job.get(p.jobId)?.name ?? 'Deleted job',
          party: p.to.map((id) => L.party.get(id)?.name).filter(Boolean).join(', '),
          date: p.updated.slice(0, 10),
          status: p.status,
          color: PACKAGE_STATUS_COLOR[p.status],
          href: `/packages/${p.id}`,
        };
      });

    return [...docRows, ...packetRows].sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  }, [db, kinds, kindLabels, jobId, L.job, L.party]);
}

/** Shared hook returning deduped stored file uses (excluding legacy Dropbox links), newest first. */
function useAttachedLedger(jobId?: string): (FileUse & { key: string; category: AttachedCategoryId })[] {
  const { db } = useStoreOf<DocumentsDb>();
  const plugins = usePlugins();

  return useMemo(() => {
    const uses = fileUses(db);
    const seen = new Set<string>();
    const out: (FileUse & { key: string; category: AttachedCategoryId })[] = [];
    for (const u of uses) {
      if (isLinked(u.file.fileId)) continue;
      if (jobId && u.jobId !== jobId) continue;
      const key = `${u.file.fileId}|${u.record.collection}:${u.record.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...u, key, category: categoryOf(u.kind) });
    }
    return out.sort((a, b) => b.file.uploaded.localeCompare(a.file.uploaded) || a.file.name.localeCompare(b.file.name));
  }, [db, jobId, plugins]); // eslint-disable-line react-hooks/exhaustive-deps
}

function AllDocumentsView({ job }: { job?: Job }) {
  const { db } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const [params, setParams] = useSearchParams();
  const [rememberedGroup, setRememberedGroup] = useState(readRememberedGroup);

  const set = (name: string, value: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });

  const jobId = job?.id ?? params.get('job') ?? '';
  const kind = params.get('kind') ?? '';
  const status = params.get('status') ?? '';
  const q = params.get('q') ?? '';
  const groupParam = params.get('group');
  const groupByJob = !job && (groupParam ? groupParam === 'job' : rememberedGroup);

  const all = useUnifiedDocuments(jobId || undefined);

  const statuses = useMemo(() => {
    const setOf = new Set<string>();
    for (const r of all) {
      if (!kind || r.kind === kind) setOf.add(r.status);
    }
    return [...setOf].sort((a, b) => a.localeCompare(b));
  }, [all, kind]);

  const words = q.trim().toLowerCase();
  const rows = useMemo(
    () =>
      all.filter((r) => {
        if (kind && r.kind !== kind) return false;
        if (status && r.status !== status) return false;
        if (words) {
          const hay = [r.name, r.subtitle, r.typeLabel, r.jobName, r.party, r.status].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(words)) return false;
        }
        return true;
      }),
    [all, kind, status, words],
  );

  const grouped = useMemo(() => {
    if (!groupByJob) return [];
    const map = new Map<string, { jobId: string; jobName: string; rows: UnifiedDocRow[] }>();
    for (const r of rows) {
      const g = map.get(r.jobId);
      if (g) g.rows.push(r);
      else map.set(r.jobId, { jobId: r.jobId, jobName: r.jobName, rows: [r] });
    }
    return [...map.values()].sort((a, b) => a.jobName.localeCompare(b.jobName));
  }, [groupByJob, rows]);

  const toggleGroup = (byJob: boolean) => {
    setRememberedGroup(byJob);
    try {
      localStorage.setItem(GROUP_STORAGE_KEY, byJob ? 'job' : 'flat');
    } catch {
      /* storage unavailable */
    }
    set('group', byJob ? 'job' : 'flat');
  };

  const renderTable = (list: UnifiedDocRow[], showJobCol: boolean) => (
    <table className="grid-table bt-table" aria-label="Documents">
      <thead>
        <tr>
          <th>Document</th>
          <th>Type</th>
          {showJobCol && <th>Job</th>}
          <th>Party</th>
          <th>Date</th>
          <th>Status</th>
          <th className="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <tr key={r.key}>
            <td>
              <Link to={r.href} className="font-medium text-primary hover:underline">{r.name}</Link>
              {(r.subtitle || r.executed) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {r.subtitle && <span className="truncate">{r.subtitle}</span>}
                  {r.executed && (
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--success-strong)]">
                      <CheckCircle2 size={11} /> Executed copy
                    </span>
                  )}
                </div>
              )}
            </td>
            <td className="whitespace-nowrap text-muted-foreground">{r.typeLabel}</td>
            {showJobCol && (
              <td className="bt-wrap">
                {L.job.get(r.jobId) ? (
                  <Link to={jobHref(r.jobId, 'documents')} className="hover:underline">{r.jobName}</Link>
                ) : (
                  <span className="muted">{r.jobName}</span>
                )}
              </td>
            )}
            <td className="bt-wrap">{r.party || <span className="muted">—</span>}</td>
            <td className="whitespace-nowrap">{r.date ? fmtDate(r.date) : <span className="muted">—</span>}</td>
            <td className="whitespace-nowrap"><Pill label={r.status} color={r.color} /></td>
            <td className="num whitespace-nowrap">{r.amount !== undefined ? money(r.amount) : <span className="muted">—</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => set('q', v)} placeholder="Search documents" />
        {!job && (
          <select className="btn select-btn" value={jobId} onChange={(e) => set('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {[...db.jobs].sort((a, b) => a.name.localeCompare(b.name)).map((j) => (
              <option key={j.id} value={j.id}>{j.name}</option>
            ))}
          </select>
        )}
        <select className="btn select-btn" value={kind} onChange={(e) => set('kind', e.target.value)} aria-label="Type">
          <option value="">All types</option>
          <option value="packet">Packets</option>
          {kinds.map((k) => (
            <option key={k.id} value={k.id}>{k.plural}</option>
          ))}
        </select>
        <select className="btn select-btn" value={status} onChange={(e) => set('status', e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        {!job && (
          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs" role="group" aria-label="Grouping">
            <button
              type="button"
              onClick={() => toggleGroup(false)}
              className={'inline-flex items-center gap-1 rounded px-2 py-1 transition-colors ' + (!groupByJob ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}
            >
              <LayoutList size={13} /> Flat
            </button>
            <button
              type="button"
              onClick={() => toggleGroup(true)}
              className={'inline-flex items-center gap-1 rounded px-2 py-1 transition-colors ' + (groupByJob ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}
            >
              <Layers size={13} /> By job
            </button>
          </div>
        )}
        <span className="grow" />
        <span className="muted small-text">{plural(rows.length, 'document')}</span>
      </div>

      {rows.length === 0 ? (
        <div className="table-wrap">
          <div className="wt-empty">{all.length ? 'No documents match your filters.' : 'No documents yet.'}</div>
        </div>
      ) : groupByJob ? (
        <div className="flex flex-col gap-4">
          {grouped.map((g) => (
            <Card key={g.jobId} className="gap-0 overflow-hidden py-0">
              <CardHeader className="border-b px-5 py-3 [.border-b]:pb-3">
                <CardTitle className="text-[15px]">
                  {L.job.get(g.jobId) ? (
                    <Link to={jobHref(g.jobId, 'documents')} className="text-primary hover:underline">{g.jobName}</Link>
                  ) : (
                    <span>{g.jobName}</span>
                  )}
                </CardTitle>
                <CardAction>
                  <span className="text-xs text-muted-foreground">{plural(g.rows.length, 'item')}</span>
                </CardAction>
              </CardHeader>
              <div className="table-wrap border-0 rounded-none shadow-none">
                {renderTable(g.rows, false)}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div className="table-wrap">
          {renderTable(rows, !job)}
        </div>
      )}
    </div>
  );
}

export function AttachedFilesLedger({ job }: { job?: Job }) {
  const { db } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const [params, setParams] = useSearchParams();
  const [problem, setProblem] = useState('');

  const set = (name: string, value: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });

  const jobId = job?.id ?? params.get('job') ?? '';
  const cat = (params.get('cat') ?? '') as AttachedCategoryId | '';
  const q = params.get('q') ?? '';

  const all = useAttachedLedger(jobId || undefined);
  const words = q.trim().toLowerCase();

  const rows = useMemo(
    () =>
      all.filter((u) => {
        if (cat && u.category !== cat) return false;
        if (words) {
          const jobName = u.jobId ? L.job.get(u.jobId)?.name ?? '' : '';
          const party = u.partyId ? L.party.get(u.partyId)?.name ?? '' : '';
          const hay = [u.file.name, u.label, categoryLabel(u.category), u.kind, jobName, party].join(' ').toLowerCase();
          if (!hay.includes(words)) return false;
        }
        return true;
      }),
    [all, cat, words, L.job, L.party],
  );

  const handleOpen = async (file: StoredFile, forceDownload = false) => {
    setProblem('');
    const err = await openStored(file, forceDownload);
    if (err) setProblem(err);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => set('q', v)} placeholder="Search signed & attached files" />
        {!job && (
          <select className="btn select-btn" value={jobId} onChange={(e) => set('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {[...db.jobs].sort((a, b) => a.name.localeCompare(b.name)).map((j) => (
              <option key={j.id} value={j.id}>{j.name}</option>
            ))}
          </select>
        )}
        <select className="btn select-btn" value={cat} onChange={(e) => set('cat', e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {ATTACHED_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </select>
        <span className="grow" />
        <span className="muted small-text">{plural(rows.length, 'file')}</span>
      </div>

      {problem && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-xs text-destructive">
          {problem}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="table-wrap">
          <div className="wt-empty">
            {all.length
              ? 'No files match your filters.'
              : 'No signed copies, sent packet PDFs, receipts, or record attachments yet.'}
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="grid-table bt-table" aria-label="Signed and attached files">
            <thead>
              <tr>
                <th>File</th>
                <th>Category</th>
                {!job && <th>Job</th>}
                <th>Linked record</th>
                <th>Date</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => {
                const jobRec = u.jobId ? L.job.get(u.jobId) : undefined;
                return (
                  <tr key={u.key}>
                    <td>
                      <button
                        type="button"
                        onClick={() => void handleOpen(u.file)}
                        className="inline-flex items-center gap-1.5 text-left font-medium text-primary hover:underline"
                      >
                        <FileText size={14} className="shrink-0 text-muted-foreground" />
                        <span>{u.file.name}</span>
                      </button>
                      <div className="text-xs text-muted-foreground">{fileSize(u.file.size)}</div>
                    </td>
                    <td className="whitespace-nowrap text-muted-foreground">{categoryLabel(u.category)}</td>
                    {!job && (
                      <td className="bt-wrap">
                        {jobRec ? (
                          <Link to={jobHref(jobRec.id, 'documents')} className="hover:underline">{jobRec.name}</Link>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    )}
                    <td className="bt-wrap">
                      {u.href ? (
                        <Link to={u.href} className="text-primary hover:underline">{u.label}</Link>
                      ) : (
                        <span>{u.label}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">{fmtDate(u.file.uploaded)}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void handleOpen(u.file)}
                          title={`Open ${u.file.name}`}
                        >
                          <ExternalLink size={13} /> Open
                        </button>
                        <button
                          type="button"
                          className="btn icon-only"
                          onClick={() => void handleOpen(u.file, true)}
                          title={`Download ${u.file.name}`}
                          aria-label={`Download ${u.file.name}`}
                        >
                          <Download size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Company-level unified Documents hub at /documents. */
export function DocumentsPage() {
  const [params, setParams] = useSearchParams();
  const [addingPacket, setAddingPacket] = useState(false);

  const view = normalizeView(params.get('view'));
  const currentJobId = params.get('job') ?? '';

  const goView = (next: HubView) => {
    setParams((p) => {
      const sp = new URLSearchParams();
      if (next !== 'all') sp.set('view', next);
      const keepJob = p.get('job');
      const keepGroup = p.get('group');
      if (keepJob) sp.set('job', keepJob);
      if (keepGroup && next !== 'attached') sp.set('group', keepGroup);
      return sp;
    }, { replace: true });
  };

  return (
    <div className="page scroll job-page">
      <PageHeader
        title="Documents"
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/settings?section=document-templates">
                <SlidersHorizontal className="size-4" />
                Templates
              </Link>
            </Button>
            <Button onClick={() => setAddingPacket(true)}>
              <Plus className="size-4" />
              New packet
            </Button>
          </>
        }
      />

      <nav className="j-tabs flex-wrap items-center" aria-label="Document views">
        <button type="button" className={'j-tab' + (view === 'all' ? ' active' : '')} onClick={() => goView('all')}>
          All
        </button>
        <button type="button" className={'j-tab' + (view === 'packets' ? ' active' : '')} onClick={() => goView('packets')}>
          Packets
        </button>
        <button type="button" className={'j-tab' + (view === 'attached' ? ' active' : '')} onClick={() => goView('attached')}>
          Signed &amp; Attached
        </button>
      </nav>

      <div className="detail">
        {view === 'all' && <AllDocumentsView />}
        {view === 'packets' && <PackageList hideNewButton />}
        {view === 'attached' && <AttachedFilesLedger />}
      </div>

      {addingPacket && <NewPackageDialog jobId={currentJobId} onClose={() => setAddingPacket(false)} />}
    </div>
  );
}

/** Job → Documents tab: Packets, Documents, and Signed & Attached files scoped to one job. */
export function JobDocuments({ job }: { job: Job }) {
  const { db } = useStoreOf<DocumentsDb>();
  const [params, setParams] = useSearchParams();
  const [addingPacket, setAddingPacket] = useState(false);

  const view = normalizeView(params.get('view'));
  const allDocs = useUnifiedDocuments(job.id);
  const packetCount = useMemo(() => db.packages.filter((p) => p.jobId === job.id).length, [db.packages, job.id]);
  const attachedCount = useAttachedLedger(job.id).length;

  const goView = (next: HubView) => {
    setParams((p) => {
      const sp = new URLSearchParams(p);
      if (next === 'all') sp.delete('view');
      else sp.set('view', next);
      return sp;
    }, { replace: true });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="inline-flex flex-wrap items-center gap-1" role="tablist" aria-label="Job documents">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'all'}
            onClick={() => goView('all')}
            className={'rounded-md px-3 py-1.5 text-sm font-medium transition-colors ' + (view === 'all' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
          >
            All <span className="ml-1 text-xs opacity-75">{allDocs.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'packets'}
            onClick={() => goView('packets')}
            className={'rounded-md px-3 py-1.5 text-sm font-medium transition-colors ' + (view === 'packets' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
          >
            Packets <span className="ml-1 text-xs opacity-75">{packetCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'attached'}
            onClick={() => goView('attached')}
            className={'rounded-md px-3 py-1.5 text-sm font-medium transition-colors ' + (view === 'attached' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
          >
            Signed &amp; Attached <span className="ml-1 text-xs opacity-75">{attachedCount}</span>
          </button>
        </div>

        <Button size="sm" onClick={() => setAddingPacket(true)}>
          <Plus className="size-4" />
          New packet
        </Button>
      </div>

      {view === 'all' && <AllDocumentsView job={job} />}
      {view === 'packets' && <PackageList job={job} hideNewButton />}
      {view === 'attached' && <AttachedFilesLedger job={job} />}

      {addingPacket && <NewPackageDialog jobId={job.id} onClose={() => setAddingPacket(false)} />}
    </div>
  );
}
