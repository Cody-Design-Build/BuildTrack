// Unit tests for multiplayer-safe record-level undo/redo patches (src/core/undo.ts).
import { applyDbPatch, diffDbPatch } from '../src/core/undo';

let passed = 0;
let failed = 0;

function check(cond: boolean, name: string) {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failed += 1;
    console.error(`✗ ${name}`);
  }
}

interface MiniDb {
  companyName: string;
  scheduleEntries: { id: string; name: string; start: string; end: string }[];
  bills: { id: string; vendor: string; amount: number }[];
}

const e1 = { id: 'k1', name: 'Demo', start: '2026-11-01', end: '2026-11-03' };
const e2 = { id: 'k2', name: 'Framing', start: '2026-11-04', end: '2026-11-10' };
const b1 = { id: 'b1', vendor: 'Lumber Co', amount: 1200 };

const base: MiniDb = {
  companyName: 'Acme',
  scheduleEntries: [e1, e2],
  bills: [b1],
};

// 1. No-op update produces null patch
check(diffDbPatch(base, base) === null, 'identical reference returns null patch');
check(
  diffDbPatch(base, { ...base, scheduleEntries: [e1, e2] }) === null,
  'new array with identical item references returns null patch',
);

// 2. Updating a record preserves teammate concurrent edits on undo & redo
{
  const e2Moved = { ...e2, start: '2026-11-06', end: '2026-11-12' };
  const afterLocalMove: MiniDb = { ...base, scheduleEntries: [e1, e2Moved] };
  const patch = diffDbPatch(base, afterLocalMove, 'Moved Framing');
  check(patch !== null && patch.collections.length === 1 && patch.collections[0].changes.length === 1, 'diffDbPatch captures only changed record');

  // Teammate concurrently adds bill b2 and edits e1 remotely
  const e1Remote = { ...e1, name: 'Demolition (updated by teammate)' };
  const b2Remote = { id: 'b2', vendor: 'Drywall Pro', amount: 3500 };
  const withRemoteEdits: MiniDb = {
    ...afterLocalMove,
    scheduleEntries: [e1Remote, e2Moved],
    bills: [b1, b2Remote],
  };

  const undone = applyDbPatch(withRemoteEdits, patch!, 'undo');
  check(
    undone.scheduleEntries.find((e) => e.id === 'k2')?.start === '2026-11-04',
    'undo restores locally moved schedule entry',
  );
  check(
    undone.scheduleEntries.find((e) => e.id === 'k1') === e1Remote &&
      undone.bills === withRemoteEdits.bills &&
      undone.bills.length === 2,
    'undo preserves teammate remote edits on other records and untouched collections by reference',
  );

  const redone = applyDbPatch(undone, patch!, 'redo');
  check(
    redone.scheduleEntries.find((e) => e.id === 'k2')?.start === '2026-11-06' &&
      redone.scheduleEntries.find((e) => e.id === 'k1') === e1Remote &&
      redone.bills.length === 2,
    'redo reapplies local move while preserving teammate remote edits',
  );
}

// 3. Delete & add round-trip restores deleted entry at original position
{
  const afterDelete: MiniDb = { ...base, scheduleEntries: [e2] };
  const delPatch = diffDbPatch(base, afterDelete, 'Deleted Demo');
  const restored = applyDbPatch(afterDelete, delPatch!, 'undo');
  check(
    restored.scheduleEntries.length === 2 && restored.scheduleEntries[0] === e1 && restored.scheduleEntries[1] === e2,
    'undo of delete restores record at original index',
  );
  const reDeleted = applyDbPatch(restored, delPatch!, 'redo');
  check(
    reDeleted.scheduleEntries.length === 1 && reDeleted.scheduleEntries[0] === e2,
    'redo of delete removes record again',
  );

  const e3 = { id: 'k3', name: 'Drywall', start: '2026-11-11', end: '2026-11-14' };
  const afterAdd: MiniDb = { ...base, scheduleEntries: [e1, e2, e3] };
  const addPatch = diffDbPatch(base, afterAdd, 'Added Drywall');
  const afterUndoAdd = applyDbPatch(afterAdd, addPatch!, 'undo');
  check(
    afterUndoAdd.scheduleEntries.length === 2 && !afterUndoAdd.scheduleEntries.some((e) => e.id === 'k3'),
    'undo of add removes newly added record',
  );
  const afterRedoAdd = applyDbPatch(afterUndoAdd, addPatch!, 'redo');
  check(
    afterRedoAdd.scheduleEntries.length === 3 && afterRedoAdd.scheduleEntries[2] === e3,
    'redo of add restores record',
  );
}

// 4. Scalar top-level field undo/redo
{
  const renamed: MiniDb = { ...base, companyName: 'Example Builders' };
  const patch = diffDbPatch(base, renamed, 'Renamed company');
  const undone = applyDbPatch(renamed, patch!, 'undo');
  const redone = applyDbPatch(undone, patch!, 'redo');
  check(undone.companyName === 'Acme' && redone.companyName === 'Example Builders', 'scalar field undo and redo work cleanly');
}

{
  const patch = diffDbPatch({ packageParts: [e1, e2] }, { packageParts: [e2, e1] });
  const edited = { ...e1, name: 'Updated' };
  const concurrent = { ...e2, id: 'new' };
  const undone = applyDbPatch({ packageParts: [e2, concurrent, edited] }, patch!, 'undo');
  const redone = applyDbPatch(undone, patch!, 'redo');
  check(undone.packageParts[0] === edited && undone.packageParts[1] === concurrent &&
    redone.packageParts[2] === edited, 'packet reordering preserves concurrent additions and edits');
}

console.log(`\nUndo patch tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
