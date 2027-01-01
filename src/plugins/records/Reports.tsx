import { PageHeader } from '../../components/Layout';
import { useStore } from '../../store';
import { contractTotal, isJobActive, isJobOpen } from '../../jobs';
import { money, plural } from '../../model';
import { JOB_STATUSES } from '../../data';
import { tone } from '../../colors';
import { JobsProfitTable } from './Money';

export function Reports() {
  const { db } = useStore();
  const openJobs = db.jobs.filter(isJobOpen);
  const closedCount = db.jobs.length - openJobs.length;
  const active = openJobs.filter(isJobActive);
  const value = contractTotal(active);
  return (
    <div className="page scroll">
      <PageHeader title="Reports" />
      <div className="detail flex flex-col gap-4">
        <div className="stat-grid">
          <div className="card stat"><span className="stat-label">Active jobs</span><b>{active.length}</b></div>
          <div className="card stat"><span className="stat-label">Contract value</span><b>{value === undefined ? 'Restricted' : money(value)}</b></div>
          <div className="card stat"><span className="stat-label">People</span><b>{db.people.length}</b></div>
          <div className="card stat"><span className="stat-label">Companies</span><b>{db.accounts.length}</b></div>
        </div>
        <JobsProfitTable />
        <section className="card">
          <div className="card-head">
            <h2>Jobs by status</h2>
            {closedCount > 0 && <span className="text-xs text-muted-foreground">{plural(closedCount, 'closed job')} hidden</span>}
          </div>
          <div className="card-body">
            {JOB_STATUSES.map((s) => {
              const n = openJobs.filter((j) => j.status === s.name).length;
              return (
                <div key={s.name} className="bar-row">
                  <span className="bar-label">{s.name}</span>
                  <span className="bar-track"><span className="bar-fill" style={{ width: `${(n / Math.max(1, openJobs.length)) * 100}%`, background: tone(s.color) }} /></span>
                  <span className="bar-n">{n}</span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
