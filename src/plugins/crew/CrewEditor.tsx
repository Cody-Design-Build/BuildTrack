import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Field, Modal } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { fmtDate, plural } from '../../model';
import type { Job } from '../../data';
import {
  boardDates,
  defaultBreakDay,
  type BreakDay,
  buildRows,
  checkShifts,
  clockText,
  dayIndex,
  durationText,
  hoursLabel,
  isReport,
  matchingAssignments,
  parseHours,
  type InputRow,
} from './boardRules';
import type { CrewProps, Entry } from './types';

export type EditTarget =
  | { kind: 'new'; day: string; planned: boolean; personId?: string; jobId?: string; site?: string }
  | { kind: 'edit' | 'confirm'; entry: Entry };

type Props = CrewProps & {
  target: EditTarget;
  jobs: Job[];
  shop: boolean;
  workers: Map<string, string>;
  today: string;
  close: () => void;
};

function JobSelect({
  jobs,
  shop,
  value,
  onChange,
}: {
  jobs: Job[];
  shop: boolean;
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Field label="Job">
      <select required={!shop} value={value} onChange={(e) => onChange(e.target.value)}>
        {!shop && <option value="">Choose a job</option>}
        {shop && <option value="">Non-job site</option>}
        {jobs.map((j) => (
          <option key={j.id} value={j.id}>
            {j.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

const week = [1, 2, 3, 4, 5, 6, 0];
const shortDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function CrewEditor({ target, jobs, shop, workers, today, state, send, busy, close }: Props) {
  const original = target.kind === 'new' ? undefined : target.entry;
  const seed = target.kind === 'new' ? target : target.entry;
  const planned = target.kind === 'new' ? target.planned : target.kind === 'edit' && target.entry.status === 'planned';
  const replacing = target.kind === 'edit' ? target.entry.id : undefined;
  const correcting = target.kind === 'edit' && target.entry.status === 'submitted';
  const series = planned && !replacing;
  const [day, setDay] = useState(seed.day);
  const [until, setUntil] = useState(seed.day);
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [revision] = useState(state.revision);
  const [source, setSource] = useState(target.kind === 'edit' ? target.entry.source : '');
  const [linkPlans, setLinkPlans] = useState(true);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const address = (id: string) => jobs.find((j) => j.id === id)?.address || jobs.find((j) => j.id === id)?.name || '';
  const defaultJob = seed.jobId ?? '';
  const [defaults, setDefaults] = useState({
    jobId: defaultJob,
    site: seed.site ?? address(defaultJob),
    hours: original ? (original.minutes ? durationText(original.minutes) : '') : '8',
    start: original?.start == null ? '' : clockText(original.start),
    end:
      original?.start == null
        ? ''
        : clockText((original.start + original.minutes + (original.breakMinutes ?? 0)) % 1440),
    breakMinutes: original?.breakMinutes ?? 0,
  });
  const [breakDay, setBreakDay] = useState<BreakDay>();
  const [lines, setLines] = useState<InputRow[]>(seed.personId ? [{ ...defaults, personId: seed.personId }] : []);
  const patch = (i: number, changes: Partial<InputRow>) =>
    setLines(lines.map((line, index) => (i === index ? { ...line, ...changes } : line)));
  function apply(changes: Partial<typeof defaults>) {
    setDefaults({ ...defaults, ...changes });
    setLines(lines.map((line) => ({ ...line, ...changes })));
  }

  const range = series && until !== day;
  const dates = range ? boardDates(day, until, days) : day ? [day] : [];
  const rows = dates.length * lines.length > 500 ? [] : buildRows(lines, dates, breakDay);
  const existing = state.entries.filter((e) => e.id !== replacing && (planned ? e.status === 'planned' : isReport(e)));
  const validation = checkShifts(rows, existing, planned);
  const warning = validation.duplicate || validation.conflicts.length;
  const timed = Boolean(defaults.start || defaults.end);
  function validate() {
    if (revision !== state.revision) return 'Crew has changed. Reopen this form to review the latest data.';
    if (!dates.length) return 'Choose at least one valid date.';
    if (lines.length > 0 && (!rows.length || rows.length > 500)) return 'Save at most 500 rows at once.';
    if (rows.some((r) => !r.jobId && !shop)) return 'Choose a job.';
    if (!planned && rows.some((r) => r.day > today)) return 'Future dates can only be scheduled.';
    if (replacing && rows.length > 1) return 'Edit one day at a time. Add the next day separately.';
    if (planned && !timed && lines.some((line) => line.hours.trim() && !parseHours(line.hours))) {
      return 'Enter valid planned hours or leave them blank.';
    }
    return validation.error;
  }
  const problem = validate();
  const title = {
    confirm: 'Confirm worked',
    edit: planned ? 'Edit assignment' : 'Edit hours',
    new: planned ? 'Schedule crew' : 'Log hours',
  }[target.kind];
  const selected = new Set(lines.map((l) => l.personId));
  const previewMinutes = rows.reduce((sum, row) => sum + row.minutes, 0);
  const matches = target.kind === 'new' && !planned ? matchingAssignments(rows, state.entries) : [];
  const matchCount = new Set(matches.filter(Boolean)).size;
  const assignmentId = target.kind === 'confirm' ? target.entry.id : original?.assignmentId;

  async function save() {
    if (correcting && !reason.trim()) return;
    const ok = await send(
      correcting
        ? {
            type: 'correct',
            id: target.entry.id,
            reason: reason.trim(),
            replacement: { source: source.trim(), row: { ...rows[0], assignmentId, reason: reason.trim() } },
          }
        : {
            type: 'save',
            planned,
            source: source.trim(),
            replaceId: replacing,
            rows: rows.map((row, i) => ({
              ...row,
              assignmentId: assignmentId ?? (linkPlans ? matches[i] : undefined),
              reason: reason.trim() || undefined,
            })),
          },
    );
    if (ok) close();
    else setError('Could not save. Check the message above and try again.');
  }

  return (
    <Modal title={title} onClose={() => !busy && close()} presentation="sheet" wide>
      <form
        className="crew-editor"
        onSubmit={(e) => {
          e.preventDefault();
          if (lines.length && !problem && !busy) void save();
        }}
      >
        <div className="crew-fields">
          <Field label={series ? 'From' : 'Work date'}>
            <input
              required
              type="date"
              max={planned ? undefined : today}
              value={day}
              disabled={!!assignmentId}
              onChange={(e) => {
                const next = e.target.value;
                if (!range || until < next) setUntil(next);
                setDay(next);
              }}
            />
          </Field>
          {series && (
            <Field label="Through">
              <input type="date" required min={day} value={until} onChange={(e) => setUntil(e.target.value)} />
            </Field>
          )}
        </div>
        {range && (
          <div>
            <div className="crew-actions">
              {week.map((d) => (
                <Button
                  type="button"
                  size="sm"
                  key={d}
                  aria-pressed={days.includes(d)}
                  variant={days.includes(d) ? 'default' : 'outline'}
                  onClick={() => setDays(days.includes(d) ? days.filter((n) => n !== d) : [...days, d])}
                >
                  {shortDays[d]}
                </Button>
              ))}
            </div>
            <p className="crew-note">
              {plural(dates.length, 'day')} ·{' '}
              {dates
                .slice(0, 7)
                .map((d) => shortDays[dayIndex(d)] + ' ' + d.slice(5))
                .join(', ')}
              {dates.length > 7 && '…'}
            </p>
          </div>
        )}
        <div className="crew-fields">
          <JobSelect
            jobs={jobs}
            shop={shop}
            value={defaults.jobId}
            onChange={(jobId) => apply({ jobId, site: address(jobId) })}
          />
          <Field label="Work site">
            <input
              maxLength={300}
              placeholder="Shop or street address"
              value={defaults.site}
              onChange={(e) => apply({ site: e.target.value })}
            />
          </Field>
        </div>
        <div>
          <div className="crew-fields">
            <Field label={planned ? 'Hours (optional)' : 'Hours worked'}>
              <input
                disabled={timed}
                placeholder="8 or 7:30"
                value={timed ? '' : defaults.hours}
                onChange={(e) => apply({ hours: e.target.value })}
              />
            </Field>
            <Field label="Start">
              <input type="time" value={defaults.start} onChange={(e) => apply({ start: e.target.value })} />
            </Field>
            <Field label="End">
              <input type="time" value={defaults.end} onChange={(e) => apply({ end: e.target.value })} />
            </Field>
            <Field label="Break (min)">
              <input
                type="number"
                disabled={!timed}
                min={0}
                max={1439}
                value={defaults.breakMinutes}
                onChange={(e) => apply({ breakMinutes: Number(e.target.value) })}
              />
            </Field>
          </div>
          {defaults.end && defaults.end !== '00:00' && defaults.end < defaults.start && defaults.breakMinutes > 0 && (
            <Field label="Deduct break">
              <select
                value={breakDay ?? defaultBreakDay(defaults.start, defaults.end)}
                onChange={(e) => setBreakDay(e.target.value === 'after' ? 'after' : 'before')}
              >
                <option value="before">Before midnight</option>
                <option value="after">After midnight</option>
              </select>
            </Field>
          )}
          <p className="crew-note">
            {timed
              ? defaults.end && defaults.end < defaults.start
                ? 'Overnight shifts split at midnight. Check the break date before saving.'
                : 'Start and end times determine hours. Clear both for duration only.'
              : 'Use decimal hours or hours and minutes, such as 7.5 or 7:30. Times are optional.'}
          </p>
        </div>
        {target.kind === 'new' && (
          <fieldset>
            <legend className="field-label">Employees · {selected.size} selected</legend>
            <div className="crew-actions mt-2">
              {[...workers].map(([id, name]) => (
                <Button
                  key={id}
                  type="button"
                  size="sm"
                  variant={selected.has(id) ? 'default' : 'outline'}
                  aria-pressed={selected.has(id)}
                  onClick={() =>
                    setLines(
                      selected.has(id)
                        ? lines.filter((l) => l.personId !== id)
                        : [...lines, { ...defaults, personId: id }],
                    )
                  }
                >
                  {name}
                </Button>
              ))}
              {!workers.size && <p className="crew-note">Mark a person as an employee in Contacts first.</p>}
            </div>
          </fieldset>
        )}
        {lines.length > 0 && (
          <div className="crew-stack">
            <h3 className="text-sm font-semibold">Review {planned ? 'assignments' : 'hours'}</h3>
            {lines.map((line, i) => (
              <div key={i} className="crew-entry">
                <div className="crew-actions">
                  <strong className="mr-auto">{workers.get(line.personId) ?? line.personId}</strong>
                  {!replacing && !timed && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setLines([...lines, { ...line, jobId: '', site: '', hours: '' }])}
                    >
                      <Plus />
                      Add site
                    </Button>
                  )}
                  {(!original || lines.length > 1) && (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove row"
                      onClick={() => setLines(lines.filter((_, n) => n !== i))}
                    >
                      <X />
                    </Button>
                  )}
                </div>
                <div className="crew-fields">
                  <JobSelect
                    jobs={jobs}
                    shop={shop}
                    value={line.jobId}
                    onChange={(jobId) => patch(i, { jobId, site: address(jobId) })}
                  />
                  <Field label="Site">
                    <input
                      required
                      maxLength={300}
                      value={line.site}
                      onChange={(e) => patch(i, { site: e.target.value })}
                    />
                  </Field>
                  {!timed && (
                    <Field label={'Hours · ' + hoursLabel(parseHours(line.hours))}>
                      <input
                        value={line.hours}
                        required={!planned}
                        onChange={(e) => patch(i, { hours: e.target.value })}
                      />
                    </Field>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <Field label={planned ? 'Assignment note' : 'Report source or note'}>
          <input
            maxLength={500}
            placeholder={planned ? 'Meet at the shop' : 'Crew report or reference'}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
        </Field>
        {!!matchCount && (
          <label className="crew-actions">
            <input type="checkbox" checked={linkPlans} onChange={(e) => setLinkPlans(e.target.checked)} />
            Confirm {plural(matchCount, 'matching assignment')} with this report
          </label>
        )}
        {validation.longDay && (
          <p className="crew-warning">More than 12 hours in one day. Check the total before saving.</p>
        )}
        {(!!warning || correcting) && (
          <>
            {validation.duplicate && <p className="crew-warning">Possible duplicate hours. Verify both reports.</p>}
            {validation.conflicts.length > 0 && (
              <p className="crew-warning">
                Potential double booking ·{' '}
                {validation.conflicts
                  .slice(0, 5)
                  .map((row) => workers.get(row.personId) + ' on ' + fmtDate(row.day))
                  .join(', ')}
              </p>
            )}
            <Field label={correcting ? 'Reason for correction' : 'Reason to keep both'}>
              <input
                required
                pattern=".*\S.*"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          </>
        )}
        <div className="crew-footer">
          {(problem || error) && (
            <p role="alert" className="text-sm text-destructive">
              {problem || error}
            </p>
          )}
          <div className="crew-actions">
            <strong className="mr-auto">
              {plural(rows.length, 'row')}
              {!problem && ' · ' + hoursLabel(previewMinutes)}
            </strong>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || !lines.length || !!problem || ((!!warning || correcting) && !reason.trim())}
            >
              {correcting ? 'Save and resubmit' : planned ? 'Save schedule' : 'Save draft'}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
