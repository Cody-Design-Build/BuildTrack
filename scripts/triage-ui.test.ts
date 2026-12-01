// Tests the pure, idempotent Desktop triage execution reducer (src/plugins/tasks/triage-exec.ts).
// Run with `node scripts/agent-test.mjs scripts/triage-ui.test.ts`.
import { NOTABLE, seed } from '../src/seed';
import type { LocalTriageItem } from '../src/desktop';
import type { RecordRef } from '../src/core/notes/types';
import { applyTriageItem } from '../src/plugins/tasks/triage-exec';
import type { TasksDb } from '../src/plugins/tasks/types';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as TasksDb;
const hasRef = (refs: RecordRef[], collection: string, id: string) =>
  refs.some((r) => r.collection === collection && r.id === id);

function makeItem(overrides: Partial<LocalTriageItem> & Pick<LocalTriageItem, 'kind'>): LocalTriageItem {
  return {
    id: 'tri-test-1',
    status: 'pending',
    proposedBy: 'mail-triage-agent',
    messageId: 'msg-1',
    sourceRef: 'gmail:acct-1:msg-1',
    target: {},
    payload: {},
    rationale: 'Extracted from incoming email',
    bucket: 'action',
    summary: '',
    createdAt: '2026-12-01T09:15:00.000Z',
    resolvedAt: null,
    ...overrides,
  };
}

// ── log_note: roll-up, metadata, overrides, and double-click idempotency ────────────────────
{
  const db = seedDb();
  const notesBefore = db.notes.length;
  const item = makeItem({
    id: 'tri-note-1',
    kind: 'log_note',
    sourceRef: 'gmail:acct-1:msg-flashing-1',
    target: { projectId: 'p1' },
    payload: {
      body: 'Supplier confirmed window flashing ships Tuesday.',
      date: '2026-11-30',
      label: 'Email from Stoneworks Tile Co.',
    },
  });

  const first = applyTriageItem(db, NOTABLE, item, {
    authorId: 'u1',
    overrides: { body: 'Stoneworks confirmed window flashing ships Tuesday morning.' },
  });
  const saved = first.db.notes.find((n) => n.source?.ref === 'gmail:acct-1:msg-flashing-1');

  check(
    'log_note on a project saves note with overrides, kind=email, byAgent=true, and source.ref',
    first.applied === true &&
      !first.skippedDuplicate &&
      first.db.notes.length === notesBefore + 1 &&
      saved !== undefined &&
      saved.kind === 'email' &&
      saved.byAgent === true &&
      saved.author === 'u1' &&
      saved.date === '2026-11-30' &&
      saved.body === 'Stoneworks confirmed window flashing ships Tuesday morning.' &&
      saved.source?.kind === 'email' &&
      saved.source?.ref === 'gmail:acct-1:msg-flashing-1' &&
      saved.source?.label === 'Email from Stoneworks Tile Co.',
  );

  check(
    'log_note on a project rolls up about refs to project, job, and all linked contacts',
    saved !== undefined &&
      hasRef(saved.about, 'projects', 'p1') &&
      hasRef(saved.about, 'jobs', 'j6') &&
      hasRef(saved.about, 'accounts', 'c2') &&
      hasRef(saved.about, 'people', 'p3') &&
      hasRef(saved.about, 'accounts', 'v1'),
  );

  // Double-click / retry idempotency
  const second = applyTriageItem(first.db, NOTABLE, item, { authorId: 'u1' });
  check(
    'log_note called twice with same sourceRef returns skippedDuplicate=true with zero duplicate notes',
    second.applied === false &&
      second.skippedDuplicate === true &&
      second.db === first.db &&
      second.db.notes.filter((n) => n.source?.ref === 'gmail:acct-1:msg-flashing-1').length === 1,
  );
}

