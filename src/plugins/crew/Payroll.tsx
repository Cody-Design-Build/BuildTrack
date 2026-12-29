import { useState } from 'react';
import { Download, LockKeyhole, UserRoundCog } from 'lucide-react';
import { Field, Modal } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { personName } from '../../lookups';
import { downloadCsv } from '../../lib/downloads';
import { addDays, fmtDate, money, plural } from '../../model';
import { hoursLabel, isReport } from './boardRules';
import {
  allocate,
  dayStatus,
  gross,
  paidFor,
  pricedRows,
  rateOn,
  worksheet,
  workweek,
  type Premium,
} from './payrollRules';
import type { Allocation, Batch, CrewProps, Entry, Payment } from './types';
import './Payroll.css';

const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
const todayYmd = () => pacific.format(new Date());
const usd = (cents: number) => money(cents / 100, true);
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function workerName(db: CrewProps['db'], id: string) {
  const p = db.people.find((p) => p.id === id);
  return personName(p) || id;
}

type ProfileProps = CrewProps & { id: string; close: () => void };
function Profile({ db, state, id, send, busy, close }: ProfileProps) {
  const [personId, choosePerson] = useState(id);
  const [notice, setNotice] = useState('');
  const [day, setDay] = useState(todayYmd);
  const [rate, setRate] = useState('');
  const [draft, setDraft] = useState<{ revision: number; value: string }>();
  const mapping = draft?.revision === state.revision ? draft.value : (state.mappings[personId] ?? '');
  const archived = !db.people.some((p) => p.id === personId && p.isEmployee);
  const active = rateOn(state.rates, { personId, day: todayYmd() });
  const history = state.rates.filter((r) => r.personId === personId).sort((a, b) => b.day.localeCompare(a.day));
  const sameDay = history.find((r) => r.day === day);
  const people = db.people.filter(
    (p) => p.isEmployee || p.id === id || state.mappings[p.id] || state.rates.some((r) => r.personId === p.id),
  );
  return (
    <Modal title="Employee pay" presentation="sheet" onClose={close}>
      <Field label="Employee">
        <select
          aria-label="Employee"
          disabled={busy}
          value={personId}
          onChange={(e) => {
            choosePerson(e.target.value);
            setDraft(undefined);
            setDay(todayYmd());
            setRate('');
            setNotice('');
          }}
        >
          <option value="">Choose an employee</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {workerName(db, p.id)} · {p.email || p.id}
            </option>
          ))}
        </select>
      </Field>
      {!people.length && <p>Mark a person as an employee in Contacts to set up pay.</p>}
      {personId && (
        <>
          <div className="pay-note">
            <LockKeyhole size={16} />
            Only the owner and payroll staff can see pay details.
          </div>
          {archived && <p>Mark this person as an employee in Contacts to change pay details.</p>}
          <form
            className="pay-panel"
            onSubmit={async (event) => {
              event.preventDefault();
              if (archived) return;
              if (
                sameDay &&
                !window.confirm(
                  'Replace the hourly rate effective ' +
                    fmtDate(day) +
                    '? Affected unbatched time will need approval again.',
                )
              )
                return;
              setNotice('');
              if (await send({ type: 'rate', rate: { personId, day, cents: Math.round(Number(rate) * 100) } })) {
                setRate('');
                setNotice('Hourly rate saved. Review affected time on the board.');
              }
            }}
          >
            <strong>Current pay · {active ? usd(active) + '/hour' : 'No rate yet'}</strong>
            <div className="pay-fields">
              <Field label="Effective date">
                <input disabled={archived} required type="date" value={day} onChange={(e) => setDay(e.target.value)} />
              </Field>
              <Field label="Hourly rate (USD)">
                <input
                  required
                  type="number"
                  min="0.01"
                  max="100000"
                  disabled={archived}
                  step="0.01"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
            </div>
            <span className="pay-hint">
              A rate change may send approved hours back for review. Frozen worksheets retain their original rates.
            </span>
            <Button disabled={busy || archived} type="submit">
              {sameDay ? 'Replace rate' : 'Save rate'}
            </Button>
            {history.map((r) => (
              <div className="pay-between" key={r.day}>
                <span>{fmtDate(r.day)}</span>
                <strong>{usd(r.cents)}/hr</strong>
              </div>
            ))}
          </form>
          <form
            className="pay-panel"
            onSubmit={async (event) => {
              event.preventDefault();
              if (archived) return;
              setNotice('');
              if (await send({ type: 'map', personId, employeeId: mapping.trim() }))
                setNotice('Gusto employee link saved.');
            }}
          >
            <Field label="Gusto employee ID">
              <input
                disabled={archived}
                maxLength={128}
                required
                autoComplete="off"
                value={mapping}
                onChange={(e) => setDraft({ revision: state.revision, value: e.target.value })}
              />
            </Field>
            <label className="pay-check" key={personId + mapping}>
              <input disabled={archived} required type="checkbox" />I verified this employee ID in Gusto.
            </label>
            <Button
              type="submit"
              variant="outline"
              disabled={busy || archived || !mapping.trim() || mapping.trim() === state.mappings[personId]}
            >
              Save Gusto link
            </Button>
          </form>
          <span role="status">{notice}</span>
        </>
      )}
    </Modal>
  );
}

