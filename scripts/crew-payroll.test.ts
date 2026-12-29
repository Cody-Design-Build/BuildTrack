import assert from 'node:assert/strict';
import { allocate, dayStatus, gross, rateOn, worksheet, workweek } from '../src/plugins/crew/payrollRules';
import type { Entry, Payment, Batch } from '../src/plugins/crew/types';

const personId = 'avery';
const day = '2026-12-07';
const oak: Entry = {
  id: 'oak',
  personId,
  day,
  site: 'Oak',
  jobId: 'o',
  status: 'approved',
  minutes: 300,
  source: 'Report',
  actor: 'pm',
  updated: day,
};
const pine: Entry = { ...oak, id: 'pine', jobId: 'p', site: '=Pine', minutes: 180 };
const rates = [
  { personId, day: '2026-12-09', cents: 3300 },
  { personId, day, cents: 3000 },
];
assert.equal(rateOn(rates, oak), 3000);
assert.equal(rateOn(rates, { personId, day: '2026-12-09' }), 3300);
assert.equal(rateOn(rates, { personId, day: '2026-12-06' }), undefined);
assert.equal(rateOn(rates, { personId: 'other', day }), undefined);
assert.equal(workweek('2026-12-13', 1), day);
assert.equal(workweek(day, 0), '2026-12-06');

const pay = { worker: 'Avery', employeeId: 'g1', cents: 3000 };
const regular = allocate(oak, pay, { overtime: 0, double: 0 });
const mixed = allocate(pine, pay, { overtime: 60, double: 30 });
assert.deepEqual(
  mixed.map((a) => a.minutes),
  [90, 60, 30],
);
assert.equal(gross([...regular, ...mixed]), 27000);
assert.deepEqual(allocate(pine, pay, { overtime: 181, double: 0 }), []);
assert.deepEqual(allocate(pine, pay, { overtime: -1, double: 0 }), []);
assert.deepEqual(allocate(pine, pay, { overtime: 0.1, double: 0 }), []);
const batch: Batch = {
  id: 'test',
  start: day,
  end: day,
  schedule: 'Weekly',
  payday: day,
  allocations: [...regular, ...mixed],
};
const csv = worksheet(batch);
assert.deepEqual(worksheet(batch), csv);
assert(csv.some((row) => row.includes("'=Pine")));
assert(csv.some((row) => row.includes('g1') && row.includes('overtime')));
const small = [1, 2, 3].map((n) => ({ ...regular[0], minutes: 1, cents: 1000, entryId: String(n) }));
const [header, ...rows] = worksheet({ ...batch, allocations: small });
const sum = (column: string) =>
  rows.reduce((acc, row) => acc + Math.round(Number(row[header.indexOf(column)]) * 100), 0);
assert.equal(sum('Hours'), 5);
assert.equal(sum('Estimated gross'), 50);

const payments: Payment[] = [];
const state = { entries: [oak, pine], payments, batches: [batch] };
assert.equal(dayStatus(state, personId, day), 'Unpaid');
const receipt = {
  batchId: 'test',
  entryId: 'oak',
  minutes: 300,
  amount: 15000,
  day,
  reference: 'verified',
  run: 'R',
  id: '1',
};
payments.push(receipt);
assert.equal(dayStatus(state, personId, day), 'Partially paid');
payments.push({ ...receipt, entryId: 'pine', minutes: 180, amount: 12000, id: '2' });
assert.equal(dayStatus(state, personId, day), 'Paid');
assert.equal(
  dayStatus({ ...state, entries: [...state.entries, { ...pine, id: 'late', status: 'submitted' }] }, personId, day),
  'Needs review',
);
assert.equal(
  dayStatus({ ...state, payments: [receipt, { ...payments[1], amount: 100 }] }, personId, day),
  'Needs review',
);
payments.push({ ...payments[1], id: '3', reversalOf: '2' });
assert.equal(dayStatus(state, personId, day), 'Needs review');
payments.push({ ...payments[1], id: '4', reference: 'corrected' });
assert.equal(dayStatus(state, personId, day), 'Paid');
console.log('✓ crew payroll rates, premium splits, frozen CSV, totals, paid days and reversals');