// ── create_task: inherits jobId from project & sets waitingOnParty ──────────────────────────
{
  const db = seedDb();
  const tasksBefore = db.tasks.length;
  const item = makeItem({
    id: 'tri-task-1',
    kind: 'create_task',
    target: { projectId: 'p1' },
    payload: {
      name: 'Follow up on flashing delivery',
      jobId: 'j12', // intentionally mismatched; must inherit p1's jobId (j6)
      partyId: 'v1',
      due: '2026-12-04',
      type: 'Follow-up',
      assignees: ['u1'],
      waitingOnParty: true,
    },
  });

  const res = applyTriageItem(db, NOTABLE, item, {
    authorId: 'u1',
    overrides: { name: 'Confirm flashing delivery time with Stoneworks' },
  });
  const created = res.db.tasks.find((t) => t.name === 'Confirm flashing delivery time with Stoneworks');

  check(
    'create_task linked to a project inherits jobId from project and sets waitingOnParty',
    res.applied === true &&
      res.db.tasks.length === tasksBefore + 1 &&
      created !== undefined &&
      created.projectId === 'p1' &&
      created.jobId === 'j6' &&
      created.partyId === 'v1' &&
      created.due === '2026-12-04' &&
      created.type === 'Follow-up' &&
      created.assignees.join(',') === 'u1' &&
      created.waitingOnParty === true &&
      created.done === false,
  );
}

// ── update_task: updates due date & completion while preserving other fields ────────────────
{
  const db = seedDb();
  const before = db.tasks.find((t) => t.id === 't1')!;
  const item = makeItem({
    id: 'tri-update-1',
    kind: 'update_task',
    payload: {
      taskId: 't1',
      due: '2026-12-18',
      done: true,
    },
  });

  const res = applyTriageItem(db, NOTABLE, item, { authorId: 'u1' });
  const after = res.db.tasks.find((t) => t.id === 't1')!;

  check(
    'update_task updates due date and completion and preserves existing task fields',
    res.applied === true &&
      after.due === '2026-12-18' &&
      after.done === true &&
      after.name === before.name &&
      after.jobId === before.jobId &&
      after.partyId === before.partyId,
  );
}

// ── flag_change_order & other: proposed decision note with idempotency ──────────────────────
{
  const db = seedDb();
  const item = makeItem({
    id: 'tri-co-1',
    kind: 'flag_change_order',
    sourceRef: 'gmail:acct-1:msg-co-1',
    target: { jobId: 'j6', partyId: 'c2' },
    payload: {
      body: 'Client requested upgrading front entry siding to cedar shakes (+$4,200 est).',
      label: 'Email from Harper Household',
    },
  });

  const first = applyTriageItem(db, NOTABLE, item, { authorId: 'u1' });
  const saved = first.db.notes.find((n) => n.source?.ref === 'gmail:acct-1:msg-co-1');

  check(
    'flag_change_order logs a proposed decision note with source.ref and byAgent=true',
    first.applied === true &&
      saved !== undefined &&
      saved.kind === 'decision' &&
      saved.decision?.status === 'proposed' &&
      saved.byAgent === true &&
      saved.source?.ref === 'gmail:acct-1:msg-co-1' &&
      hasRef(saved.about, 'jobs', 'j6') &&
      hasRef(saved.about, 'accounts', 'c2'),
  );

  const second = applyTriageItem(first.db, NOTABLE, item, { authorId: 'u1' });
  check(
    'flag_change_order is idempotent on duplicate source.ref',
    second.applied === false &&
      second.skippedDuplicate === true &&
      second.db === first.db &&
      second.db.notes.filter((n) => n.source?.ref === 'gmail:acct-1:msg-co-1').length === 1,
  );

  const otherItem = makeItem({
    id: 'tri-other-1',
    kind: 'other',
    sourceRef: 'gmail:acct-1:msg-other-1',
    target: { projectId: 'p2' },
    rationale: 'Auditor asked for updated payroll summary before closing review.',
  });
  const otherRes = applyTriageItem(first.db, NOTABLE, otherItem, { authorId: 'u1' });
  const otherNote = otherRes.db.notes.find((n) => n.source?.ref === 'gmail:acct-1:msg-other-1');
  check(
    'other logs a proposed decision note falling back to rationale when body is omitted',
    otherRes.applied === true &&
      otherNote !== undefined &&
      otherNote.kind === 'decision' &&
      otherNote.decision?.status === 'proposed' &&
      otherNote.body.includes('payroll summary'),
  );
}

