// Every document of every kind (documents/v1, src/core/documents/kinds.ts): on the Documents page,
// and for one job on its Documents tab. Filters are kept in the address. Other plugins add views
// beside the documents (`documentViews`: the Documents plugin's Packages), chosen in a
// **Documents | …** switcher whose choice is kept in the address too.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/Layout';
import { Button } from '@/components/ui/button';
import { SearchInput } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { Segmented } from '../../components/DocLayout';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, money, plural } from '../../model';
import type { Job } from '../../data';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, usePlugins, useSlot } from '../registry';

const PAGE = 100;

/** The documents of the kinds whose plugins are on, filtered by kind, status and words, and by job unless `job` is given. */
function DocumentList({ job }: { job?: Job }) {
  const { db } = useStore();
  const L = useLookups();
  const plugins = usePlugins();
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const [params, setParams] = useSearchParams();
  const [limit, setLimit] = useState(PAGE);
  // On a job's tab the filters sit in the Jobs page's address, which reads `q`, `job` and `tab` itself.
  const key = (name: string) => (job ? `doc-${name}` : name);
  const kind = kinds.find((k) => k.id === params.get(key('kind')));
  const set = (name: string, value: string) => {
    setLimit(PAGE);
    setParams((p) => {
      if (!kind) p.delete(key('kind'));
      if (value) p.set(key(name), value);
      else p.delete(key(name));
      return p;
    }, { replace: true });
  };
  const jobId = job?.id ?? params.get('job') ?? '';
  const status = params.get(key('status')) ?? '';
  const q = params.get(key('q')) ?? '';

  const all = useMemo(() => documentRefs(db, kinds, { kind: kind?.id, jobId: jobId || undefined }), [db, kinds, kind, jobId]);
  const statuses = [...new Set(all.map((d) => d.status))].sort();
  const words = q.toLowerCase();
  const rows = all.filter(
    (d) => (!status || d.status === status) && (!words || [d.name, d.title, L.party.get(d.partyId)?.name, L.job.get(d.jobId)?.name].join(' ').toLowerCase().includes(words)),
  );

  return (
    <>
      <div className="toolbar flex-wrap">
        <SearchInput compact value={q} onChange={(v) => set('q', v)} placeholder="Search documents" />
        <select className="btn select-btn" value={kind?.id ?? ''} onChange={(e) => set('kind', e.target.value)} aria-label="Document type">
          <option value="">All document types</option>
          {kinds.map((k) => <option key={k.id} value={k.id}>{k.plural}</option>)}
        </select>
        <select className="btn select-btn" value={status} onChange={(e) => set('status', e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {(status && !statuses.includes(status) ? [status, ...statuses] : statuses).map((s) => <option key={s}>{s}</option>)}
        </select>
        {!job && (
          <select className="btn select-btn" value={jobId} onChange={(e) => set('job', e.target.value)} aria-label="Job">
            <option value="">All jobs</option>
            {[...db.jobs].sort((a, b) => a.name.localeCompare(b.name)).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        )}
        <span className="grow" />
        <span className="muted small-text">{kind ? plural(rows.length, kind.label.toLowerCase(), kind.plural.toLowerCase()) : plural(rows.length, 'document')}</span>
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <th>Document</th>
              <th>With</th>
              {!job && <th>Job</th>}
              <th>Date</th>
              <th>Status</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((d) => {
              const who = L.party.get(d.partyId);
              return (
                <tr key={`${d.kind}:${d.id}`}>
                  <td>
                    <Link to={d.href} className="font-medium text-primary hover:underline">{d.name}</Link>
                    {d.title && <div className="text-xs text-muted-foreground">{d.title}</div>}
                  </td>
                  <td>{who ? <Link className="cyan" to={who.href}>{who.name}</Link> : <span className="muted">—</span>}</td>
                  {!job && <td className="bt-wrap">{L.job.get(d.jobId)?.name}</td>}
                  <td className="whitespace-nowrap">{fmtDate(d.date)}</td>
                  <td><Pill label={d.status} color={d.color} /></td>
                  <td className="num">{d.amount === undefined ? <span className="muted">—</span> : money(d.amount, true)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="wt-empty">{all.length ? 'No documents match.' : 'No documents yet.'}</div>}
      </div>
      {rows.length > limit && (
        <Button variant="outline" size="sm" className="mx-auto my-3 flex" onClick={() => setLimit((l) => l + PAGE)}>
          Show older ({rows.length - limit} more)
        </Button>
      )}
    </>
  );
}

/** The documents, or a view another plugin adds beside them (`documentViews`), as the address says: `view` on the Documents page, `doc-view` on a job's tab. */
function DocumentViews({ job }: { job?: Job }) {
  const views = useSlot('documentViews');
  const [params, setParams] = useSearchParams();
  const key = job ? 'doc-view' : 'view';
  const chosen = views.find((v) => v.id === params.get(key));
  const choose = (id: string) => setParams((p) => {
    if (id === 'documents') p.delete(key);
    else p.set(key, id);
    return p;
  }, { replace: true });
  return (
    <>
      {views.length > 0 && (
        <div className="toolbar">
          <Segmented label="Show" value={chosen?.id ?? 'documents'} onChange={choose} options={[{ id: 'documents', label: 'Documents' }, ...views.map((v) => ({ id: v.id, label: v.label }))]} />
        </div>
      )}
      {chosen ? <chosen.component job={job} /> : <DocumentList job={job} />}
    </>
  );
}

export function Documents() {
  return (
    <div className="page fill">
      <PageHeader title="Documents" />
      <DocumentViews />
    </div>
  );
}

/** A job's Documents tab: the same views, for one job. */
export const JobDocuments = ({ job }: { job: Job }) => <DocumentViews job={job} />;
