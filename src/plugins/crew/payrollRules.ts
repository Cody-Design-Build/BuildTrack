import { addDays } from '../../model';
import type { Allocation, Batch, CrewState, Entry, Payment, Rate } from './types';

export function rateOn(rates: Rate[], { personId, day }: Pick<Entry, 'personId' | 'day'>) {
  let rate: Rate | undefined;
  for (const r of rates) {
    if (r.personId === personId && r.day <= day && (!rate || r.day > rate.day)) rate = r;
  }
  return rate?.cents;
}

export function workweek(day: string, startsOn: number) {
  return addDays(day, -((new Date(day + 'T12:00:00').getDay() + 7 - startsOn) % 7));
}

export type Premium = { overtime: number; double: number };
export function allocate(
  entry: Entry,
  pay: Pick<Allocation, 'worker' | 'employeeId' | 'cents'>,
  premium: Premium,
): Allocation[] {
  const { id, day, personId, jobId, site, minutes } = entry;
  const { overtime, double } = premium;
  const regular = minutes - overtime - double;
  if (![regular, overtime, double].every((m) => Number.isInteger(m) && m >= 0)) return [];
  const parts: Pick<Allocation, 'category' | 'minutes'>[] = [
    { category: 'regular', minutes: regular },
    { category: 'overtime', minutes: overtime },
    { category: 'double', minutes: double },
  ];
  return parts
    .filter((part) => part.minutes)
    .map((part) => ({ ...pay, ...part, personId, jobId, site, day, entryId: id }));
}

const halfRates = { regular: 2, overtime: 3, double: 4 };
export function pricedRows(allocations: Allocation[]) {
  const totals = new Map<string, { minutes: number; units: number }>();
  return allocations.map((a) => {
    const previous = totals.get(a.personId) ?? { minutes: 0, units: 0 };
    const minutes = previous.minutes + a.minutes;
    const units = previous.units + a.minutes * a.cents * halfRates[a.category];
    totals.set(a.personId, { minutes, units });
    const grossCents = Math.round(units / 120) - Math.round(previous.units / 120);
    const hundredths = Math.round((minutes * 100) / 60) - Math.round((previous.minutes * 100) / 60);
    return { ...a, grossCents, hundredths };
  });
}

export function gross(allocations: Allocation[]) {
  return pricedRows(allocations).reduce((sum, row) => sum + row.grossCents, 0);
}

function safeCell(value: string) {
  return /^[\s\u0000-\u001f]*[=+@-]/.test(value) ? "'" + value : value;
}

export function worksheet(batch: Batch) {
  return [
    [
      'Batch',
      'Schedule',
      'Period start',
      'Period end',
      'Payday',
      'Gusto employee ID',
      'Employee',
      'Work date',
      'Job ID',
      'Site',
      'Category',
      'Minutes',
      'Hours',
      'Base USD/hour',
      'Multiplier',
      'Estimated gross',
      'Time entry',
    ],
    ...pricedRows(batch.allocations).map((a) =>
      [
        batch.id,
        batch.schedule,
        batch.start,
        batch.end,
        batch.payday,
        a.employeeId,
        a.worker,
        a.day,
        a.jobId,
        a.site,
        a.category,
        String(a.minutes),
        (a.hundredths / 100).toFixed(2),
        (a.cents / 100).toFixed(2),
        String(halfRates[a.category] / 2),
        (a.grossCents / 100).toFixed(2),
        a.entryId,
      ].map(safeCell),
    ),
  ];
}

export function paidFor(events: Payment[], entryId: string) {
  const payments = events.filter((p) => p.entryId === entryId);
  const reversed = new Set(payments.flatMap((p) => (p.reversalOf ? [p.reversalOf] : [])));
  const active = payments.filter((p) => !p.reversalOf && !reversed.has(p.id));
  const minutes = active.reduce((sum, p) => sum + p.minutes, 0);
  const amount = active.reduce((sum, p) => sum + p.amount, 0);
  return { payments, reversed, minutes, amount };
}

export function dayStatus(state: Pick<CrewState, 'entries' | 'payments' | 'batches'>, personId: string, day: string) {
  let paid = 0;
  let worked = 0;
  const entries = state.entries.filter((e) => e.personId === personId && e.day === day);
  for (const entry of entries) {
    if (entry.status === 'submitted' || entry.status === 'draft') return 'Needs review';
    if (entry.status !== 'approved') continue;
    const { minutes, amount, reversed } = paidFor(state.payments, entry.id);
    if (minutes > entry.minutes || (minutes < entry.minutes && reversed.size)) return 'Needs review';
    if (minutes === entry.minutes) {
      const batch = state.batches.find((b) => !b.void && b.allocations.some((a) => a.entryId === entry.id));
      const expected =
        batch && pricedRows(batch.allocations).reduce((n, a) => n + (a.entryId === entry.id ? a.grossCents : 0), 0);
      if (amount !== expected) return 'Needs review';
    }
    worked += entry.minutes;
    paid += minutes;
  }
  return !paid ? 'Unpaid' : paid === worked ? 'Paid' : 'Partially paid';
}

export function payrollLines(
  state: CrewState,
  pending: Entry[],
  premiums: Record<string, Premium>,
  nameOf: (id: string) => string,
) {
  return pending.map((entry) => {
    const { id, personId } = entry;
    const premium = premiums[id] ?? { overtime: 0, double: 0 };
    const cents = state.snapshots[id];
    const employeeId = state.mappings[personId];
    const parts = allocate(entry, { worker: entry.worker || nameOf(personId), cents, employeeId }, premium);
    let issue = '';
    if (entry.status !== 'approved') issue = 'Needs approval';
    else if (!cents || rateOn(state.rates, entry) !== cents) issue = 'Check rate and reapprove';
    else if (!employeeId) issue = 'Link Gusto employee';
    else if (!parts.length) issue = 'Check premium minutes';
    return { entry, issue, premium, parts: issue ? [] : parts };
  });
}