// ── Desktop-handled kinds leave TasksDb unchanged and return applied=true ───────────────────
{
  const db = seedDb();
  for (const kind of ['link_thread', 'attach_file', 'create_bill'] as const) {
    const res = applyTriageItem(db, NOTABLE, makeItem({ kind }), { authorId: 'u1' });
    check(`${kind} returns applied=true without mutating tasks or notes`, res.applied === true && res.db === db);
  }
}

// ── Invalid payloads return applied=false with a clear reason and leave db unchanged ────────
{
  const db = seedDb();

  const blankNote = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'log_note',
      sourceRef: 'gmail:acct-1:bad-1',
      target: { projectId: 'p1' },
      payload: { body: '   ' },
    }),
    { authorId: 'u1' },
  );
  check(
    'log_note with blank body returns applied=false with reason and leaves db unchanged',
    blankNote.applied === false && !blankNote.skippedDuplicate && Boolean(blankNote.reason) && blankNote.db === db,
  );

  const orphanNote = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'log_note',
      sourceRef: 'gmail:acct-1:bad-2',
      target: {},
      payload: { body: 'No linked record' },
    }),
    { authorId: 'u1' },
  );
  check(
    'log_note with no target record returns applied=false with reason and leaves db unchanged',
    orphanNote.applied === false && Boolean(orphanNote.reason) && orphanNote.db === db,
  );

  const missingProjectTask = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'create_task',
      target: { projectId: 'no-such-project' },
      payload: { name: 'Check permit' },
    }),
    { authorId: 'u1' },
  );
  check(
    'create_task with nonexistent projectId returns applied=false with reason and leaves db unchanged',
    missingProjectTask.applied === false && Boolean(missingProjectTask.reason) && missingProjectTask.db === db,
  );

  const waitingWithoutParty = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'create_task',
      target: { projectId: 'p1' },
      payload: { name: 'Await reply', waitingOnParty: true },
    }),
    { authorId: 'u1' },
  );
  check(
    'create_task with waitingOnParty and no partyId returns applied=false with reason and leaves db unchanged',
    waitingWithoutParty.applied === false && Boolean(waitingWithoutParty.reason) && waitingWithoutParty.db === db,
  );

  const missingTaskUpdate = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'update_task',
      payload: { taskId: 'task-does-not-exist', done: true },
    }),
    { authorId: 'u1' },
  );
  check(
    'update_task with unknown taskId returns applied=false with reason and leaves db unchanged',
    missingTaskUpdate.applied === false && Boolean(missingTaskUpdate.reason) && missingTaskUpdate.db === db,
  );

  const emptyOverrideCo = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'flag_change_order',
      sourceRef: 'gmail:acct-1:bad-co',
      target: { jobId: 'j6' },
      payload: { body: 'Original change order' },
    }),
    { authorId: 'u1', overrides: { body: '   ' } },
  );
  check(
    'flag_change_order with blank body override returns applied=false with reason and leaves db unchanged',
    emptyOverrideCo.applied === false && Boolean(emptyOverrideCo.reason) && emptyOverrideCo.db === db,
  );
}

