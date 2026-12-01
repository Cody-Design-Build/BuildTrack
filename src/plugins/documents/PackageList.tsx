// Packages, beside the documents on the Documents page and on a job's Documents tab (the
// `documentViews` slot of the records plugin): drafts first, then sent, filtered by status, job and
// words, kept in the address. + New package asks for the job first, since a package's parts come
// from one job, and opens the new draft.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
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
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, usePlugins } from '../registry';
import { aboutRef, newPackage, partsOf, whyNotNewPackage } from './packages';
import type { DocPackage, DocumentsDb } from './types';

export const PACKAGE_STATUS_COLOR: Record<DocPackage['status'], string> = { Draft: STATUS_TONE.draft, Sent: STATUS_TONE.pending };

export function PackageList({ job }: { job?: Job }) {
  const { db } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const set = (name: string, value: string) => setParams((p) => {
    if (value) p.set(name, value);
    else p.delete(name);
    return p;
  }, { replace: true });
  const jobId = job?.id ?? params.get('job') ?? '';
  const status = params.get('pkg-status') ?? '';
  const q = params.get('pkg-q') ?? '';
  const words = q.toLowerCase();

  const all = useMemo(() => db.packages
    .filter((p) => !jobId || p.jobId === jobId)
    .sort((a, b) => (a.status === b.status ? b.updated.localeCompare(a.updated) : a.status === 'Draft' ? -1 : 1)), [db.packages, jobId]);
  const rows = all.filter((p) => (!status || p.status === status) && (!words || [p.name, L.job.get(p.jobId)?.name, ...p.to.map((id) => L.party.get(id)?.name)].join(' ').toLowerCase().includes(words)));

  return (
    <>
      <div className="toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => set('pkg-q', v)} placeholder="Search packages" />
        <select className="btn select-btn" value={status} onChange={(e) => set('pkg-status', e.target.value)} aria-label="Package status">
          <option value="">All statuses</option>
          <option>Draft</option>
          <option>Sent</option>
        </select>
        {!job && (
          <select className="btn select-btn" value={jobId} onChange={(e) => set('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {[...db.jobs].sort((a, b) => a.name.localeCompare(b.name)).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        )}
        <span className="grow" />
        <span className="muted small-text">{plural(rows.length, 'package')}</span>
        <button type="button" className="btn primary" onClick={() => setAdding(true)}><Plus size={14} /> New package</button>
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table" aria-label="Packages">
          <thead>
            <tr>
              <th>Package</th>
              <th>Goes to</th>
              {!job && <th>Job</th>}
              <th className="num">Parts</th>
              <th>Updated</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const about = aboutRef(db, kinds, p);
              return (
                <tr key={p.id}>
                  <td>
                    <Link to={`/packages/${p.id}`} className="font-medium text-primary hover:underline">{p.name}</Link>
                    {about && <div className="text-xs text-muted-foreground">With {about.name}</div>}
                  </td>
                  <td className="bt-wrap">{p.to.map((id) => L.party.get(id)?.name).filter(Boolean).join(', ') || <span className="muted">—</span>}</td>
                  {!job && <td className="bt-wrap">{L.job.get(p.jobId) ? <Link to={jobHref(p.jobId, 'billing')} className="hover:underline">{L.job.get(p.jobId)!.name}</Link> : <span className="muted">Deleted job</span>}</td>}
                  <td className="num">{partsOf(db, p.id).length}</td>
                  <td className="whitespace-nowrap">{fmtDate(p.updated.slice(0, 10))}</td>
                  <td><Pill label={p.status} color={PACKAGE_STATUS_COLOR[p.status]} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="wt-empty">{all.length ? 'No packages match.' : 'No packages yet. Make one with New package, or with Customize… under Download PDF on a document.'}</div>}
      </div>
      {adding && <NewPackageDialog jobId={jobId} onClose={() => setAdding(false)} />}
    </>
  );
}

/** Packages section inside a job's Billing tab. */
export function JobPackages({ job }: { job: Job }) {
  return (
    <section>
      <div className="toolbar b-toolbar">
        <h2 className="text-base font-semibold">Packages</h2>
        <span className="muted small-text">Multi-part PDFs built from this job's documents, written pages and files.</span>
      </div>
      <PackageList job={job} />
    </section>
  );
}

/** Packages built around a specific document, shown on that document's page (`recordSections`). */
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
        <h2>Packages</h2>
        <span className="muted small-text">{plural(pkgs.length, 'package')}</span>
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

/** Asks for the job (and, if any, the document the package goes with), makes the draft and opens it. */
function NewPackageDialog({ jobId: initial, onClose }: { jobId: string; onClose: () => void }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const navigate = useNavigate();
  const kinds = documentKinds(usePlugins());
  const [jobId, setJobId] = useState(initial);
  const [about, setAbout] = useState('');
  const [name, setName] = useState('');
  const docs = jobId ? documentRefs(db, kinds, { jobId }) : [];
  const doc = docs.find((d) => `${d.kind}:${d.id}` === about);
  const input = { id: '', jobId, name, about: doc && { kind: doc.kind, id: doc.id }, by: meOf(db)?.id ?? '', at: '' };
  const why = jobId ? whyNotNewPackage(db, { kinds }, { ...input, id: 'new' }) : 'Choose the job first: a package\'s parts come from one job.';
  const create = () => {
    const id = uid('pk');
    const at = new Date().toISOString();
    update((d) => newPackage(d, { kinds }, { ...input, id, at }));
    onClose();
    navigate(`/packages/${id}`);
  };
  return (
    <Modal title="New package" onClose={onClose}>
      <Field label="Job">
        <select value={jobId} onChange={(e) => { setJobId(e.target.value); setAbout(''); }} autoFocus>
          <option value="">Choose a job…</option>
          {[...db.jobs].sort((a, b) => a.name.localeCompare(b.name)).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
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
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={doc ? `${doc.name} package` : 'Named after the job'} />
      </Field>
      {why && jobId && <p role="alert" className="text-sm text-destructive">{why}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!!why} title={why || undefined} onClick={create}>Create package</button>
      </div>
    </Modal>
  );
}
