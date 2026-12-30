import Daily from './Daily';
import { useRef } from 'react';

import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw, X } from 'lucide-react';
import { useStore } from '../../store';
import { PageHeader } from '../../components/Layout';
import { personName } from '../../lookups';
import { todayYmd, fmtDate } from '../../model';
import { usePlugins } from '../registry';
import { useCrew } from './service';
import Board from './Board';
import Access from './Access';
import Payroll from './Payroll';
import type { CrewProps } from './types';
import './Crew.css';

function Milestones({ state, db, jobId }: CrewProps) {
  const plugins = usePlugins();
  const today = todayYmd();
  const milestones = plugins
    .flatMap((p) => p.crewMilestones?.(db) ?? [])
    .filter(
      (m) =>
        m.end >= today &&
        (!jobId || m.jobId === jobId) &&
        (['owner', 'payroll'].includes(state.role) || state.jobIds.includes(m.jobId)),
    )
    .sort((a, b) => a.start.localeCompare(b.start));
  const rows = milestones.flatMap((m) => {
    const names = db.people.filter((p) => p.isEmployee && m.crewIds.includes(state.links[p.id])).map(personName);
    return names.length
      ? [
          <li key={m.id}>
            {fmtDate(m.start)} – {fmtDate(m.end)} · {db.jobs.find((j) => j.id === m.jobId)?.name} · {m.name} ·{' '}
            {names.join(', ')}
          </li>,
        ]
      : [];
  });
  return rows.length ? (
    <details className="crew-milestones">
      <summary>Project milestones · {rows.length}</summary>
      <p>From Schedule. These dates do not create shifts or hours.</p>
      <ul>{rows}</ul>
    </details>
  ) : null;
}

export default function Crew({ jobId }: { jobId?: string }) {
  const { db } = useStore();
  const body = useRef<HTMLDivElement>(null);
  const leave = () =>
    !body.current?.querySelector('[data-unsaved=true]') || confirm('Discard unsaved hours and notes?');
  const [params, setParams] = useSearchParams();
  const { state, busy, send, error, clearError } = useCrew();
  const personId = jobId ? undefined : (params.get('person') ?? undefined);
  const payroll = state?.role === 'owner' || state?.role === 'payroll';
  const requested = jobId ? 'Board' : (params.get('panel') ?? (personId && payroll ? 'Payroll' : 'Board'));
  const panel =
    requested === 'Access' ? 'Settings' : requested === 'Schedule' || requested === 'Timesheets' ? 'Board' : requested;
  const props = state && { db, state, busy, send, jobId, personId };
  const tabs = ['Board', ...(payroll ? ['Payroll'] : []), ...(state?.role === 'owner' ? ['Settings'] : [])];
  const refresh = (
    <button className="btn" disabled={busy} onClick={() => void send({ type: 'read' })}>
      <RefreshCw size={14} />
      Refresh
    </button>
  );
  const allowed = state && state.role !== 'none' && (!jobId || payroll || state.jobIds.includes(jobId));
  return (
    <div className={jobId ? 'crew' : 'page scroll crew'}>
      {!jobId && <PageHeader title="Crew" actions={refresh} />}
      <div ref={body} className={jobId ? 'crew-inline' : 'crew-body'}>
        {error && (
          <div className={state ? 'crew-alert' : 'crew-message'} role="alert">
            {error}
            {state ? (
              <button aria-label="Dismiss error" onClick={clearError}>
                <X size={16} />
              </button>
            ) : (
              refresh
            )}
          </div>
        )}
        {!state && busy && <p>Loading crew…</p>}
        {state && !allowed && <p>Ask a company owner for access to this crew.</p>}
        {props && allowed && (
          <>
            {!jobId && (
              <nav className="crew-tabs" aria-label="Crew views">
                {tabs.map((t) => (
                  <button
                    key={t}
                    aria-current={panel === t ? 'page' : undefined}
                    onClick={() => {
                      if (t !== panel && leave()) setParams({ panel: t });
                    }}
                  >
                    {t}
                  </button>
                ))}
                <Link
                  to="/contacts?tab=people"
                  onClick={(e) => {
                    if (!leave()) e.preventDefault();
                  }}
                >
                  Employee contacts
                </Link>
              </nav>
            )}
            {panel === 'Report hours' ? (
              <Daily {...props} send={send} />
            ) : panel === 'Settings' && state.role === 'owner' ? (
              <Access key={state.revision} {...props} />
            ) : panel === 'Payroll' && payroll ? (
              <Payroll {...props} />
            ) : (
              <>
                <Board key={panel} {...props} view={requested} />
                <Milestones {...props} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