function Earnings({ allocations }: { allocations: Allocation[] }) {
  const categories = { regular: 0, overtime: 0, double: 0 };
  for (const a of allocations) categories[a.category] += a.minutes;
  return (
    <div className="pay-hint">
      Regular {hoursLabel(categories.regular)} · 1.5× {hoursLabel(categories.overtime)} · 2×{' '}
      {hoursLabel(categories.double)}
    </div>
  );
}

function Prepare({
  db,
  state,
  busy,
  send,
  openProfile,
  prepared,
}: CrewProps & { openProfile: (id: string) => void; prepared: (id: string) => void }) {
  const today = todayYmd();
  const [start, setStart] = useState(addDays(today, -6));
  const [end, setEnd] = useState(today);
  const [payday, setPayday] = useState('');
  const [schedule, setSchedule] = useState('');
  const [filter, setFilter] = useState('');
  const [firstDay, setFirstDay] = useState('');
  const [premiums, setPremiums] = useState<Record<string, Premium>>({});
  const [reviewedRevision, setReviewedRevision] = useState<number>();
  const reviewed = reviewedRevision === state.revision;
  const locked = new Set(state.batches.filter((b) => !b.void).flatMap((b) => b.allocations.map((a) => a.entryId)));
  const all = state.entries.filter(isReport);
  const roster = Array.from(new Set(all.map((e) => e.personId)));
  const pending = all
    .filter(
      (e) => (!filter || e.personId === filter) && start && end && e.day >= start && e.day <= end && !locked.has(e.id),
    )
    .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  const missed = state.entries.filter(
    (e) =>
      e.status === 'planned' &&
      (!filter || e.personId === filter) &&
      start &&
      end &&
      e.day >= start &&
      e.day <= end &&
      !all.some((line) => line.assignmentId === e.id),
  );
  const employees = Array.from(new Set(pending.map((e) => e.personId)));
  const lines = pending.map((entry) => {
    const { id, personId } = entry;
    const premium = premiums[id] ?? { overtime: 0, double: 0 };
    const cents = state.snapshots[id];
    const employeeId = state.mappings[personId];
    const parts = allocate(entry, { worker: entry.worker || workerName(db, personId), cents, employeeId }, premium);
    let issue = '';
    if (entry.status !== 'approved') issue = 'Needs approval';
    else if (!cents || rateOn(state.rates, entry) !== cents) issue = 'Check rate and reapprove';
    else if (!employeeId) issue = 'Link Gusto employee';
    else if (!parts.length) issue = 'Check premium minutes';
    return { entry, issue, premium, parts: issue ? [] : parts };
  });
  const allocations = lines.flatMap((l) => l.parts);
  const issues = lines.filter((l) => l.issue).length;
  const minutes = (entries: Entry[]) => entries.reduce((n, e) => n + e.minutes, 0);
  const rangeError = end && start && (start > end || addDays(start, 365) < end || end > today);
  return (
    <form
      className="pay-panel"
      onChange={() => setReviewedRevision(undefined)}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!reviewed || issues || !allocations.length || !schedule.trim() || rangeError) return;
        const batch = { id: crypto.randomUUID(), start, end, payday, schedule: schedule.trim(), allocations };
        if (await send({ type: 'batch', batch })) prepared(batch.id);
      }}
    >
      <div className="pay-between">
        <strong>Prepare a worksheet</strong>
        <span className="pay-hint">For manual entry in Gusto</span>
      </div>
      <div className="pay-fields">
        <Field label="Include">
          <select aria-label="Include" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All employees</option>
            {roster.map((id) => (
              <option key={id} value={id}>
                {workerName(db, id)} · {state.mappings[id] || id}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Pay schedule">
          <input
            required
            maxLength={150}
            value={schedule}
            onChange={(e) => setSchedule(e.target.value)}
            placeholder="Schedule name"
          />
        </Field>
        <Field label="Workweek starts">
          <select aria-label="Workweek starts" required value={firstDay} onChange={(e) => setFirstDay(e.target.value)}>
            <option value="">Choose day</option>
            {days.map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Period start">
          <input type="date" required max={today} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Period end">
          <input type="date" required max={today} min={start} value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field label="Payday">
          <input type="date" required min={end} value={payday} onChange={(e) => setPayday(e.target.value)} />
        </Field>
      </div>
      {rangeError && <p role="alert">Choose up to 366 consecutive work dates through today.</p>}
      {missed.length > 0 && (
        <details className="pay-warning">
          <summary>{plural(missed.length, 'assignment')} without linked reports</summary>
          {missed.map((e) => (
            <div key={e.id}>
              {workerName(db, e.personId)} · {fmtDate(e.day)} · {e.site}
            </div>
          ))}
        </details>
      )}
      {!pending.length ? (
        <p className="pay-hint">
          No unbatched time in this period. Report hours on the crew board or choose another period.
        </p>
      ) : (
        <>
          <div className="pay-between">
            <strong>
              {plural(employees.length, 'employee')} · {hoursLabel(minutes(pending))} reported
            </strong>
            {issues ? (
              <span className="pay-warning">{issues === 1 ? '1 row needs review' : issues + ' rows need review'}</span>
            ) : (
              <strong>Estimated gross {usd(gross(allocations))}</strong>
            )}
          </div>
          {employees.map((personId) => {
            const personLines = lines.filter((l) => l.entry.personId === personId);
            const weeks = Array.from(
              new Set(personLines.map((l) => (firstDay ? workweek(l.entry.day, Number(firstDay)) : ''))),
            );
            const worker = personLines[0].entry.worker || workerName(db, personId);
            return (
              <section key={personId} className="pay-worker">
                <div className="pay-between">
                  <div>
                    <strong>{worker}</strong> · {state.mappings[personId] || personId} ·{' '}
                    {hoursLabel(minutes(personLines.map((l) => l.entry)))}{' '}
                    {personLines.every((l) => !l.issue) && ' · ' + usd(gross(personLines.flatMap((l) => l.parts)))}
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => openProfile(personId)}>
                    Pay profile
                  </Button>
                </div>
                {personLines.every((l) => !l.issue) && <Earnings allocations={personLines.flatMap((l) => l.parts)} />}
                {weeks.map((week) => {
                  const weekLines = personLines.filter(
                    (l) => !week || workweek(l.entry.day, Number(firstDay)) === week,
                  );
                  const weekTotal = minutes(
                    all.filter((e) => e.personId === personId && e.day >= week && e.day <= addDays(week, 6)),
                  );
                  return (
                    <div key={week}>
                      {week && (
                        <p className="pay-hint">
                          Week of {fmtDate(week)} · {hoursLabel(weekTotal)} across all jobs, including hours outside
                          this worksheet
                        </p>
                      )}
                      {weekLines.map(({ entry, issue, premium, parts }) => (
                        <div className="pay-line" key={entry.id}>
                          <div>
                            <strong>
                              {fmtDate(entry.day)} · {entry.site}
                            </strong>
                            <div>
                              {hoursLabel(entry.minutes)} ·{' '}
                              {issue ? <span className="pay-warning">{issue}</span> : usd(parts[0].cents) + '/hr'}
                            </div>
                          </div>
                          <div className="pay-premium">
                            {(['overtime', 'double'] as const).map((kind) => (
                              <Field key={kind} label={kind === 'overtime' ? '1.5× min' : '2× min'}>
                                <input
                                  type="number"
                                  min={0}
                                  max={entry.minutes}
                                  step={1}
                                  value={premium[kind] || ''}
                                  placeholder="0"
                                  aria-label={worker + ' ' + entry.day + ' ' + entry.site + ' ' + kind + ' minutes'}
                                  onChange={(e) =>
                                    setPremiums({
                                      ...premiums,
                                      [entry.id]: { ...premium, [kind]: Number(e.target.value) },
                                    })
                                  }
                                />
                              </Field>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </section>
            );
          })}
          <p className="pay-hint">
            Enter premium minutes on each line. Remaining minutes count as regular time. Check multiple rates, leave and
            other adjustments separately in Gusto.
          </p>
          <label className="pay-check">
            <input
              type="checkbox"
              required
              checked={reviewed}
              onChange={(e) => {
                e.stopPropagation();
                setReviewedRevision(e.target.checked ? state.revision : undefined);
              }}
            />
            I checked the workweeks, premiums, missing reports, rates and Gusto IDs.
          </label>
          <div className="pay-between">
            <span className="pay-hint">Freezing locks the time entries. It does not pay employees.</span>
            <Button type="submit" disabled={busy || !!issues || !!rangeError || !reviewed}>
              Freeze worksheet
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function Reconcile({
  state,
  batch,
  entryId,
  send,
  busy,
  close,
}: CrewProps & { batch: Batch; entryId: string; close: () => void }) {
  const lines = pricedRows(batch.allocations).filter((a) => a.entryId === entryId);
  const entry = lines[0];
  const { payments, minutes, amount, reversed } = paidFor(state.payments, entryId);
  const remaining = lines.reduce((n, a) => n + a.minutes, 0) - minutes;
  const balance = lines.reduce((n, a) => n + a.grossCents, 0) - amount;
  const [paid, setPaid] = useState(remaining);
  const [value, setValue] = useState((balance / 100).toFixed(2));
  const [day, setDay] = useState('');
  const [run, setRun] = useState('');
  const [reference, setReference] = useState('');
  const [reverse, setReverse] = useState<Payment>();
  const [error, setError] = useState('');
  const cents = Math.round(Number(value) * 100);
  if (!entry || batch.void) return null;
  return (
    <Modal title="Reconcile time" onClose={close} presentation="sheet">
      <div>
        <strong>
          {entry.worker} · {entry.employeeId}
        </strong>
        <div>
          {fmtDate(entry.day)} · {entry.site}
        </div>
        {lines.map((a) => (
          <p key={a.category}>
            {hoursLabel(a.minutes)} {a.category} · {usd(a.grossCents)}
          </p>
        ))}
      </div>
      {payments.map((p) => (
        <div key={p.id} className="pay-between">
          <div>
            <strong>
              {p.reversalOf ? 'Reversal' : reversed.has(p.id) ? 'Reversed' : 'Confirmed'} · {usd(p.amount)}
            </strong>
            <div className="pay-hint">
              {fmtDate(p.day)} · {hoursLabel(p.minutes)} · {p.run} · {p.reference}
            </div>
          </div>
          {!p.reversalOf && !reversed.has(p.id) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setReverse(p);
                setReference('');
                setDay('');
                setError('');
              }}
            >
              Reverse
            </Button>
          )}
        </div>
      ))}
      {remaining === 0 && balance !== 0 && (
        <p className="pay-warning">
          Gross pay differs by {usd(balance)}. Check the register and reverse any incorrect confirmation.
        </p>
      )}
      {(remaining > 0 || reverse) && (
        <form
          key={reverse?.id ?? 'pay'}
          className="pay-panel"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!reverse && ((paid === remaining && cents !== balance) || (paid < remaining && cents >= balance))) {
              setError(
                'Check gross pay against the worksheet. A partial payment must leave both time and pay outstanding.',
              );
              return;
            }
            if (!reverse && payments.some((p) => !p.reversalOf && p.reference === reference.trim())) {
              setError('That evidence has already been recorded for this entry.');
              return;
            }
            const payment = {
              id: crypto.randomUUID(),
              batchId: batch.id,
              entryId,
              day,
              reference: reference.trim(),
              run: reverse?.run ?? run.trim(),
              minutes: reverse?.minutes ?? paid,
              amount: reverse?.amount ?? cents,
              ...(reverse ? { reversalOf: reverse.id } : {}),
            };
            if (await send({ type: 'payment', payment })) close();
          }}
        >
          {reverse ? (
            <strong>
              Reverse {usd(reverse.amount)} · {reverse.reference}
            </strong>
          ) : (
            <>
              <strong>
                Outstanding · {hoursLabel(remaining)} · {usd(balance)}
              </strong>
              <Field label="Gusto run ID">
                <input required maxLength={150} value={run} onChange={(e) => setRun(e.target.value)} />
              </Field>
              <div className="pay-fields">
                <Field label="Paid minutes">
                  <input
                    required
                    type="number"
                    min={1}
                    max={remaining}
                    value={paid || ''}
                    onChange={(e) => setPaid(Number(e.target.value))}
                  />
                </Field>
                <Field label="Gross paid (USD)">
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </Field>
              </div>
            </>
          )}
          <Field label={reverse ? 'Reversal date' : 'Payment date'}>
            <input
              required
              type="date"
              max={todayYmd()}
              min={reverse?.day}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </Field>
          <Field label={reverse ? 'Reversal reason and reference' : 'Payment evidence reference'}>
            <input required maxLength={300} value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <label className="pay-check">
            <input required type="checkbox" />
            {reverse
              ? 'I verified the correction.'
              : 'I matched the payroll register and verified payment for these minutes.'}
          </label>
          <p className="pay-hint">This records evidence in BuildTrack. It does not move money or update Gusto.</p>
          {error && (
            <div role="alert" className="pay-warning">
              {error}
            </div>
          )}
          <Button
            type="submit"
            disabled={busy || !reference.trim() || (!reverse && !run.trim())}
            variant={reverse ? 'destructive' : 'default'}
          >
            {reverse ? 'Record reversal' : 'Confirm payment'}
          </Button>
        </form>
      )}
    </Modal>
  );
}

function Frozen(props: CrewProps & { batch: Batch }) {
  const { batch, busy, send, state } = props;
  const [entryId, setEntryId] = useState('');
  const rows = pricedRows(batch.allocations);
  const ids = Array.from(new Set(rows.map((a) => a.entryId)));
  const events = state.payments.filter((p) => p.batchId === batch.id);
  return (
    <div className="pay-panel">
      <div className="pay-between">
        <div>
          <strong>
            {batch.schedule} · {fmtDate(batch.start)} – {fmtDate(batch.end)}
          </strong>
          <div className="pay-hint">
            Payday {fmtDate(batch.payday)} · Worksheet {batch.id.slice(0, 8)}
          </div>
        </div>
        <strong>{batch.void ? 'Voided' : 'Estimated gross ' + usd(gross(batch.allocations))}</strong>
      </div>
      {!batch.void && (
        <>
          <div className="pay-between">
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                downloadCsv('worksheet-' + batch.start + '-' + batch.id.slice(0, 8) + '.csv', worksheet(batch))
              }
            >
              <Download />
              Download CSV
            </Button>
            {!events.length && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Void this unused worksheet and unlock the hours? Discard any downloaded copies.'))
                    void send({ type: 'void', batchId: batch.id });
                }}
              >
                Void unused worksheet
              </Button>
            )}
          </div>
          <p className="pay-hint">
            Use the private CSV for manual entry in Gusto. It includes exact minutes and rounded hours. Confirm payments
            only after matching each work entry to the register and payment evidence.
          </p>
          {Array.from(new Set(rows.map((a) => a.employeeId))).map((employeeId) => {
            const amounts = rows.filter((a) => a.employeeId === employeeId);
            return (
              <div key={employeeId}>
                <strong>
                  {amounts[0].worker} · {employeeId} · {usd(gross(amounts))}
                </strong>
                <Earnings allocations={amounts} />
              </div>
            );
          })}
          {ids.map((id) => {
            const parts = rows.filter((a) => a.entryId === id);
            const line = parts[0];
            const paid = paidFor(events, id);
            return (
              <div key={id} className="pay-line">
                <div>
                  <strong>
                    {line.worker} · {fmtDate(line.day)}
                  </strong>
                  <div>
                    {line.site} · {parts.map((a) => hoursLabel(a.minutes) + ' ' + a.category).join(' + ')}
                  </div>
                  <div className="pay-hint">Workday · {dayStatus(state, line.personId, line.day)}</div>
                </div>
                <div className="pay-between">
                  <span>
                    {usd(paid.amount)} of {usd(parts.reduce((n, a) => n + a.grossCents, 0))}
                  </span>
                  <Button size="sm" type="button" variant="outline" onClick={() => setEntryId(id)}>
                    Reconcile
                  </Button>
                </div>
              </div>
            );
          })}
          {entryId && (
            <Reconcile key={entryId + state.revision} {...props} entryId={entryId} close={() => setEntryId('')} />
          )}
        </>
      )}
    </div>
  );
}

export default function Payroll(props: CrewProps) {
  const { state, personId } = props;
  const [profile, setProfile] = useState<string | undefined>(personId);
  const [batchId, setBatchId] = useState('');
  const batch = state.batches.find((b) => b.id === batchId);
  if (state.role !== 'owner' && state.role !== 'payroll') return null;
  return (
    <div className="crew-payroll">
      <div className="pay-between">
        <Field label="Worksheet">
          <select aria-label="Worksheet" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">New worksheet</option>
            {[...state.batches].reverse().map((b) => (
              <option key={b.id} value={b.id}>
                {b.void ? 'Voided · ' : ''}
                {b.schedule} · {b.start} – {b.end} · {b.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </Field>
        <Button type="button" variant="outline" onClick={() => setProfile(personId ?? '')}>
          <UserRoundCog />
          Employee pay
        </Button>
      </div>
      {batch ? (
        <Frozen key={batch.id} {...props} batch={batch} />
      ) : (
        <Prepare {...props} openProfile={setProfile} prepared={setBatchId} />
      )}
      {profile !== undefined && <Profile {...props} id={profile} close={() => setProfile(undefined)} />}
    </div>
  );
}
