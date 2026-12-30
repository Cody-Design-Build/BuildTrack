import { addDays } from '../../model';
import type { Entry, Shift } from './types';

export const isReport = (e: Entry) => ['draft', 'submitted', 'approved'].includes(e.status);
export const dayIndex = (day: string) => new Date(day + 'T12:00').getDay();
export const weekStart = (day: string) => addDays(day, -((dayIndex(day) + 6) % 7));
export const hoursLabel = (n: number) => (n % 60 ? Math.floor(n / 60) + 'h ' + (n % 60) + 'm' : n / 60 + 'h');
export const durationText = (n: number) => (n % 60 ? clockText(n) : String(n / 60));
export const clockText = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');

export function boardDates(start: string, end: string, weekdays: number[] = [0, 1, 2, 3, 4, 5, 6]) {
  const dates: string[] = [];
  for (let day = start; day && day <= end && dates.length <= 500 && weekdays.length; day = addDays(day, 1)) {
    if (weekdays.includes(dayIndex(day))) dates.push(day);
  }
  return dates;
}

export function parseHours(value: string) {
  const input = value.trim();
  const time = /^(\d{1,2}):([0-5]\d)$/.exec(input);
  const minutes = time
    ? Number(time[1]) * 60 + Number(time[2])
    : /^\d*\.?\d+$/.test(input)
      ? Math.round(Number(input) * 60)
      : 0;
  return minutes <= 1440 ? minutes : 0;
}

export type InputRow = Pick<Shift, 'personId' | 'site' | 'jobId'> & {
  hours: string;
  start: string;
  end: string;
  breakMinutes: number;
};

function timeOfDay(time: string) {
  const [h, m] = time.split(':');
  return Number(h) * 60 + Number(m);
}

export type BreakDay = 'before' | 'after';
export function defaultBreakDay(start: string, end: string): BreakDay {
  return timeOfDay(end) > 1440 - timeOfDay(start) ? 'after' : 'before';
}
export function buildRows(lines: InputRow[], dates: string[], breakDay?: BreakDay): Shift[] {
  return dates.flatMap((day) =>
    lines.flatMap(({ personId, site, jobId, hours, start, end, breakMinutes }): Shift[] => {
      const row = { personId, day, site: site.trim(), jobId };
      if (!start && !end) return [{ ...row, minutes: parseHours(hours) }];
      const from = timeOfDay(start);
      const to = timeOfDay(end);
      const overnight = to < from;
      const after = overnight && to && (breakDay ?? defaultBreakDay(start, end)) === 'after' ? breakMinutes : 0;
      const before = breakMinutes - after;
      const first = { ...row, minutes: (overnight ? 1440 : to) - from - before, start: from, breakMinutes: before };
      return overnight && to
        ? [first, { ...row, day: addDays(day, 1), minutes: to - after, start: 0, breakMinutes: after }]
        : [first];
    }),
  );
}

function overlaps(a: Shift, b: Shift) {
  if (a.start === undefined || b.start === undefined) return false;
  return a.start < b.start + b.minutes + (b.breakMinutes ?? 0) && b.start < a.start + a.minutes + (a.breakMinutes ?? 0);
}

export function checkShifts(rows: Shift[], existing: Shift[], planned: boolean) {
  const conflicts: Shift[] = [];
  let duplicate = false;
  let longDay = false;
  let error = '';
  const seen = [...existing];
  for (const row of rows) {
    if (!row.site) error = 'Enter a site for each row.';
    if (
      !Number.isInteger(row.minutes) ||
      (row.minutes === 0 && (!planned || row.start !== undefined)) ||
      row.minutes < 0 ||
      row.minutes > 1440 ||
      (row.breakMinutes ?? 0) < 0
    ) {
      error = 'Enter valid hours or both times. Breaks must be shorter than the shift.';
    }
    if (error) break;
    const same = seen.filter((e) => e.personId === row.personId && e.day === row.day);
    const total = same.reduce((n, e) => n + e.minutes, row.minutes);
    if (planned) {
      if (same.some((e) => overlaps(e, row) || e.start === undefined || row.start === undefined)) conflicts.push(row);
    } else {
      if (total > 1440) error = 'An employee cannot work more than 24 hours in one day.';
      if (same.some((e) => overlaps(e, row))) error = 'Reported times overlap for the same employee.';
      if (
        same.some(
          (e) => e.jobId === row.jobId && e.site === row.site && e.minutes === row.minutes && e.start === row.start,
        )
      )
        duplicate = true;
      if (total > 720) longDay = true;
    }
    seen.push(row);
    if (error) break;
  }
  return { error, conflicts, duplicate, longDay };
}

export function matchingAssignments(rows: Shift[], entries: Entry[]) {
  const used = new Set(entries.filter(isReport).map((e) => e.assignmentId));
  const open = entries.filter((e) => e.status === 'planned' && !used.has(e.id));
  return rows.map((row) => {
    const same = open.filter(
      (plan) =>
        plan.personId === row.personId &&
        plan.day === row.day &&
        plan.jobId === row.jobId &&
        plan.site === row.site &&
        (row.start === undefined || plan.start === undefined || row.start === plan.start),
    );
    return same.length === 1 ? same[0].id : undefined;
  });
}

/** Copy plans only, leaving every occupied target day alone. */
export function copyWeek(entries: Entry[], start: string, employees: string[], jobId?: string): Shift[] {
  const from = addDays(start, -7);
  const occupied = new Set(
    entries.filter((e) => e.status !== 'cancelled').map((e) => JSON.stringify([e.personId, e.day])),
  );
  return entries
    .filter(
      (e) =>
        e.status === 'planned' &&
        e.day >= from &&
        e.day < start &&
        employees.includes(e.personId) &&
        (jobId === undefined || jobId === e.jobId) &&
        !occupied.has(JSON.stringify([e.personId, addDays(e.day, 7)])),
    )
    .map(({ personId, day, minutes, site, jobId, start, breakMinutes }) => ({
      personId,
      day: addDays(day, 7),
      minutes,
      site,
      jobId,
      start,
      breakMinutes,
    }));
}
