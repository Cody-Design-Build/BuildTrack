import { useEffect, useState } from 'react';
import { cloud, companyTeam } from '../../cloud';
import { personName } from '../../lookups';
import type { CrewProps, Grant } from './types';

const choices = { none: 'No access', pm: 'Project manager', reviewer: 'Time reviewer', payroll: 'Payroll' };
const defaults = (userId: string): Grant => ({ userId, role: 'none', jobIds: [], shop: false });

export default function Access({ db, state, send, busy }: CrewProps) {
  const [members, setMembers] = useState<{ id: string; label: string }[]>([]);
  const [error, setError] = useState(false);
  const [grant, setGrant] = useState(defaults(''));
  useEffect(() => {
    if (!cloud) {
      setMembers(db.team.map((t) => ({ id: t.id, label: t.name })));
      return;
    }
    companyTeam()
      .then((list) =>
        setMembers(
          list.flatMap((m) =>
            m.user_id && !m.pending && m.role !== 'owner' ? [{ id: m.user_id, label: m.email }] : [],
          ),
        ),
      )
      .catch(() => setError(true));
  }, [db.team]);
  const scoped = grant.role === 'reviewer' || grant.role === 'pm';
  return (
    <div className="crew-settings">
      <section>
        <h2>Member access</h2>
        <p>Owners have full access. Grant access only to signed-in staff who need it.</p>
        {error && <p role="alert">Could not load company members.</p>}
        <label>
          Company member
          <select
            value={grant.userId}
            onChange={(e) =>
              setGrant(state.grants.find((g) => g.userId === e.target.value) ?? defaults(e.target.value))
            }
          >
            <option value="">Choose a member</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} · {choices[state.grants.find((g) => g.userId === m.id)?.role ?? 'none']}
              </option>
            ))}
          </select>
        </label>
        {grant.userId && (
          <>
            <label>
              Crew role
              <select
                value={grant.role}
                onChange={(e) => setGrant({ ...grant, role: e.target.value as Grant['role'] })}
              >
                {Object.entries(choices).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {grant.role === 'payroll' && (
              <p>Includes all jobs, employee pay rates, exports and payment reconciliation.</p>
            )}
            {scoped && (
              <>
                <p>
                  {grant.role === 'pm' ? 'Schedule and submit hours.' : 'Schedule, submit, return and approve hours.'}{' '}
                  Pay information stays private.
                </p>
                <fieldset>
                  <legend>Allowed locations</legend>
                  <label>
                    <input
                      type="checkbox"
                      checked={grant.shop}
                      onChange={(e) => setGrant({ ...grant, shop: e.target.checked })}
                    />
                    Shop and other non-job sites
                  </label>
                  {db.jobs.map((j) => (
                    <label key={j.id}>
                      <input
                        type="checkbox"
                        checked={grant.jobIds.includes(j.id)}
                        onChange={(e) =>
                          setGrant({
                            ...grant,
                            jobIds: e.target.checked
                              ? [...grant.jobIds, j.id]
                              : grant.jobIds.filter((id) => id !== j.id),
                          })
                        }
                      />
                      {j.name}
                    </label>
                  ))}
                </fieldset>
              </>
            )}
            <button
              className="btn primary"
              disabled={busy || (scoped && !grant.shop && !grant.jobIds.length)}
              onClick={async () => {
                if (
                  await send({ type: 'grant', grant: scoped ? grant : { ...defaults(grant.userId), role: grant.role } })
                )
                  setGrant(defaults(''));
              }}
            >
              Save access
            </button>
          </>
        )}
      </section>
      <section>
        <h2>Schedule connections</h2>
        <p>
          Match an employee to a team member to see their project milestones. This does not grant sign-in or payroll
          access.
        </p>
        {db.people
          .filter((p) => p.isEmployee)
          .map((p) => (
            <label key={p.id}>
              {personName(p)} · {p.email || p.id}
              <select
                disabled={busy}
                value={state.links[p.id] ?? ''}
                onChange={(e) => void send({ type: 'link', personId: p.id, teamId: e.target.value })}
              >
                <option value="">No connection</option>
                {db.team.map((t) => (
                  <option
                    key={t.id}
                    value={t.id}
                    disabled={state.links[p.id] !== t.id && Object.values(state.links).includes(t.id)}
                  >
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
      </section>
    </div>
  );
}
