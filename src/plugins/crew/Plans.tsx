import { useState } from 'react';
import { Link } from 'react-router-dom';
import { UsersRound } from 'lucide-react';
import { Modal } from '../../components/Page';
import { useStore } from '../../store';
import { personName } from '../../lookups';
import { fmtDate, todayYmd } from '../../model';
import { listPlans } from './service';
import { hoursLabel } from './boardRules';
import type { Entry } from './types';

export default function Plans() {
  const { db } = useStore();
  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState<Entry[]>();
  const [error, setError] = useState(false);
  return (
    <>
      <button
        className="btn"
        onClick={() => {
          setOpen(true);
          setPlans(undefined);
          setError(false);
          listPlans()
            .then((rows) =>
              setPlans(rows.filter((r) => r.day >= todayYmd()).sort((a, b) => a.day.localeCompare(b.day))),
            )
            .catch(() => setError(true));
        }}
      >
        <UsersRound size={14} />
        Crew assignments
      </button>
      {open && (
        <Modal title="Crew assignments" presentation="sheet" onClose={() => setOpen(false)}>
          <Link to="/crew" className="btn primary">
            Open crew board
          </Link>
          {error ? (
            <p>Could not load assignments.</p>
          ) : !plans ? (
            <p>Loading assignments…</p>
          ) : !plans.length ? (
            <p>No upcoming assignments visible.</p>
          ) : (
            plans.map((e) => {
              const p = db.people.find((p) => p.id === e.personId);
              return (
                <div key={e.id} className="border-b py-3 text-sm">
                  <strong>
                    {fmtDate(e.day)} · {p ? personName(p) : 'Former employee'}
                  </strong>
                  <div>
                    {e.site} · {e.minutes ? hoursLabel(e.minutes) : 'Hours pending'}
                  </div>
                </div>
              );
            })
          )}
        </Modal>
      )}
    </>
  );
}