// ── update_waiting_on: set (native + partyName/what shorthand), clear, and validation ───────
{
  const db = seedDb();
  const targetProject = db.projects.find((p) => p.id === 'p1')!;
  const stoneworks = db.accounts.find((a) => a.id === 'v1')!;

  const setByName = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      id: 'tri-wait-1',
      kind: 'update_waiting_on',
      target: { projectId: 'p1' },
      payload: {
        waitingOn: {
          partyName: stoneworks.name,
          what: 'Revised flashing quote',
          since: '2026-12-01',
        },
      },
      bucket: 'action',
      summary: 'Waiting on Stoneworks quote',
    }),
    { authorId: 'u1' },
  );
  const afterSet = setByName.db.projects.find((p) => p.id === 'p1')!;
  check(
    'update_waiting_on sets project.waitingOn via partyName/what shorthand and updates timestamp',
    setByName.applied === true &&
      afterSet.waitingOn?.side === 'party' &&
      afterSet.waitingOn?.partyId === 'v1' &&
      afterSet.waitingOn?.note === 'Revised flashing quote' &&
      afterSet.waitingOn?.since === '2026-12-01' &&
      afterSet.updated >= targetProject.updated,
  );

  const clearedByFlag = applyTriageItem(
    setByName.db,
    NOTABLE,
    makeItem({
      id: 'tri-wait-2',
      kind: 'update_waiting_on',
      target: { projectId: 'p1' },
      payload: { clear: true },
    }),
    { authorId: 'u1' },
  );
  const afterClearFlag = clearedByFlag.db.projects.find((p) => p.id === 'p1')!;
  check(
    'update_waiting_on clears project.waitingOn when payload.clear === true',
    clearedByFlag.applied === true && afterClearFlag.waitingOn === undefined,
  );

  const setUs = applyTriageItem(
    clearedByFlag.db,
    NOTABLE,
    makeItem({
      id: 'tri-wait-3',
      kind: 'update_waiting_on',
      payload: {
        projectId: 'p1',
        waitingOn: { side: 'us', since: '2026-12-02', note: 'Send signed sub agreement' },
      },
    }),
    { authorId: 'u1' },
  );
  const clearedByNull = applyTriageItem(
    setUs.db,
    NOTABLE,
    makeItem({
      id: 'tri-wait-4',
      kind: 'update_waiting_on',
      target: { projectId: 'p1' },
      payload: { waitingOn: null },
    }),
    { authorId: 'u1' },
  );
  check(
    'update_waiting_on sets side=us and clears when payload.waitingOn === null',
    setUs.applied === true &&
      setUs.db.projects.find((p) => p.id === 'p1')?.waitingOn?.side === 'us' &&
      clearedByNull.applied === true &&
      clearedByNull.db.projects.find((p) => p.id === 'p1')?.waitingOn === undefined,
  );

  const missingProj = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      kind: 'update_waiting_on',
      target: { projectId: 'no-such-project' },
      payload: { clear: true },
    }),
    { authorId: 'u1' },
  );
  check(
    'update_waiting_on with unknown projectId returns applied=false and leaves db unchanged',
    missingProj.applied === false && Boolean(missingProj.reason) && missingProj.db === db,
  );
}

// ── taskId support in log_note and update_task ──────────────────────────────────────────────
{
  const db = seedDb();
  const task = db.tasks.find((t) => t.id === 't1')!;
  const noteOnTask = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      id: 'tri-task-note-1',
      kind: 'log_note',
      sourceRef: 'gmail:acct-1:msg-task-note-1',
      target: { taskId: task.id },
      payload: { body: 'Confirmed site access for task follow-up.' },
    }),
    { authorId: 'u1' },
  );
  const savedTaskNote = noteOnTask.db.notes.find((n) => n.source?.ref === 'gmail:acct-1:msg-task-note-1');
  check(
    'log_note with target.taskId attaches to the task project/job/party cleanly',
    noteOnTask.applied === true &&
      savedTaskNote !== undefined &&
      (task.projectId
        ? hasRef(savedTaskNote.about, 'projects', task.projectId)
        : task.jobId
          ? hasRef(savedTaskNote.about, 'jobs', task.jobId)
          : savedTaskNote.about.length > 0),
  );

  const taskUpdate = applyTriageItem(
    db,
    NOTABLE,
    makeItem({
      id: 'tri-task-upd-2',
      kind: 'update_task',
      target: { taskId: task.id },
      payload: {
        name: 'Updated task name via triage',
        projectId: 'p1',
        due: '2026-12-20',
        done: true,
        partyId: 'v1',
        waitingOnParty: true,
      },
    }),
    { authorId: 'u1' },
  );
  const updatedTask = taskUpdate.db.tasks.find((t) => t.id === task.id)!;
  check(
    'update_task with target.taskId updates name, done, due, projectId, and waitingOnParty',
    taskUpdate.applied === true &&
      updatedTask.name === 'Updated task name via triage' &&
      updatedTask.projectId === 'p1' &&
      updatedTask.due === '2026-12-20' &&
      updatedTask.done === true &&
      updatedTask.waitingOnParty === true,
  );
}

console.log(failed ? `\n${failed} triage UI check(s) failed` : '\nAll triage UI checks passed');
if (failed) process.exit(1);
