// Packets, on the Documents page, on a job's Documents / Billing tabs, and under Money:
// drafts first, then sent, filtered by status, job and search words, with Flat / By job view.
// + New packet asks for the job first, since a packet's parts come from one job, and opens the draft.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, LayoutList, Layers, Plus } from 'lucide-react';
import { Card, CardAction, CardHeader, CardTitle } from '@/components/ui/card';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Page';
import { SearchInput } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, plural, uid } from '../../model';
import { jobHref } from '../../urls';
import { STATUS_TONE } from '../../colors';
import type { Job } from '../../data';
import { isJobActive, isJobOpen } from '../../jobs';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, usePlugins } from '../registry';
import { aboutRef, newPackage, partsOf, whyNotNewPackage } from './packages';
import type { DocPackage, DocumentsDb } from './types';

export const PACKAGE_STATUS_COLOR: Record<DocPackage['status'], string> = { Draft: STATUS_TONE.draft, Sent: STATUS_TONE.pending };

const GROUP_STORAGE_KEY = 'bt-docs-group-by-job';

function readRememberedGroup(): boolean {
  try {
    return localStorage.getItem(GROUP_STORAGE_KEY) === 'job';
  } catch {
    return false;
  }
}

export function PackageList({ job, hideNewButton }: { job?: Job; hideNewButton?: boolean }) {
  const { db } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [rememberedGroup, setRememberedGroup] = useState(readRememberedGroup);

  const set = (name: string, value: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (value) next.set(name, value);
    else next.delete(name);
    return next;
  }, { replace: true });

  const jobId = job?.id ?? params.get('job') ?? '';
  const status = params.get('pkg-status') ?? params.get('status') ?? '';
  const q = params.get('pkg-q') ?? params.get('q') ?? '';
  const groupParam = params.get('group');
  const groupByJob = !job && (groupParam ? groupParam === 'job' : rememberedGroup);
  const words = q.toLowerCase();

  const toggleGroup = (byJob: boolean) => {
    setRememberedGroup(byJob);
    try {
      localStorage.setItem(GROUP_STORAGE_KEY, byJob ? 'job' : 'flat');
    } catch {
      /* storage unavailable */
    }
    set('group', byJob ? 'job' : 'flat');
  };

  const all = useMemo(() => db.packages
    .filter((p) => !jobId || p.jobId === jobId)
    .sort((a, b) => (a.status === b.status ? b.updated.localeCompare(a.updated) : a.status === 'Draft' ? -1 : 1)), [db.packages, jobId]);
  const rows = all.filter((p) => (!status || p.status === status) && (!words || [p.name, L.job.get(p.jobId)?.name, ...p.to.map((id) => L.party.get(id)?.name)].join(' ').toLowerCase().includes(words)));

  const grouped = useMemo(() => {
    if (!groupByJob) return [];
    const map = new Map<string, { jobId: string; jobName: string; rows: DocPackage[] }>();
    for (const p of rows) {
      const existing = map.get(p.jobId);
      if (existing) {
        existing.rows.push(p);
      } else {
        map.set(p.jobId, {
          jobId: p.jobId,
          jobName: L.job.get(p.jobId)?.name ?? 'Deleted job',
          rows: [p],
        });
      }
    }
    return [...map.values()].sort((a, b) => a.jobName.localeCompare(b.jobName));
  }, [groupByJob, rows, L.job]);

  const renderTable = (list: DocPackage[], showJobCol: boolean) => (
    <table className="grid-table bt-table" aria-label="Packets">
      <thead>
        <tr>
          <th>Packet</th>
          <th>Goes to</th>
          {showJobCol && <th>Job</th>}
          <th className="num">Parts</th>
          <th>Updated</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {list.map((p) => {
          const about = aboutRef(db, kinds, p);
          return (
            <tr key={p.id}>
              <td>
                <Link to={`/packages/${p.id}`} className="font-medium text-primary hover:underline">{p.name}</Link>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {about && <span>With {about.name}</span>}
                  {p.signedCopy && (
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--success-strong)]">
                      <CheckCircle2 size={11} /> Executed copy
                    </span>
                  )}
                </div>
              </td>
              <td className="bt-wrap">{p.to.map((id) => L.party.get(id)?.name).filter(Boolean).join(', ') || <span className="muted">—</span>}</td>
              {showJobCol && (
                <td className="bt-wrap">
                  {L.job.get(p.jobId) ? <Link to={jobHref(p.jobId, 'documents')} className="hover:underline">{L.job.get(p.jobId)!.name}</Link> : <span className="muted">Deleted job</span>}
                </td>
              )}
              <td className="num">{partsOf(db, p.id).length}</td>
              <td className="whitespace-nowrap">{fmtDate(p.updated.slice(0, 10))}</td>
              <td><Pill label={p.status} color={PACKAGE_STATUS_COLOR[p.status]} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <>
      <div className="toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => set('pkg-q', v)} placeholder="Search packets" />
        <select className="btn select-btn" value={status} onChange={(e) => set('pkg-status', e.target.value)} aria-label="Packet status">
          <option value="">All statuses</option>
          <option>Draft</option>
          <option>Sent</option>
        </select>
        {!job && (
          <select className="btn select-btn" value={jobId} onChange={(e) => set('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {db.jobs
              .filter((j) => isJobOpen(j) || j.id === jobId)
              .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name))
              .map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        )}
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
        <span className="muted small-text">{plural(rows.length, 'packet')}</span>
        {!hideNewButton && (
          <button type="button" className="btn primary" onClick={() => setAdding(true)}><Plus size={14} /> New packet</button>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="table-wrap">
          <div className="wt-empty">
            {all.length ? 'No packets match.' : 'No packets yet. Make one with New packet, or with Customize… under Download PDF on a document.'}
          </div>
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
                  <span className="text-xs text-muted-foreground">{plural(g.rows.length, 'packet')}</span>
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

      {adding && <NewPackageDialog jobId={jobId} onClose={() => setAdding(false)} />}
    </>
  );
}

/** Packets section inside a job's Billing tab. */
export function JobPackages({ job }: { job: Job }) {
  return (
    <section>
      <div className="toolbar b-toolbar">
        <h2 className="text-base font-semibold">Packets</h2>
        <span className="muted small-text">Multi-part PDFs built from this job&apos;s documents, written pages and files.</span>
      </div>
      <PackageList job={job} />
    </section>
  );
}

/** Packets built around a specific document, shown on that document's page (`recordSections`). */
export function RecordPackages({ collection, id }: { collection: string; id: string }) {
  const { db } = useStoreOf<DocumentsDb>();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const matchingKinds = new Set(kinds.filter((k) => k.collection === collection).map((k) => k.id));
  const pkgs = db.packages
    .filter((p) => p.about && p.about.id === id && matchingKinds.has(p.about.kind))
    .sort((a, b) => b.updated.localeCompare(a.updated));
  if (pkgs.length === 0) return null;
  return (
    <section className="card mt-4">
      <div className="card-head">
        <h2>Packets</h2>
        <span className="muted small-text">{plural(pkgs.length, 'packet')}</span>
      </div>
      <div className="card-body flex flex-col gap-2">
        {pkgs.map((p) => (
          <div key={p.id} className="flex items-center justify-between gap-3 text-sm">
            <Link to={`/packages/${p.id}`} className="font-medium text-primary hover:underline">{p.name}</Link>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{plural(partsOf(db, p.id).length, 'part')}</span>
              <Pill label={p.status} color={PACKAGE_STATUS_COLOR[p.status]} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Asks for the job (and, if any, the document the packet goes with), makes the draft and opens it. */
export function NewPackageDialog({ jobId: initial, onClose }: { jobId: string; onClose: () => void }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const navigate = useNavigate();
  const kinds = documentKinds(usePlugins());
  const [jobId, setJobId] = useState(initial);
  const [about, setAbout] = useState('');
  const [name, setName] = useState('');
  const docs = jobId ? documentRefs(db, kinds, { jobId }) : [];
  const doc = docs.find((d) => `${d.kind}:${d.id}` === about);
  const input = { id: '', jobId, name, about: doc && { kind: doc.kind, id: doc.id }, by: meOf(db)?.id ?? '', at: '' };
  const why = jobId ? whyNotNewPackage(db, { kinds }, { ...input, id: 'new' }) : 'Choose the job first: a packet\'s parts come from one job.';
  const create = () => {
    const id = uid('pk');
    const at = new Date().toISOString();
    update((d) => newPackage(d, { kinds }, { ...input, id, at }));
    onClose();
    navigate(`/packages/${id}`);
  };
  return (
    <Modal title="New packet" onClose={onClose}>
      <Field label="Job">
        <select value={jobId} onChange={(e) => { setJobId(e.target.value); setAbout(''); }} autoFocus>
          <option value="">Choose a job…</option>
          {db.jobs
            .filter((j) => isJobOpen(j) || j.id === jobId)
            .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name))
            .map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
      </Field>
      {jobId && (
        <Field label="Goes with">
          <select value={about} onChange={(e) => setAbout(e.target.value)}>
            <option value="">No document in particular</option>
            {docs.map((d) => <option key={`${d.kind}:${d.id}`} value={`${d.kind}:${d.id}`}>{d.name}{d.title ? ` · ${d.title}` : ''}</option>)}
          </select>
        </Field>
      )}
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={doc ? `${doc.name} packet` : 'Named after the job'} />
      </Field>
      {why && jobId && <p role="alert" className="text-sm text-destructive">{why}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!!why} title={why || undefined} onClick={create}>Create packet</button>
      </div>
    </Modal>
  );
}
