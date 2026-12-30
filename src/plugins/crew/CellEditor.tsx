import { useState } from 'react';
import { Field, Modal } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { fmtDate } from '../../model';
import type { Job } from '../../data';
import { checkShifts, hoursLabel, isReport, parseHours } from './boardRules';
import type { CrewProps, Shift } from './types';

export type Cell = { day: string; personId: string };
type Props = Pick<CrewProps, 'state' | 'send' | 'busy'> & {
  cells: Cell[];
  jobs: Job[];
  shop: boolean;
  jobId?: string;
  planned: boolean;
  today: string;
  nameOf: (id: string) => string;
  close: () => void;
  saved: (planned: boolean) => void;
};
export function CellEditor({
  cells,
  jobs,
  shop,
  jobId,
  planned,
  today,
  nameOf,
  state,
  send,
  busy,
  close,
  saved,
}: Props) {
  const [revision] = useState(state.revision);
  const future = cells.some((c) => c.day > today);
  const [plan, setPlan] = useState(planned || future);
  const [job, setJob] = useState(jobId === undefined ? '' : jobId || '@site');
  const [site, setSite] = useState('');
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const chosen = jobs.find((j) => j.id === job);
  const location = chosen?.address || chosen?.name || (job === '@site' && shop ? site.trim() : '');
  const minutes = parseHours(hours);
  const rows: Shift[] = cells.map((c) => ({ ...c, jobId: chosen?.id ?? '', site: location, minutes }));
  const check = checkShifts(
    rows,
    state.entries.filter((e) => (plan ? e.status === 'planned' : isReport(e))),
    plan,
  );
  const issue =
    revision !== state.revision
      ? 'Crew changed. Reopen the selection.'
      : check.duplicate
        ? 'These hours are already recorded.'
        : check.conflicts.length
          ? 'Already scheduled. Use Schedule crew to review overlapping shifts.'
          : check.error;
  const ready = location && (!hours.trim() ? plan : minutes > 0) && !issue && !busy;
  async function save() {
    if (!ready) return;
    const source = note.trim();
    if (await send(plan ? { type: 'save', planned: true, rows, source } : { type: 'report', rows, source }))
      saved(plan);
  }
  return (
    <Modal
      title={
        cells.length === 1
          ? nameOf(cells[0].personId) + ' · ' + fmtDate(cells[0].day)
          : cells.length + ' selected shifts'
      }
      onClose={() => !busy && close()}
    >
      <form
        className="crew-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {cells.length > 1 && (
          <div className="crew-selection">
            {cells.map((c) => (
              <div key={JSON.stringify(c)}>
                {nameOf(c.personId)} · {fmtDate(c.day)}
              </div>
            ))}
          </div>
        )}
        <div className="crew-options">
          <button type="button" aria-pressed={!plan} disabled={future} onClick={() => setPlan(false)}>
            Worked
          </button>
          <button type="button" aria-pressed={plan} onClick={() => setPlan(true)}>
            Scheduled
          </button>
        </div>
        <Field label="Location">
          <select autoFocus value={job} disabled={jobId !== undefined} onChange={(e) => setJob(e.target.value)}>
            <option value="">Choose a job or site</option>
            {shop && <option value="@site">Office or other site</option>}
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </Field>
        {job === '@site' && (
          <Field label="Site">
            <input
              placeholder="Office, shop or address"
              maxLength={300}
              value={site}
              onChange={(e) => setSite(e.target.value)}
            />
          </Field>
        )}
        <Field label={plan ? 'Hours (optional)' : 'Hours worked'}>
          <input inputMode="decimal" placeholder="8 or 7:30" value={hours} onChange={(e) => setHours(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p role="status" className="crew-note">
          {location && (hours || plan) && issue
            ? issue
            : check.longDay
              ? 'Check totals over 12 hours.'
              : future
                ? 'Future shifts can only be scheduled.'
                : plan
                  ? 'Scheduled hours do not count as worked.'
                  : 'Worked hours go to review.'}
        </p>
        <div className="crew-actions">
          <span className="mr-auto">{hoursLabel(minutes * cells.length)} total</span>
          <Button type="button" variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {plan ? 'Save schedule' : 'Submit hours'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
