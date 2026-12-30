import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Copy, Plus, X } from 'lucide-react';
import { PageEvidence } from '../../components/PageEvidence';
import { Button } from '../../components/ui/button';
import { addDays } from '../../model';
import { personName } from '../../lookups';
import { contactHref } from '../../urls';
import { checkShifts, durationText, hoursLabel, isReport, parseHours } from './boardRules';
import { pacificDay } from './report';
import type { CrewProps, Shift } from './types';
import type { useCrew } from './service';
import './Daily.css';

type Line = { job: string; site: string; hours: string };
const blank = (): Line => ({ job: '', site: '', hours: '' });
const total = (rows: Shift[]) => hoursLabel(rows.reduce((n, r) => n + r.minutes, 0));

export default function Daily({
  db,
  state,
  busy,
  send,
}: Omit<CrewProps, 'send'> & Pick<ReturnType<typeof useCrew>, 'send'>) {
  const today = pacificDay();
  const [day, setDay] = useState(today);
  const [lines, setLines] = useState<Record<string, Line[]>>({});
  const [note, setNote] = useState('');
  const [selected, select] = useState<string[]>([]);
  const [bulk, setBulk] = useState<Line>(blank);
  const [message, say] = useState('');
  const employees = db.people.filter((p) => p.isEmployee);
  const all = ['owner', 'payroll'].includes(state.role);
  const jobs = db.jobs.filter((j) => all || state.jobIds.includes(j.id));
  const shop = all || state.shop;
  const reports = state.entries.filter((e) => isReport(e) && e.day === day);
  const used = new Set(reports.map((e) => e.assignmentId));
  const plans = state.entries.filter((e) => e.status === 'planned' && e.day === day && !used.has(e.id));
  const previous = state.entries.filter((e) => isReport(e) && e.day === addDays(day, -1));
  const current = (id: string) => lines[id] ?? [blank()];
  const active = (l: Line) => !!(l.job || l.site.trim() || l.hours.trim());
  const rows = employees.flatMap((p) =>
    current(p.id)
      .filter(active)
      .map((l) => ({
        day,
        personId: p.id,
        jobId: l.job === 'other' ? '' : l.job,
        site: l.site.trim(),
        minutes: parseHours(l.hours),
      })),
  );
  const check = checkShifts(rows, reports, false);
  const error = check.duplicate
    ? 'These hours match an existing row. Check Timesheets.'
    : check.error ||
      (rows.some((r) => (!r.jobId ? !shop : !jobs.some((j) => j.id === r.jobId)))
        ? 'Choose a permitted location.'
        : '');
  const dirty = rows.length > 0 || !!note || active(bulk);
  const changeDay = (value: string) => {
    if (!value || value > today || value === day || (dirty && !confirm('Discard unsaved hours and notes?'))) return;
    setDay(value);
    setLines({});
    setNote('');
    select([]);
    setBulk(blank());
    say('');
  };
  function update(id: string, next: Line[]) {
    setLines({ ...lines, [id]: next });
    say('');
  }
  function copy(schedule: boolean) {
    const next = { ...lines };
    let count = 0;
    for (const p of employees) {
      if (current(p.id).some(active) || (!schedule && reports.some((r) => r.personId === p.id))) continue;
      const found = (schedule ? plans : previous).filter(
        (e) => e.personId === p.id && (e.jobId ? jobs.some((j) => j.id === e.jobId) : shop),
      );
      if (!found.length) continue;
      next[p.id] = found.map((e) => ({
        job: e.jobId || 'other',
        site: e.site,
        hours: e.minutes ? durationText(e.minutes) : '',
      }));
      count += found.length;
    }
    setLines(next);
    say(
      count ? 'Copied ' + count + ' shifts. Check the hours before submitting.' : 'No available shifts for empty rows.',
    );
  }
  function fields(l: Line, label: string, set: (line: Line) => void) {
    return (
      <>
        <div className="daily-place">
          <select
            aria-label={'Location for ' + label}
            value={l.job}
            onChange={(e) => {
              const job = e.target.value,
                j = jobs.find((j) => j.id === job);
              set({ ...l, job, site: j?.address || j?.name || '' });
            }}
          >
            <option value="">Choose location</option>
            {shop && <option value="other">Other site or office</option>}
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
          {l.job === 'other' && (
            <input
              aria-label={'Site for ' + label}
              placeholder="Office, shop or address"
              value={l.site}
              onChange={(e) => set({ ...l, site: e.target.value })}
            />
          )}
        </div>
        <input
          aria-label={'Hours for ' + label}
          placeholder="Hours"
          inputMode="decimal"
          value={l.hours}
          onChange={(e) => set({ ...l, hours: e.target.value })}
        />
      </>
    );
  }
  async function submit() {
    if (!rows.length || error || busy) return;
    say('');
    if (await send({ type: 'report', rows, source: note.trim() })) {
      say(total(rows) + ' submitted for review.');
      setLines({});
      setNote('');
      select([]);
      setBulk(blank());
    }
  }
  return (
    <section data-unsaved={dirty} className="daily" aria-label="Report hours">
      <PageEvidence
        label="Report hours"
        scope={{
          day,
          timeZone: 'America/Los_Angeles',
          coverage: 'Saved hours only. Resolve people and jobs before reporting.',
        }}
        rows={employees.map((p) => ({
          employee: personName(p),
          reports: reports
            .filter((e) => e.personId === p.id)
            .map((e) => ({ site: e.site, minutes: e.minutes, status: e.status })),
        }))}
      />
      <fieldset disabled={busy}>
        <div className="daily-bar">
          <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => changeDay(addDays(day, -1))}>
            <ChevronLeft />
          </Button>
          <input
            type="date"
            aria-label="Work date"
            max={today}
            value={day}
            onChange={(e) => changeDay(e.target.value)}
          />
          <Button
            variant="outline"
            size="icon"
            disabled={day >= today}
            aria-label="Next day"
            onClick={() => changeDay(addDays(day, 1))}
          >
            <ChevronRight />
          </Button>
          {day !== today && (
            <Button variant="ghost" onClick={() => changeDay(today)}>
              Today
            </Button>
          )}
          <span className="flex-1" />
          {plans.length > 0 && (
            <Button variant="outline" onClick={() => copy(true)}>
              Use schedule ({plans.length})
            </Button>
          )}
          <Button variant="outline" disabled={!previous.length} onClick={() => copy(false)}>
            <Copy />
            {day === today ? 'Copy yesterday' : 'Copy previous day'}
          </Button>
        </div>
        <p className="text-muted-foreground text-sm">
          Enter hours only for people who worked. Select several names to fill in the same shift.
        </p>
        {!employees.length ? (
          <p>Mark people as employees in Contacts to get started.</p>
        ) : (
          <>
            <div className="daily-card">
              <div className="daily-row daily-head">
                <label>
                  <input
                    type="checkbox"
                    aria-label="Select all employees"
                    checked={selected.length === employees.length}
                    onChange={(e) => select(e.target.checked ? employees.map((p) => p.id) : [])}
                  />{' '}
                  Employee
                </label>
                <span>Job or location</span>
                <span>Hours</span>
              </div>
              {selected.length > 0 && (
                <div className="daily-row daily-bulk">
                  <strong>{selected.length} selected</strong>
                  {fields(bulk, 'selected employees', setBulk)}
                  <Button
                    variant="outline"
                    disabled={!bulk.site.trim() || !parseHours(bulk.hours)}
                    onClick={() => {
                      const next = { ...lines };
                      for (const id of selected) next[id] = [...current(id).filter(active), bulk];
                      setLines(next);
                      select([]);
                      setBulk(blank());
                      say('');
                    }}
                  >
                    Add shift
                  </Button>
                </div>
              )}
              {employees.map((p) => {
                const full = personName(p);
                const name = employees.some(
                  (other) => other.id !== p.id && personName(other).toLowerCase() === full.toLowerCase(),
                )
                  ? full + ' · ' + (p.email || p.id)
                  : full;
                const saved = reports.filter((e) => e.personId === p.id);
                const list = current(p.id);
                return (
                  <div className="daily-person" key={p.id}>
                    {list.map((line, i) => (
                      <div key={i} className="daily-row">
                        <div>
                          {i === 0 && (
                            <label>
                              <input
                                aria-label={'Select ' + name}
                                type="checkbox"
                                checked={selected.includes(p.id)}
                                onChange={(e) =>
                                  select(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
                                }
                              />
                              <Link
                                to={contactHref('person', p.id)}
                                className="hover:underline"
                                onClick={(event) => {
                                  if (dirty && !confirm('Discard unsaved hours and notes?')) event.preventDefault();
                                }}
                              >
                                {name}
                              </Link>
                            </label>
                          )}
                        </div>
                        {fields(line, name + ' ' + (i + 1), (value) =>
                          update(
                            p.id,
                            list.map((l, n) => (n === i ? value : l)),
                          ),
                        )}
                        <div className="daily-tools">
                          {i === 0 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={'Add location for ' + name}
                              onClick={() => update(p.id, [...list, blank()])}
                            >
                              <Plus />
                              Split
                            </Button>
                          )}
                          {(active(line) || list.length > 1) && (
                            <button
                              aria-label={'Clear shift for ' + name + ' ' + (i + 1)}
                              onClick={() =>
                                update(p.id, list.length === 1 ? [blank()] : list.filter((_, n) => n !== i))
                              }
                            >
                              <X size={16} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                    {saved.map((e) => (
                      <div key={e.id} className="daily-saved">
                        {jobs.find((j) => j.id === e.jobId)?.name || e.site} · {hoursLabel(e.minutes)} · {e.status}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <input
              aria-label="Report note"
              placeholder="Add a note (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="daily-bar">
              <span className="text-sm text-muted-foreground">{total(reports)} already reported</span>
              <span className="flex-1" />
              <strong>{total(rows)} new</strong>
              <Button disabled={!!error || !rows.length} onClick={submit}>
                Submit hours
              </Button>
            </div>
            <p role="status" className="text-sm">
              {error || message || (check.longDay ? 'Check shifts over 12 hours.' : '')}
            </p>
          </>
        )}
      </fieldset>
    </section>
  );
}
