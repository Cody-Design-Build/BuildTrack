import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/Layout';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { money } from '../../model';

export function Documents() {
  const { db } = useStore();
  const L = useLookups();
  const [kind, setKind] = useState('');
  const kinds = [...new Set(db.docs.map((d) => d.kind))];
  const docs = db.docs.filter((d) => !kind || d.kind === kind);
  return (
    <div className="page fill">
      <PageHeader title="Documents" />
      <div className="toolbar">
        <select className="btn select-btn" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Document type">
          <option value="">All document types</option>
          {kinds.map((k) => <option key={k}>{k}</option>)}
        </select>
      </div>
      <div className="table-wrap">
        <table className="grid-table">
          <thead>
            <tr><th>Document</th><th>With</th><th>Job</th><th>Status</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {docs.map((d) => {
              const who = L.party.get(d.partyId);
              return (
                <tr key={d.id}>
                  <td>{d.kind} {d.number}</td>
                  <td>{who && <Link className="cyan" to={who.href}>{who.name}</Link>}</td>
                  <td>{L.job.get(d.jobId)?.name}</td>
                  <td>{d.status}</td>
                  <td className="num">{d.amount ? money(d.amount) : ''}</td>
                </tr>
              );
            })}
            <tr className="filler"><td colSpan={5} /></tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
