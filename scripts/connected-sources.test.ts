import assert from 'node:assert/strict';
import { seed } from '../src/seed';
import {
  bankRows,
  collectionRows,
  financialRows,
  procurementRows,
  registerPages,
} from '../src/connected-projections';

const purchase = {
  id: 'x',
  pending: false,
  currency: 'USD',
  amount: '45.01',
  date: '2026-10-15',
  description: 'Supplies',
  merchant: 'Shop',
};
const pending = { ...purchase, id: 'y', pending: true };
const page = { access: 'owner', items: [purchase], next: 'cursor' };
const all = await registerPages(async (cursor) => (cursor ? { ...page, items: [pending], next: null } : page));
assert.equal(all.rows.length, 2);
assert.equal(bankRows(all.rows, null).jobLinks, false);
const linked = bankRows(all.rows, { x: { job: 'j' }, y: { job: 'j' } });
assert.deepEqual(
  linked.rows.map((r) => r.jobIds),
  [['j'], []],
);
assert.deepEqual(
  linked.rows.map((r) => r.status),
  ['Posted', 'Pending'],
);
assert.equal(linked.rows[0].amount, 45.01);
assert.deepEqual(bankRows(all.rows, {}).rows[0].jobIds, []);
await assert.rejects(registerPages(async () => page));
await assert.rejects(registerPages(async (c) => (c ? { ...page, access: 'reader', next: null } : page)));
await assert.rejects(registerPages(async (c) => (c ? { ...page, next: null } : page)));
await assert.rejects(registerPages(async (c) => (c ? { ...page, items: [{}], next: null } : page)));
const custom = collectionRows(['Job', 'Description'], [{ id: 'a', values: ['J', 'Desk'] }]);
assert.equal(custom[0].detail, 'Description: Desk');
assert.deepEqual(custom[0].jobIds, []);
assert.throws(() => collectionRows(['Tag'], [{ id: 'b', values: [] }]));
assert.equal(
  procurementRows([{ id: 'one', title: 'Sink', orderStatus: 'Ordered', jobId: 'j', supplierName: 'Store' }])[0]
    .vendor,
  'Store',
);
assert.throws(() => procurementRows([{}, { id: 'bad' }]));
const db = seed();
db.bills = [
  {
    id: 'b',
    number: '1',
    title: 'Test',
    status: 'Open',
    vendorId: 'vendor',
    vendorRef: '',
    jobId: 'j',
    lines: [{ amount: 60, id: '1', costCodeId: 'x', description: 'Work' }],
    date: '2026-10-01',
    due: '2026-10-02',
    notes: 'private',
    attachments: [],
    created: '',
    updated: '',
  },
];
db.bills.push({ ...db.bills[0], id: 'd', status: 'Draft' });
db.payments = [];
const bills = financialRows('bills', db, '2026-10-03');
assert.equal(bills.length, 1);
assert.equal(bills[0].status, 'Overdue');
assert.equal(bills[0].amount, 60);
assert.ok(!JSON.stringify(bills).includes('private'));
console.log('PASS banking pagination, coding visibility, projections and balances');
