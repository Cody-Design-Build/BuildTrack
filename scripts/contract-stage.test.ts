import assert from 'node:assert/strict';
import { cancellationDeadline, suggestSchedule } from '../src/core/money-in/contract';
import { seed } from '../src/seed';
import { scheduleOf } from '../src/core/money-in/schedule';
import { createBudget, cloneBudget } from '../src/core/money-in/budgets';
import { includesAcceptance } from '../src/core/documents/budget';
assert.equal(cancellationDeadline('2026-12-23', 3), '2026-12-28');
assert.equal(cancellationDeadline('2026-12-31', 5), '2027-01-07');
assert.equal(cancellationDeadline('2026-11-24', 7), '2026-12-03');
assert.equal(cancellationDeadline('2026-02-30', 3), '');
const db = seed();
for (const kind of ['Change Order', 'Proposal'] as const) {
  const b = db.budgets.find((x) => x.kind === kind)!;
  const created = createBudget(db, b.jobId, kind, b.partyId).budgets.at(-1)!;
  assert(!includesAcceptance(created));
  const copy = cloneBudget(db, b.id).budgets.at(-1)!;
  assert(!includesAcceptance(copy));
}
const b = db.budgets.find((x) => x.kind === 'Proposal')!;
const plan = suggestSchedule(db, b, 'progress');
assert(plan.length);
assert.equal(scheduleOf(db, b, plan).why, '');
assert.equal(suggestSchedule(db, b, 'completion').length, 1);
console.log('PASS unsigned revisions, progress billing and cancellation dates');
import { PLUGIN_BASES } from '../src/plugins/bases';
import { dataSources } from '../src/core/documents/data';
import { prepareContract } from '../src/plugins/documents/prepareContract';
import { partsOf } from '../src/plugins/documents/packages';
import type { DocumentsDb } from '../src/plugins/documents/types';
const ctx = {
  kinds: PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []),
  sources: dataSources(PLUGIN_BASES),
  files: [],
};
const sent = seed() as DocumentsDb;
const original = sent.budgets.find((x) => x.id === 'bud-j2')!;
original.status = 'Sent';
const before = JSON.stringify(original);
const result = prepareContract(sent, ctx, original.id);
assert.notEqual(result.id, original.id);
assert.equal(JSON.stringify(result.db.budgets.find((x) => x.id === original.id)), before);
assert.equal(result.db.budgets.find((x) => x.id === result.id)?.status, 'Draft');
const again = prepareContract(result.db, ctx, result.id);
assert.equal(partsOf(again.db, result.pkgId).length, 2);
