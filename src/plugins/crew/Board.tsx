import { Link } from 'react-router-dom';
import { contactHref } from '../../urls';
import { PageEvidence } from '../../components/PageEvidence';
import { useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, ClipboardCheck, Plus } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Field, Modal } from '../../components/Page';
import { addDays, fmtDate } from '../../model';
import { personName } from '../../lookups';
import { boardDates, clockText, hoursLabel, isReport, weekStart } from './boardRules';
import { CrewEditor, type EditTarget } from './CrewEditor';
import { dayStatus } from './payrollRules';
import type { CrewProps, Entry } from './types';
import './Board.css';

const statuses = {
  planned: 'Scheduled',
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  absent: 'Did not work',
  cancelled: 'Cancelled',
};
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
const stamp = (s: string) =>
  new Date(s).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  });
const sum = (entries: Entry[]) => hoursLabel(entries.reduce((n, e) => n + e.minutes, 0));
type Scope = { day: string; personId?: string; jobId?: string; site?: string };
type Detail = { title: string; ids: string[]; scope?: Scope };
type Range = 'Day' | 'Week' | 'Range';

export default function Board(props: CrewProps & { view?: string }) {
  const schedule = props.view === 'Schedule';
  const timesheets = props.view === 'Timesheets';
  const { db, state, jobId, personId } = props;
  const today = pacific.format(new Date());
  const [period, setPeriod] = useState<Range>(() =>
    !timesheets && window.matchMedia('(max-width: 700px)').matches ? 'Day' : 'Week',
  );
  const [anchor, setAnchor] = useState(today);
  const [until, setUntil] = useState(today);
  const [person, setPerson] = useState('');
  const [job, setJob] = useState<string>();
  const [byJob, setByJob] = useState(false);
  const [editor, setEditor] = useState<EditTarget>();
  const [detail, setDetail] = useState<Detail>();
  const selectedJob = jobId ?? job;
  const selectedPerson = personId ?? person;
  const start = period === 'Week' ? weekStart(anchor) : anchor;
  const end = period === 'Day' ? start : period === 'Week' ? addDays(start, 6) : until;
  const days = boardDates(start, end);
  const payroll = state.role === 'owner' || state.role === 'payroll';
  const jobs = db.jobs.filter((j) => payroll || state.jobIds.includes(j.id));
  const shop = payroll || state.shop;
  const jobNames = new Map(jobs.map((j) => [j.id, j.name]));
  const employees = db.people.filter((p) => p.isEmployee);
  const counts = new Map<string, number>();
  for (const p of employees) {
    const key = personName(p).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const labelFor = (p: (typeof employees)[number]) => {
    const name = personName(p);
    return counts.get(name.toLowerCase()) === 1 && name ? name : [name, p.email, p.id].filter(Boolean).join(' · ');
  };
  const names = new Map(db.people.map((p) => [p.id, p.isEmployee ? labelFor(p) : personName(p)]));
  for (const e of state.entries) if (!names.has(e.personId) && e.worker) names.set(e.personId, e.worker);
  const workers = new Map(employees.map((p) => [p.id, labelFor(p)]));
  const records = state.entries.filter(
    (e) =>
      e.day >= start &&
      e.day <= end &&
      (!selectedPerson || e.personId === selectedPerson) &&
      (selectedJob === undefined || e.jobId === selectedJob),
  );
  const entries = records.filter((e) => e.status !== 'cancelled' && (!schedule || !isReport(e)));
  const plans = entries.filter((e) => e.status === 'planned');
  const reports = entries.filter(isReport);
  const pending = reports.filter((e) => e.status === 'draft' || e.status === 'submitted');
  const confirmed = new Set(state.entries.filter(isReport).map((e) => e.assignmentId));
  const allPlans = state.entries.filter((p) => p.status === 'planned' && p.day >= start && p.day <= end);
  const changedSite = (e: Entry) => {
    if (!isReport(e)) return false;
    const scheduled = allPlans.filter((p) => p.personId === e.personId && p.day === e.day);
    return scheduled.length > 0 && !scheduled.some((p) => p.jobId === e.jobId && p.site === e.site);
  };
  const missing = (e: Entry) => e.status === 'planned' && e.day < today && !confirmed.has(e.id);
  const gaps = plans.filter(missing);
  const last = reports
    .map((e) => e.updated)
    .sort()
    .pop();
  const nameOf = (id: string) => names.get(id) || 'Former employee · ' + id.slice(-6);
  const jobOf = (e: Entry) => (e.jobId ? jobNames.get(e.jobId) || e.site : e.site);
  const groupKey = (e: Entry) => (byJob ? (e.jobId ? 'job:' + e.jobId : 'site:' + e.site) : e.personId);
  const groups = new Map<string, { label: string; rows: Entry[]; filter: Omit<Scope, 'day'> }>();
  if (!byJob) {
    for (const [id, label] of workers)
      if (!selectedPerson || selectedPerson === id) groups.set(id, { label, rows: [], filter: { personId: id } });
  } else if (selectedJob) {
    groups.set('job:' + selectedJob, {
      label: jobNames.get(selectedJob) || 'Job',
      rows: [],
      filter: { jobId: selectedJob },
    });
  }
  for (const e of entries) {
    if (timesheets && e.status === 'planned' && !missing(e)) continue;
    const key = groupKey(e);
    if (!groups.has(key))
      groups.set(key, {
        label: byJob ? jobOf(e) : nameOf(e.personId),
        rows: [],
        filter: byJob ? { jobId: e.jobId, site: e.jobId ? undefined : e.site } : { personId: e.personId },
      });
    groups.get(key)?.rows.push(e);
  }
  const roster = new Map(db.people.map((p) => [p.id, personName(p)]));
  const visiblePeople = byJob ? new Set(entries.map((e) => e.personId)) : new Set(groups.keys());
  const employeeName = (id: string) => roster.get(id) || 'Former employee';
  function jump(day: string) {
    if (!day) return;
    setAnchor(day);
    if (period === 'Range' && (day > until || addDays(day, 30) < until)) setUntil(addDays(day, 6));
  }
  function open(title: string, rows: Entry[], scope?: Scope) {
    setDetail({ title, ids: rows.map((e) => e.id), scope });
  }
  const defaultScope = {
    personId: selectedPerson || undefined,
    jobId: selectedJob,
    day: today >= start && today <= end ? today : start,
  };
  const create = (planned: boolean, scope: Scope = defaultScope) => {
    setDetail(undefined);
    setEditor({ kind: 'new', planned, ...scope });
  };
  const step = period === 'Week' ? 7 : 1;

  return (
    <section className="crew-board" aria-label="Crew board">
      <PageEvidence
        label="Crew board"
        jobName={selectedJob ? jobNames.get(selectedJob) : undefined}
        scope={{
          start,
          end,
          timeZone: 'America/Los_Angeles',
          groupBy: byJob ? 'site' : 'employee',
          employee: selectedPerson ? employeeName(selectedPerson) : undefined,
          site: selectedJob === '' ? 'Non-job sites' : jobNames.get(selectedJob ?? ''),
          scheduled: sum(plans),
          reported: sum(reports),
          approved: sum(reports.filter((e) => e.status === 'approved')),
          coverage:
            'Visible crew only. Approval is included in reported hours. Empty days have no report. Use Employee contacts to mark existing people.',
        }}
        rows={[
          ...Array.from(visiblePeople, (id) => ({ employee: employeeName(id) })),
          ...entries.map((e) => ({
            employee: employeeName(e.personId),
            day: e.day,
            job: jobOf(e),
            site: e.site,
            minutes: e.minutes,
            status: e.status,
            missingReport: missing(e),
            changedSite: changedSite(e),
          })),
        ]}
      />
      <div className="crew-actions">
        <div className="crew-options mr-auto">
          {(['Day', 'Week', 'Range'] as const).map((mode) => (
            <button
              key={mode}
              aria-pressed={period === mode}
              onClick={() => {
                if (mode === 'Range') setUntil(addDays(anchor, 6));
                setPeriod(mode);
              }}
            >
              {mode}
            </button>
          ))}
        </div>
        {!schedule && (
          <Button variant="outline" disabled={!pending.length} onClick={() => open('Review hours', pending)}>
            <ClipboardCheck />
            Review ({pending.length})
          </Button>
        )}
        {!timesheets && (
          <Button variant="outline" onClick={() => create(true)}>
            <CalendarPlus />
            Schedule crew
          </Button>
        )}
        {!schedule && (
          <Button onClick={() => create(false, { ...defaultScope, day: start > today ? today : defaultScope.day })}>
            <Plus />
            Log hours
          </Button>
        )}
      </div>
      <div className="crew-actions">
        {period !== 'Range' && (
          <Button variant="outline" size="icon" aria-label="Previous" onClick={() => jump(addDays(anchor, -step))}>
            <ChevronLeft />
          </Button>
        )}
        <input type="date" aria-label="Board date" value={anchor} onChange={(e) => jump(e.target.value)} />
        {period === 'Range' ? (
          <>
            to{' '}
            <input
              type="date"
              aria-label="Through"
              min={anchor}
              max={addDays(anchor, 30)}
              value={until}
              onChange={(e) => {
                if (e.target.value >= anchor && e.target.value <= addDays(anchor, 30)) setUntil(e.target.value);
              }}
            />
          </>
        ) : (
          <Button variant="outline" size="icon" aria-label="Next" onClick={() => jump(addDays(anchor, step))}>
            <ChevronRight />
          </Button>
        )}
        <Button variant="ghost" onClick={() => jump(today)}>
          Today
        </Button>
        <div className="crew-options">
          <button aria-pressed={!byJob} onClick={() => setByJob(false)}>
            By employee
          </button>
          <button aria-pressed={byJob} onClick={() => setByJob(true)}>
            By job
          </button>
        </div>
        {!personId && (
          <select value={person} aria-label="Filter by employee" onChange={(e) => setPerson(e.target.value)}>
            <option value="">All employees</option>
            {[...workers].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        {jobId === undefined && (
          <select
            value={job === undefined ? '*' : job}
            aria-label="Filter by job"
            onChange={(e) => setJob(e.target.value === '*' ? undefined : e.target.value)}
          >
            <option value="*">All sites</option>
            {shop && <option value="">Non-job sites</option>}
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="crew-summary">
        <span>
          Scheduled <b>{sum(plans)}</b>
        </span>
        {!schedule && (
          <>
            <span>
              Reported <b>{sum(reports)}</b>
            </span>
            <span>
              Approved <b>{sum(reports.filter((e) => e.status === 'approved'))}</b>
            </span>
          </>
        )}
        {gaps.length > 0 && (
          <button className="text-destructive underline" onClick={() => open('Missing reports', gaps)}>
            {gaps.length} missing
          </button>
        )}
        {last && <span className="ml-auto">Last update {stamp(last)} PT</span>}
        {records.some((e) => e.status === 'cancelled') && (
          <button
            className="underline"
            onClick={() =>
              open(
                'Cancelled entries',
                records.filter((e) => e.status === 'cancelled'),
              )
            }
          >
            Cancelled
          </button>
        )}
      </div>
      {groups.size === 0 ? (
        <div className="crew-empty">
          {workers.size
            ? 'No assignments or hours for this view. Choose another week or schedule the crew.'
            : 'Mark a person as an employee in Contacts to start tracking time.'}
        </div>
      ) : (
        <div className="crew-scroll">
          <table className="crew-grid">
            <thead>
              <tr>
                <th>{byJob ? 'Job or site' : 'Employee'}</th>
                {days.map((day) => (
                  <th key={day} data-today={day === today}>
                    <button
                      onClick={() => {
                        jump(day);
                        setPeriod('Day');
                      }}
                    >
                      {weekday.format(new Date(day + 'T12:00'))}
                    </button>
                  </th>
                ))}
                {days.length > 1 && <th>{schedule ? 'Scheduled' : 'Reported'}</th>}
              </tr>
            </thead>
            <tbody>
              {[...groups].map(([key, { label, rows, filter }]) => (
                <tr key={key}>
                  <th scope="row">
                    {!byJob && db.people.some((p) => p.id === key) ? (
                      <Link className="hover:underline" to={contactHref('person', key)}>
                        {label}
                      </Link>
                    ) : (
                      label
                    )}
                  </th>
                  {days.map((day) => {
                    const cell = rows
                      .filter((e) => e.day === day)
                      .sort((a, b) => Number(isReport(a)) - Number(isReport(b)) || (a.start ?? 0) - (b.start ?? 0));
                    const scope = { ...defaultScope, ...filter, day };
                    const paid = !byJob && payroll && cell.some(isReport) ? dayStatus(state, key, day) : '';
                    return (
                      <td key={day} data-today={day === today}>
                        <button
                          className="crew-cell"
                          disabled={timesheets && !cell.length && day > today}
                          aria-label={
                            label +
                            ' · ' +
                            fmtDate(day) +
                            (cell.length
                              ? ' · ' +
                                cell
                                  .map((e) => e.site + ' ' + hoursLabel(e.minutes) + ' ' + statuses[e.status])
                                  .join(', ')
                              : ' · Add')
                          }
                          onClick={() =>
                            cell.length
                              ? open(label + ' · ' + fmtDate(day), cell, scope)
                              : create(schedule || day > today, scope)
                          }
                        >
                          {!cell.length && (
                            <span className="crew-empty-cell">
                              <Plus size={15} />
                            </span>
                          )}
                          {cell.map((e) => (
                            <span
                              className="crew-block"
                              key={e.id}
                              data-state={missing(e) ? 'missing' : e.status}
                              title={e.site}
                            >
                              <strong>{byJob ? nameOf(e.personId) : jobOf(e)}</strong>
                              {!byJob && e.site !== jobOf(e) && <span>{e.site}</span>}
                              {changedSite(e) && <span>Different site</span>}
                              <span>
                                {e.start != null && clockText(e.start) + ' · '}
                                {e.status !== 'absent' && hoursLabel(e.minutes) + ' · '}
                                {missing(e) ? 'Missing report' : statuses[e.status]}
                              </span>
                            </span>
                          ))}
                          {paid && (
                            <small className="crew-pay-state" data-paid={paid === 'Paid'}>
                              {paid}
                            </small>
                          )}
                        </button>
                      </td>
                    );
                  })}
                  {days.length > 1 && (
                    <td className="crew-total">
                      {sum(rows.filter((e) => (schedule ? e.status === 'planned' : isReport(e))))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="crew-note">
        Pacific time · Select a day to see details. Empty cells have no report or assignment. Approved time counts
        toward reported hours.
      </p>
      {editor && (
        <CrewEditor
          {...props}
          target={editor}
          today={today}
          jobs={jobs}
          shop={shop}
          workers={workers}
          close={() => setEditor(undefined)}
        />
      )}
      {detail && (
        <Review
          {...props}
          title={detail.title}
          rows={records.filter((e) => detail.ids.includes(e.id))}
          today={today}
          confirmed={confirmed}
          close={() => setDetail(undefined)}
          edit={(target) => {
            setDetail(undefined);
            setEditor(target);
          }}
          create={detail.scope ? (planned) => create(planned, detail.scope) : undefined}
          future={!!detail.scope && detail.scope.day > today}
          nameOf={nameOf}
          jobOf={jobOf}
        />
      )}
    </section>
  );
}

type ReviewProps = CrewProps & {
  title: string;
  rows: Entry[];
  today: string;
  confirmed: Set<string | undefined>;
  close: () => void;
  edit: (target: EditTarget) => void;
  create?: (planned: boolean) => void;
  future: boolean;
  nameOf: (id: string) => string;
  jobOf: (e: Entry) => string;
};

function Review({
  title,
  rows,
  today,
  confirmed,
  close,
  edit,
  create,
  future,
  nameOf,
  jobOf,
  state,
  busy,
  send,
}: ReviewProps) {
  const [revision] = useState(state.revision);
  const [selected, setSelected] = useState<string[]>([]);
  const [action, setAction] = useState<{ ids: string[]; status: 'absent' | 'cancelled' | 'draft' }>();
  const [reason, setReason] = useState('');
  const reviewer = ['owner', 'payroll', 'reviewer'].includes(state.role);
  const checked = rows.filter((e) => selected.includes(e.id));
  const drafts = checked.filter((e) => e.status === 'draft');
  const submitted = checked.filter((e) => e.status === 'submitted');
  const [error, setError] = useState('');
  async function update(ids: string[], status: 'submitted' | 'approved' | 'cancelled' | 'draft' | 'absent') {
    if (revision !== state.revision) {
      setError('Crew changed. Reopen the review before updating these rows.');
      return;
    }
    if (await send({ type: 'transition', ids, status, reason: reason.trim() || undefined })) close();
    else setError('Could not update these entries. Refresh the board and try again.');
  }
  return (
    <Modal title={title} onClose={() => !busy && close()} presentation="sheet">
      <div className="crew-review crew-stack">
        {action ? (
          <>
            <strong>
              {action.status === 'absent'
                ? 'Did not work'
                : action.status === 'draft'
                  ? 'Return to draft'
                  : 'Cancel entry'}{' '}
              ·{' '}
              {rows
                .filter((e) => action.ids.includes(e.id))
                .map((e) => nameOf(e.personId) + ' · ' + e.site + ' · ' + fmtDate(e.day))
                .join(', ')}
            </strong>
            <Field label="Reason">
              <textarea maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <div className="crew-actions">
              <Button
                variant="outline"
                onClick={() => {
                  setAction(undefined);
                  setReason('');
                }}
              >
                Back
              </Button>
              <Button disabled={!reason.trim() || busy} onClick={() => update(action.ids, action.status)}>
                Confirm
              </Button>
            </div>
          </>
        ) : (
          <>
            {create && (
              <div className="crew-actions">
                <Button variant="outline" onClick={() => create(true)}>
                  <CalendarPlus />
                  Schedule crew
                </Button>
                {!future && (
                  <Button onClick={() => create(false)}>
                    <Plus />
                    Log hours
                  </Button>
                )}
              </div>
            )}
            {rows.map((e) => {
              const locked =
                e.locked || state.batches.some((b) => !b.void && b.allocations.some((a) => a.entryId === e.id));
              const canEdit = !locked && (e.status === 'draft' || (e.status === 'planned' && !confirmed.has(e.id)));
              const selectable = !locked && (e.status === 'draft' || (e.status === 'submitted' && reviewer));
              return (
                <div key={e.id} className="crew-entry">
                  <label className="crew-actions">
                    {selectable && (
                      <input
                        type="checkbox"
                        checked={selected.includes(e.id)}
                        onChange={(event) =>
                          setSelected(event.target.checked ? [...selected, e.id] : selected.filter((id) => id !== e.id))
                        }
                      />
                    )}
                    <strong className="mr-auto">
                      {nameOf(e.personId)} · {fmtDate(e.day)}
                    </strong>
                    {locked ? 'Locked' : statuses[e.status]}
                  </label>
                  <div>
                    {jobOf(e)}
                    {e.site !== jobOf(e) && ' · ' + e.site} · {hoursLabel(e.minutes)}
                    {e.start != null &&
                      ' · ' + clockText(e.start) + '–' + clockText(e.start + e.minutes + (e.breakMinutes ?? 0))}
                    {!!e.breakMinutes && ' · ' + e.breakMinutes + ' min break'}
                  </div>
                  {e.source && <p>{e.source}</p>}
                  {e.reason && <p>Reason · {e.reason}</p>}
                  <p className="crew-note">
                    Updated {stamp(e.updated)} PT · {e.actor}
                  </p>
                  {!!e.history?.length && (
                    <details>
                      <summary>History</summary>
                      {e.history.map((h, i) => (
                        <p className="crew-note" key={i}>
                          {stamp(h.updated)} PT · {h.actor} · {statuses[h.status]} {h.reason}
                        </p>
                      ))}
                    </details>
                  )}
                  <div className="crew-actions">
                    {canEdit && e.status === 'planned' && e.day <= today && (
                      <>
                        <Button size="sm" onClick={() => edit({ kind: 'confirm', entry: e })}>
                          Confirm worked
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setAction({ ids: [e.id], status: 'absent' })}
                        >
                          Did not work
                        </Button>
                      </>
                    )}
                    {canEdit && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => edit({ kind: 'edit', entry: e })}>
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setAction({ ids: [e.id], status: 'cancelled' })}
                        >
                          Cancel entry
                        </Button>
                      </>
                    )}
                    {!locked && reviewer && (e.status === 'approved' || e.status === 'submitted') && (
                      <Button size="sm" variant="outline" onClick={() => setAction({ ids: [e.id], status: 'draft' })}>
                        Return to draft
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
            {rows.some((e) => e.status === 'draft' || (reviewer && e.status === 'submitted')) && (
              <div className="crew-footer crew-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setSelected(
                      selected.length
                        ? []
                        : rows
                            .filter((e) => e.status === 'draft' || (reviewer && e.status === 'submitted'))
                            .map((e) => e.id),
                    )
                  }
                >
                  {selected.length ? 'Clear' : 'Select all'}
                </Button>
                <Button
                  disabled={!drafts.length || busy}
                  onClick={() =>
                    update(
                      drafts.map((e) => e.id),
                      'submitted',
                    )
                  }
                >
                  Submit ({drafts.length})
                </Button>
                {reviewer && (
                  <Button
                    disabled={!submitted.length || busy}
                    onClick={() =>
                      update(
                        submitted.map((e) => e.id),
                        'approved',
                      )
                    }
                  >
                    Approve ({submitted.length})
                  </Button>
                )}
              </div>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
