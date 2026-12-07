// Tests the pure, idempotent Desktop triage execution reducer (src/plugins/tasks/triage-exec.ts).
// Run with `node scripts/agent-test.mjs scripts/triage-ui.test.ts`.
import { NOTABLE, seed } from '../src/seed';
import {
  COMMON_TRADES,
  GENERIC_EMAIL_DOMAINS,
  buildAccount,
  buildPerson,
  buildTeamMember,
  findContactMatchesForEmail,
  putAccount,
  putPerson,
  putTeamMember,
  whyNotTeamMember,
  withTeamMember,
} from '../src/contacts';
import { meOf } from '../src/model';
import { setSignedInAccount } from '../src/session';
import { putNote } from '../src/core/notes/notes';
import type { LocalMailMessage, LocalMailThread, LocalTriageItem } from '../src/desktop';
import type { RecordRef } from '../src/core/notes/types';
import { applyTriageItem } from '../src/plugins/tasks/triage-exec';
import {
  MAX_HUMAN_NOTE_CHARS,
  buildApprovalOverrides,
  buildDefaultNoteSummary,
  buildHumanNoteInput,
  buildHumanTaskPreset,
  buildSafeEmailHtmlDoc,
  cleanSubjectForProjectName,
  collectThreadExternalParticipants,
  extractAllEmailAddresses,
  extractEmailAddress,
  extractEmailDomain,
  extractProposalLinks,
  formatWaitingOnSummary,
  gmailThreadUrl,
  groupThreadsForQueue,
  initialDraftFor,
  parseAutoLinkTarget,
  resolveAddressDisplay,
  resolveSenderParty,
  resolveThreadParticipants,
  splitAddressHeaderEntries,
  splitNameFromEmail,
} from '../src/plugins/tasks/triage-helpers';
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

// ── Desktop-handled link_thread leaves TasksDb unchanged when no files are attached ─────────
{
  const db = seedDb();
  const res = applyTriageItem(db, NOTABLE, makeItem({ kind: 'link_thread' }), { authorId: 'u1' });
  check('link_thread returns applied=true without mutating tasks or notes', res.applied === true && res.db === db);

  const missingAttach = applyTriageItem(db, NOTABLE, makeItem({ kind: 'attach_file' }), { authorId: 'u1' });
  check(
    'attach_file without uploadedFiles returns applied=false with a clear reason',
    missingAttach.applied === false && Boolean(missingAttach.reason) && missingAttach.db === db,
  );

  const missingBill = applyTriageItem(db, NOTABLE, makeItem({ kind: 'create_bill' }), { authorId: 'u1' });
  check(
    'create_bill without jobId/vendorId returns applied=false with a clear reason',
    missingBill.applied === false && Boolean(missingBill.reason) && missingBill.db === db,
  );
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

// ── groupThreadsForQueue: bucket priority, bundling, messageThreadMap & ignored exclusion ──
{
  const mkThread = (overrides: Partial<LocalMailThread> & Pick<LocalMailThread, 'threadId'>): LocalMailThread => ({
    accountId: 'acct-1',
    subject: 'Default subject',
    lastDate: '2026-12-01T10:00:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: false,
    triageStatus: 'new',
    lastTriagedDate: null,
    ...overrides,
  });

  const threads: LocalMailThread[] = [
    mkThread({ threadId: 'th-dec', subject: 'Cedar siding change order', triageStatus: 'queued', lastDate: '2026-12-01T12:00:00.000Z' }),
    mkThread({ threadId: 'th-act', subject: 'Flashing quote follow-up', triageStatus: 'queued', lastDate: '2026-12-01T11:00:00.000Z' }),
    mkThread({ threadId: 'th-fyi', subject: 'Delivery confirmation', triageStatus: 'queued', lastDate: '2026-12-01T10:30:00.000Z' }),
    mkThread({ threadId: 'th-unm', subject: 'Unknown sender inquiry', triageStatus: 'queued', lastDate: '2026-12-01T09:00:00.000Z' }),
    mkThread({ threadId: 'th-new', subject: 'Fresh untriaged reply', triageStatus: 'new', lastDate: '2026-12-01T08:00:00.000Z' }),
    mkThread({ threadId: 'th-done', subject: 'Already triaged thread', triageStatus: 'triaged', lastDate: '2026-12-01T07:00:00.000Z' }),
    mkThread({ threadId: 'th-ign', subject: 'Newsletter spam', triageStatus: 'ignored', ignored: true, lastDate: '2026-12-01T13:00:00.000Z' }),
  ];

  const pending: LocalTriageItem[] = [
    // Two proposals on th-dec (fyi + decision) -> must bundle into decision bucket
    makeItem({ id: 'p-1', kind: 'log_note', bucket: 'fyi', messageId: 'm-dec-1', target: { threadId: 'th-dec' }, summary: 'Client asks about cedar upgrade' }),
    makeItem({ id: 'p-2', kind: 'flag_change_order', bucket: 'decision', messageId: 'm-dec-1', target: { threadId: 'th-dec' }, summary: 'Cedar siding CO (+$4,200)' }),
    // Proposal without explicit threadId -> resolved via messageThreadMap
    makeItem({ id: 'p-3', kind: 'create_task', bucket: 'action', messageId: 'm-act-1', target: {}, summary: 'Call Stoneworks' }),
    makeItem({ id: 'p-4', kind: 'log_note', bucket: 'fyi', messageId: 'm-fyi-1', target: { threadId: 'th-fyi' }, summary: 'Delivered Tuesday' }),
    makeItem({ id: 'p-5', kind: 'other', bucket: 'unmatched', messageId: 'm-unm-1', target: { threadId: 'th-unm' }, summary: 'No matching job' }),
    // Proposal on ignored thread -> excluded
    makeItem({ id: 'p-6', kind: 'log_note', bucket: 'decision', messageId: 'm-ign-1', target: { threadId: 'th-ign' }, summary: 'Ignored promo' }),
  ];

  const groups = groupThreadsForQueue(threads, pending, { 'm-act-1': 'th-act' });
  check(
    'groupThreadsForQueue orders buckets decision > action > fyi > unmatched > untriaged',
    groups.map((g) => g.key).join(',') === 'decision,action,fyi,unmatched,untriaged',
  );
  check(
    'groupThreadsForQueue bundles multiple proposals per thread and promotes to highest-priority bucket',
    groups[0]?.entries.length === 1 &&
      groups[0].entries[0].threadId === 'th-dec' &&
      groups[0].entries[0].proposals.length === 2,
  );
  check(
    'groupThreadsForQueue resolves missing target.threadId via messageThreadMap and excludes triaged/ignored threads',
    groups[1]?.entries[0]?.threadId === 'th-act' &&
      groups[4]?.entries.length === 1 &&
      groups[4].entries[0].threadId === 'th-new' &&
      !groups.some((g) => g.entries.some((e) => e.threadId === 'th-ign' || e.threadId === 'th-done')),
  );
}

// ── Human quick-connect note/task builders & privacy invariants (zero raw body leakage) ────
{
  const db = seedDb();
  const thread: LocalMailThread = {
    threadId: 'th-priv-1',
    accountId: 'acct-1',
    subject: 'Re: Window flashing schedule',
    lastDate: '2026-12-01T14:20:00.000Z',
    linkedProjectId: 'p1',
    linkedJobId: 'j6',
    ignored: false,
    triageStatus: 'new',
    lastTriagedDate: null,
  };
  const secretRawBody = 'RAW_BODY_SECRET_TOKEN_DO_NOT_LEAK '.repeat(80);
  const msg: LocalMailMessage = {
    messageId: 'm-priv-1',
    sourceRef: 'msg:abcdef1234567890abcdef12',
    threadId: 'th-priv-1',
    accountId: 'acct-1',
    fromAddr: 'Ana Mendes <ana@stoneworkstile.example>',
    toAddrs: ['david@cdb.example'],
    ccAddrs: [],
    date: '2026-12-01T14:20:00.000Z',
    direction: 'inbound',
    snippet: 'Flashing ships Tuesday morning.',
    bodyText: secretRawBody,
    attachments: [],
  };

  const defaultSummary = buildDefaultNoteSummary(thread, [msg]);
  check(
    'buildDefaultNoteSummary stays concise (<= 240 chars) and never leaks raw bodyText',
    defaultSummary.length > 0 &&
      defaultSummary.length <= 240 &&
      !defaultSummary.includes('RAW_BODY_SECRET_TOKEN_DO_NOT_LEAK'),
  );

  const tooLong = buildHumanNoteInput(db, NOTABLE, {
    thread,
    anchorMessage: msg,
    body: 'x'.repeat(MAX_HUMAN_NOTE_CHARS + 1),
    targets: [{ collection: 'projects', recordId: 'p1' }],
    authorId: 'u1',
  });
  check(
    'buildHumanNoteInput rejects raw body dumps exceeding MAX_HUMAN_NOTE_CHARS',
    !tooLong.input && Boolean(tooLong.error),
  );

  const built = buildHumanNoteInput(db, NOTABLE, {
    thread,
    anchorMessage: msg,
    body: 'Ana confirmed flashing ships Tuesday morning.',
    targets: [{ collection: 'projects', recordId: 'p1' }],
    authorId: 'u1',
  });
  const savedDb = built.input ? (putNote(db, NOTABLE, built.input) as TasksDb) : db;
  const savedNote = savedDb.notes.find((n) => n.source?.ref === msg.sourceRef);
  check(
    'buildHumanNoteInput saves human-authored note with deterministic source.ref and byAgent=false',
    Boolean(built.input) &&
      savedNote !== undefined &&
      savedNote.byAgent === false &&
      savedNote.source?.kind === 'email' &&
      savedNote.source?.ref === msg.sourceRef &&
      hasRef(savedNote.about, 'projects', 'p1'),
  );

  const dup = buildHumanNoteInput(savedDb, NOTABLE, {
    thread,
    anchorMessage: msg,
    body: 'Duplicate attempt',
    targets: [{ collection: 'projects', recordId: 'p1' }],
    authorId: 'u1',
  });
  check(
    'buildHumanNoteInput prevents duplicate logging of the same email source.ref',
    !dup.input && Boolean(dup.duplicateNoteId),
  );

  const preset = buildHumanTaskPreset(
    thread,
    [
      { threadId: 'th-priv-1', collection: 'projects', recordId: 'p1', linkedAt: '2026-12-01T14:20:00.000Z' },
      { threadId: 'th-priv-1', collection: 'accounts', recordId: 'v1', linkedAt: '2026-12-01T14:20:00.000Z' },
    ],
    db,
  );
  check(
    'buildHumanTaskPreset strips Re: prefix and fills linked projectId, jobId, and partyId',
    preset.presetName === 'Window flashing schedule' &&
      preset.presetProjectId === 'p1' &&
      preset.presetJobId === 'j6' &&
      preset.presetPartyId === 'v1',
  );
}

// ── Multi-record link_thread extraction & update_waiting_on inline draft override ───────────
{
  const db = seedDb();
  const linkProposal = makeItem({
    id: 'tri-link-multi',
    kind: 'link_thread',
    target: {
      threadId: 'th-multi-1',
      links: [
        { collection: 'jobs', recordId: 'j6' },
        { collection: 'tasks', recordId: 't1' },
      ],
    },
    payload: {
      projectId: 'p1',
      partyId: 'v1',
    },
  });
  const extracted = extractProposalLinks(linkProposal, db);
  check(
    'extractProposalLinks collects multi-record target.links plus link_thread projectId/partyId',
    extracted.threadId === 'th-multi-1' &&
      extracted.recordLinks.some((l) => l.collection === 'jobs' && l.recordId === 'j6') &&
      extracted.recordLinks.some((l) => l.collection === 'tasks' && l.recordId === 't1') &&
      extracted.recordLinks.some((l) => l.collection === 'projects' && l.recordId === 'p1') &&
      extracted.recordLinks.some((l) => l.collection === 'accounts' && l.recordId === 'v1'),
  );

  const waitProposal = makeItem({
    id: 'tri-wait-edit',
    kind: 'update_waiting_on',
    target: { projectId: 'p1' },
    payload: {
      waitingOn: {
        partyId: 'v1',
        what: 'Original quote note',
        since: '2026-12-01',
      },
    },
  });
  const initDraft = initialDraftFor(waitProposal, db);
  const overrides = buildApprovalOverrides(waitProposal, 'Edited quote note by human');
  const applied = applyTriageItem(db, NOTABLE, waitProposal, { authorId: 'u1', overrides });
  const updatedProj = applied.db.projects.find((p) => p.id === 'p1');
  check(
    'update_waiting_on inline draft edit overrides nested payload.waitingOn note cleanly',
    initDraft === 'Original quote note' &&
      applied.applied === true &&
      updatedProj?.waitingOn?.partyId === 'v1' &&
      updatedProj?.waitingOn?.note === 'Edited quote note by human',
  );
}

// ── Sender parsing, CRM party matching & Gmail deep link builder ───────────────────────────
{
  const db = seedDb();
  const samplePerson = db.people.find((p) => Boolean(p.email))!;
  const matched = resolveSenderParty(db, `Display Name <${samplePerson.email.toUpperCase()}>`);
  check(
    'extractEmailAddress, extractEmailDomain, and resolveSenderParty match CRM people case-insensitively',
    extractEmailAddress('Jane <Jane.Doe@Example.COM>') === 'jane.doe@example.com' &&
      extractEmailDomain('Jane <Jane.Doe@Example.COM>') === 'example.com' &&
      matched?.kind === 'person' &&
      matched.id === samplePerson.id,
  );
  check(
    'gmailThreadUrl builds deep link only for Gmail providers with connectedEmail',
    gmailThreadUrl('david@cdb.com', true, '18c9a') === 'https://mail.google.com/mail/?authuser=david%40cdb.com#all/18c9a' &&
      gmailThreadUrl('david@cdb.com', false, '18c9a') === null &&
      gmailThreadUrl(null, true, '18c9a') === null,
  );

  const allAddrs = extractAllEmailAddresses([
    'Dana <dana@cdb.com>',
    'Richard <richard@natoma.example>, "Casey" <casey@steiner.example>',
    'RICHARD@natoma.example',
  ]);
  const participants = collectThreadExternalParticipants(
    db,
    [
      {
        fromAddr: 'Dana <dana@cdb.com>',
        toAddrs: [`${samplePerson.firstName} <${samplePerson.email}>, Richard <richard@natoma.example>`],
        ccAddrs: ['casey@steiner.example'],
      },
    ],
    ['dana@cdb.com'],
  );
  const parsedTarget = parseAutoLinkTarget({ collection: 'jobs', recordId: 'j6' });
  const badTarget = parseAutoLinkTarget({ collection: 'invalid', recordId: 'j6' });
  check(
    'extractAllEmailAddresses, collectThreadExternalParticipants, and parseAutoLinkTarget handle to/cc lists and exclude own email',
    allAddrs.join(',') === 'dana@cdb.com,richard@natoma.example,casey@steiner.example' &&
      participants.length === 3 &&
      participants.every((p) => p.email !== 'dana@cdb.com') &&
      participants[0].displayName === `${samplePerson.firstName} ${samplePerson.lastName}`.trim() &&
      participants[1].displayName === 'Richard' &&
      participants[2].email === 'casey@steiner.example' &&
      parsedTarget?.collection === 'jobs' &&
      parsedTarget.recordId === 'j6' &&
      badTarget === null,
  );
}

// ── resolveThreadParticipants, resolveAddressDisplay & formatWaitingOnSummary ──────────────
{
  const baseDb = seedDb();
  const teamWithEmails = baseDb.team.map((m, idx) =>
    idx === 0
      ? { ...m, email: 'david@cdb.example' }
      : idx === 1
        ? { ...m, email: 'morgan@cdb.example' }
        : m,
  );
  const db: TasksDb = { ...baseDb, team: teamWithEmails };
  const personWithCompany = db.people.find((p) =>
    Boolean(p.email) && db.memberships.some((m) => m.personId === p.id),
  )!;
  const expectedCompany = db.accounts.find((a) =>
    db.memberships.some((m) => m.personId === personWithCompany.id && m.accountId === a.id),
  )!;
  const accountWithEmail = db.accounts.find((a) => Boolean(a.email) && a.id !== expectedCompany.id) ??
    db.accounts.find((a) => Boolean(a.email))!;

  const resolved = resolveThreadParticipants(
    db,
    [
      {
        fromAddr: `David <david@cdb.example>`,
        toAddrs: [
          `Unknown Guest <guest@outside.example>, ${personWithCompany.firstName} <${personWithCompany.email.toUpperCase()}>`,
        ],
        ccAddrs: [
          `Morgan <morgan@cdb.example>`,
          `${accountWithEmail.name} <${accountWithEmail.email}>`,
        ],
      },
      {
        fromAddr: `${personWithCompany.email}`,
        toAddrs: ['david@cdb.example'],
        ccAddrs: ['guest@outside.example'],
      },
    ],
    ['david@cdb.example'],
  );

  const byEmail = new Map(resolved.map((p) => [p.email, p]));
  const pPerson = byEmail.get(personWithCompany.email.toLowerCase());
  const pAccount = byEmail.get(accountWithEmail.email.toLowerCase());
  const pUnknown = byEmail.get('guest@outside.example');
  const pTeam = byEmail.get('morgan@cdb.example');
  const pSelf = byEmail.get('david@cdb.example');

  check(
    'resolveThreadParticipants deduplicates, tracks roles, resolves CRM/company/team/self, and orders CRM -> unknown -> team -> self',
    resolved.length === 5 &&
      (resolved[0].kind === 'person' || resolved[0].kind === 'account') &&
      (resolved[1].kind === 'person' || resolved[1].kind === 'account') &&
      resolved[2].kind === 'unknown' &&
      resolved[3].kind === 'team' &&
      resolved[4].kind === 'self' &&
      pPerson?.kind === 'person' &&
      pPerson.recordId === personWithCompany.id &&
      pPerson.subtitle === expectedCompany.name &&
      Boolean(pPerson.href) &&
      pPerson.roles.join(',') === 'from,to' &&
      pAccount?.kind === 'account' &&
      pAccount.recordId === accountWithEmail.id &&
      pAccount.roles.join(',') === 'cc' &&
      pUnknown?.kind === 'unknown' &&
      pUnknown.displayName === 'Unknown Guest' &&
      pUnknown.roles.join(',') === 'to,cc' &&
      pTeam?.kind === 'team' &&
      pTeam.displayName === teamWithEmails[1].name &&
      pSelf?.kind === 'self' &&
      pSelf.subtitle === 'You' &&
      pSelf.roles.join(',') === 'from,to',
  );

  const dispSelf = resolveAddressDisplay(db, 'David <david@cdb.example>', ['david@cdb.example']);
  const dispPerson = resolveAddressDisplay(db, `Alias <${personWithCompany.email}>`, ['david@cdb.example']);
  const dispAccount = resolveAddressDisplay(db, accountWithEmail.email, ['david@cdb.example']);
  const dispTeam = resolveAddressDisplay(db, 'morgan@cdb.example', ['david@cdb.example']);
  const dispUnknown = resolveAddressDisplay(db, '"Doe, Jane" <jane@ext.example>', ['david@cdb.example']);
  const split = splitAddressHeaderEntries([
    '"Doe, Jane" <jane@ext.example>, Bob <bob@ext.example>',
    'solo@ext.example',
  ]);
  check(
    'resolveAddressDisplay resolves self/person/account/team/unknown and splitAddressHeaderEntries preserves quoted commas',
    dispSelf.kind === 'self' &&
      dispSelf.displayName === 'You' &&
      dispPerson.kind === 'person' &&
      Boolean(dispPerson.href) &&
      dispAccount.kind === 'account' &&
      dispAccount.displayName === accountWithEmail.name &&
      dispTeam.kind === 'team' &&
      dispTeam.displayName === teamWithEmails[1].name &&
      dispUnknown.kind === 'unknown' &&
      dispUnknown.email === 'jane@ext.example' &&
      split.length === 3 &&
      split[0] === '"Doe, Jane" <jane@ext.example>' &&
      split[1] === 'Bob <bob@ext.example>' &&
      split[2] === 'solo@ext.example',
  );

  const wParty = formatWaitingOnSummary(
    db,
    { side: 'party', partyId: personWithCompany.id, since: '2026-12-01' },
    '2026-12-05',
  );
  const wUs = formatWaitingOnSummary(
    db,
    { side: 'us', since: '2026-12-03' },
    '2026-12-05',
  );
  check(
    'formatWaitingOnSummary renders concise Waiting on label with elapsed days',
    wParty === `Waiting on: ${personWithCompany.firstName} (4d)` &&
      wUs === 'Waiting on: Us (2d)' &&
      formatWaitingOnSummary(db, undefined, '2026-12-05') === null,
  );
}

// ── buildSafeEmailHtmlDoc: sanitization, CSP remote-image gating & safe defaults ──────────
{
  const malicious = [
    '<!DOCTYPE html><html><head>',
    '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    '<base href="https://evil.example/">',
    '<style>.body-copy { color: #222; }</style>',
    '</head><body onload="alert(1)">',
    '<script>window.pwned = true;</script>',
    '<iframe src="https://evil.example/frame"></iframe>',
    '<object data="https://evil.example/obj"></object>',
    '<embed src="https://evil.example/emb">',
    '<applet code="Evil.class"></applet>',
    '<form action="https://evil.example/steal"><p onclick="steal()">Review estimate</p></form>',
    '<a href="javascript:alert(2)" onmouseover="evil()">Bad link</a>',
    '<a href="https://example.com/quote">Good link</a>',
    '<img src="https://cdn.example.com/photo.jpg" onerror="evil()" alt="Photo">',
    '</body></html>',
  ].join('\n');

  const blockedDoc = buildSafeEmailHtmlDoc(malicious);
  const allowedDoc = buildSafeEmailHtmlDoc(malicious, { allowRemoteImages: true });

  check(
    'buildSafeEmailHtmlDoc strips scripts, iframes, objects, embeds, applets, forms, metas, bases, event handlers, and javascript: URLs',
    !blockedDoc.toLowerCase().includes('<script') &&
      !blockedDoc.toLowerCase().includes('window.pwned') &&
      !blockedDoc.toLowerCase().includes('<iframe') &&
      !blockedDoc.toLowerCase().includes('<object') &&
      !blockedDoc.toLowerCase().includes('<embed') &&
      !blockedDoc.toLowerCase().includes('<applet') &&
      !blockedDoc.toLowerCase().includes('<form') &&
      !blockedDoc.toLowerCase().includes('http-equiv="refresh"') &&
      !blockedDoc.toLowerCase().includes('onload=') &&
      !blockedDoc.toLowerCase().includes('onclick=') &&
      !blockedDoc.toLowerCase().includes('onmouseover=') &&
      !blockedDoc.toLowerCase().includes('onerror=') &&
      !blockedDoc.toLowerCase().includes('javascript:') &&
      blockedDoc.includes('Review estimate') &&
      blockedDoc.includes('https://example.com/quote') &&
      blockedDoc.includes('.body-copy { color: #222; }'),
  );

  check(
    'buildSafeEmailHtmlDoc enforces strict CSP blocking remote images by default and enables https: only when opted in',
    blockedDoc.includes('<meta charset="utf-8">') &&
      blockedDoc.includes('<base target="_blank" rel="noopener noreferrer">') &&
      blockedDoc.includes("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;") &&
      !blockedDoc.includes('img-src data: https:;') &&
      allowedDoc.includes("default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;") &&
      (blockedDoc.match(/<html\b/gi)?.length ?? 0) === 1 &&
      (blockedDoc.match(/<body\b/gi)?.length ?? 0) === 1,
  );
}

// ── splitNameFromEmail & cleanSubjectForProjectName ────────────────────────────────────────
{
  const normal = splitNameFromEmail('Richard Chen', 'richard@example.com');
  const multiWord = splitNameFromEmail('Mary Jane Watson', 'mjw@example.com');
  const lastFirst = splitNameFromEmail('Doe, Jane', 'jane.doe@example.com');
  const quotedLastFirst = splitNameFromEmail('"Smith, John Q."', 'john@example.com');
  const quotedNormal = splitNameFromEmail("'Elena Rivera'", 'elena@example.com');
  const singleName = splitNameFromEmail('Madonna', 'madonna@example.com');
  const dottedEmail = splitNameFromEmail('', 'richard.chen@foo.com');
  const displayEqualsEmail = splitNameFromEmail('richard.chen@foo.com', 'RICHARD.CHEN@foo.com');
  const underscoredEmail = splitNameFromEmail('', 'ana_mendes-silva+bids@stoneworks.co');
  const plainLocal = splitNameFromEmail('', 'info@foo.com');
  const emptyBoth = splitNameFromEmail('', '');

  check(
    'splitNameFromEmail handles normal, Last/First, quoted, single-name, and email-local-part fallbacks',
    normal.firstName === 'Richard' &&
      normal.lastName === 'Chen' &&
      multiWord.firstName === 'Mary' &&
      multiWord.lastName === 'Jane Watson' &&
      lastFirst.firstName === 'Jane' &&
      lastFirst.lastName === 'Doe' &&
      quotedLastFirst.firstName === 'John Q.' &&
      quotedLastFirst.lastName === 'Smith' &&
      quotedNormal.firstName === 'Elena' &&
      quotedNormal.lastName === 'Rivera' &&
      singleName.firstName === 'Madonna' &&
      singleName.lastName === '' &&
      dottedEmail.firstName === 'Richard' &&
      dottedEmail.lastName === 'Chen' &&
      displayEqualsEmail.firstName === 'Richard' &&
      displayEqualsEmail.lastName === 'Chen' &&
      underscoredEmail.firstName === 'Ana' &&
      underscoredEmail.lastName === 'Mendes Silva Bids' &&
      plainLocal.firstName === 'Info' &&
      plainLocal.lastName === '' &&
      emptyBoth.firstName === '' &&
      emptyBoth.lastName === '',
  );

  const multiPrefix = cleanSubjectForProjectName('Re: Fwd: FW:  re:   Kitchen Cabinetry Quote  ');
  const numberedRe = cleanSubjectForProjectName('Re[2]: Fw: Window flashing schedule');
  const longSubject = `Re: ${'A'.repeat(95)}`;
  const cleanedLong = cleanSubjectForProjectName(longSubject);
  const emptySubj = cleanSubjectForProjectName('   Re:   ');

  check(
    'cleanSubjectForProjectName strips repeated Re/Fwd/Fw prefixes, collapses whitespace, and caps at 80 chars',
    multiPrefix === 'Kitchen Cabinetry Quote' &&
      numberedRe === 'Window flashing schedule' &&
      cleanedLong.length === 80 &&
      cleanedLong === 'A'.repeat(80) &&
      emptySubj === '',
  );
}

// ── Team member helpers, email normalization, and seamless login binding ────────────────────
{
  const db = seedDb();

  check(
    'COMMON_TRADES includes expected construction specialties',
    COMMON_TRADES.includes('Wallpaper') &&
      COMMON_TRADES.includes('Architecture') &&
      COMMON_TRADES.includes('Plumbing') &&
      COMMON_TRADES.length >= 20,
  );

  const created = buildTeamMember({
    name: '  Sam Rivera  ',
    email: '  Sam@CodyDesignBuild.com  ',
    title: '  Project Manager ',
    phone: '  (415) 555-0199 ',
  });
  check(
    'buildTeamMember trims fields, computes initials & color, and omits empty optional fields',
    created.name === 'Sam Rivera' &&
      created.initials === 'SR' &&
      created.email === 'Sam@CodyDesignBuild.com' &&
      created.title === 'Project Manager' &&
      created.phone === '(415) 555-0199' &&
      Boolean(created.color) &&
      created.id.startsWith('t'),
  );

  const minimal = buildTeamMember({ name: 'Taylor Lee', email: '   ', title: '', phone: '' });
  check(
    'buildTeamMember omits blank optional email/title/phone keys',
    !('email' in minimal) && !('title' in minimal) && !('phone' in minimal) && minimal.initials === 'TL',
  );

  const withSam = putTeamMember(db, created);
  check(
    'putTeamMember appends new member immutably',
    withSam.team.length === db.team.length + 1 &&
      withSam.team.some((t) => t.id === created.id) &&
      !db.team.some((t) => t.id === created.id),
  );

  // Validation: required name, invalid email, case-insensitive duplicate email, edit without self-conflict
  check(
    'whyNotTeamMember enforces name, email format, case-insensitive uniqueness, and allows editing self',
    Boolean(whyNotTeamMember(withSam, { name: '   ' })) &&
      Boolean(whyNotTeamMember(withSam, { name: 'Alex', email: 'not-an-email' })) &&
      Boolean(whyNotTeamMember(withSam, { name: 'Other Sam', email: '  SAM@codydesignbuild.com ' })) &&
      whyNotTeamMember(withSam, { name: 'Sam Rivera', email: 'sam@codydesignbuild.com' }, created.id) === '' &&
      whyNotTeamMember(withSam, { name: 'No Email Staff', email: '' }) === '',
  );

  // Edit existing member updates in place and recomputes initials when name changes
  const edited = buildTeamMember(
    { name: 'Samuel Ortiz', email: 'sam@codydesignbuild.com', title: 'Lead PM', phone: '' },
    created,
  );
  const afterEdit = putTeamMember(withSam, edited);
  check(
    'buildTeamMember + putTeamMember edits existing member in place, clears emptied optional fields, and updates initials on rename',
    afterEdit.team.length === withSam.team.length &&
      edited.id === created.id &&
      edited.color === created.color &&
      edited.initials === 'SO' &&
      edited.title === 'Lead PM' &&
      !('phone' in edited),
  );

  // withTeamMember binds seamlessly on first sign-in with zero duplicate (trimmed & case-insensitive)
  const afterSignInExisting = withTeamMember(withSam, {
    email: '  sam@CODYDESIGNBUILD.COM ',
    name: 'Sam Rivera',
  });
  const afterSignInNew = withTeamMember(withSam, {
    email: '  new.hire@codydesignbuild.com ',
    name: 'Morgan Vance',
  });
  check(
    'withTeamMember skips duplicate on case/whitespace-insensitive email match and appends new accounts',
    afterSignInExisting === withSam &&
      afterSignInExisting.team.length === withSam.team.length &&
      afterSignInNew.team.length === withSam.team.length + 1 &&
      afterSignInNew.team.some((t) => t.email === 'new.hire@codydesignbuild.com'),
  );

  // meOf resolves pre-added teammate case-insensitively with whitespace trimming
  setSignedInAccount({ email: '  sam@codydesignbuild.com ', name: 'Sam Rivera' });
  const resolvedMe = meOf(withSam);
  setSignedInAccount(null);
  check(
    'meOf matches pre-added teammate by trimmed lowercase email',
    resolvedMe?.id === created.id,
  );
}

// ── findContactMatchesForEmail: smart match-existing-first CRM resolution ───────────────────
{
  let db = seedDb();

  const gsl = buildAccount(db, {
    name: 'Golden State Lumber',
    types: ['Supplier'],
    trade: 'Lumber',
  });
  db = putAccount(db, gsl) as TasksDb;

  const apex = buildAccount(db, {
    name: 'Apex Millwork LLC',
    types: ['Subcontractor'],
    trade: 'Millwork',
    email: 'sales@apexcustomwood.com',
  });
  db = putAccount(db, apex) as TasksDb;

  const gmailAcc = buildAccount(db, {
    name: 'Bob Handy Services',
    types: ['Subcontractor'],
    email: 'bobhandy@gmail.com',
  });
  db = putAccount(db, gmailAcc) as TasksDb;

  const aolOther = buildAccount(db, {
    name: 'Bay Area Flooring',
    types: ['Subcontractor'],
    email: 'bayfloor@aol.com',
  });
  db = putAccount(db, aolOther) as TasksDb;

  const sfPaper = buildAccount(db, {
    name: 'SF Paperhanger',
    types: ['Subcontractor'],
    trade: 'Wallpaper',
  });
  db = putAccount(db, sfPaper) as TasksDb;

  const gslRep = buildPerson({
    firstName: 'Carlos',
    lastName: 'Mendez',
  });
  db = putPerson(db, gslRep, { accountId: gsl.id, title: 'Sales Rep' }) as TasksDb;

  check(
    'GENERIC_EMAIL_DOMAINS contains common consumer domains like gmail.com and aol.com',
    GENERIC_EMAIL_DOMAINS.has('gmail.com') &&
      GENERIC_EMAIL_DOMAINS.has('aol.com') &&
      !GENERIC_EMAIL_DOMAINS.has('goldenstatelumber.com'),
  );

  // 1. Matches Golden State Lumber by domain stem (orders@goldenstatelumber.com)
  const byStem = findContactMatchesForEmail(db, 'orders@goldenstatelumber.com');
  check(
    'findContactMatchesForEmail matches Golden State Lumber by domain stem with types+trade subtitle',
    byStem.length >= 1 &&
      byStem[0].kind === 'account' &&
      byStem[0].id === gsl.id &&
      byStem[0].subtitle === 'Supplier · Lumber',
  );

  // 2. Matches Golden State Lumber by display name (with quotes)
  const byDisplayName = findContactMatchesForEmail(
    db,
    'someone@otherdomain.io',
    '"Golden State Lumber"',
  );
  check(
    'findContactMatchesForEmail matches Golden State Lumber by normalized display name',
    byDisplayName.some((m) => m.kind === 'account' && m.id === gsl.id),
  );

  // 3. Matches existing account by shared non-generic email domain
  const bySharedDomain = findContactMatchesForEmail(db, 'billing@apexcustomwood.com');
  check(
    'findContactMatchesForEmail matches existing account by shared non-generic email domain',
    bySharedDomain.length >= 1 &&
      bySharedDomain[0].kind === 'account' &&
      bySharedDomain[0].id === apex.id &&
      bySharedDomain[0].email === 'sales@apexcustomwood.com',
  );

  // 4. Does NOT falsely match unrelated accounts on generic domains (gmail.com / aol.com)
  const genericGmail = findContactMatchesForEmail(db, 'random.person@gmail.com', 'Random Person');
  const genericAol = findContactMatchesForEmail(db, 'random.person@aol.com', 'Random Person');
  check(
    'findContactMatchesForEmail does not falsely match unrelated accounts on gmail.com or aol.com',
    genericGmail.length === 0 && genericAol.length === 0,
  );

  // 5. Matches sfpaperhanger@aol.com to SF Paperhanger by local-part match without matching Bay Area Flooring
  const byLocalPart = findContactMatchesForEmail(db, 'sfpaperhanger@aol.com');
  check(
    'findContactMatchesForEmail matches sfpaperhanger@aol.com to SF Paperhanger by local-part without false aol.com matches',
    byLocalPart.length === 1 &&
      byLocalPart[0].kind === 'account' &&
      byLocalPart[0].id === sfPaper.id &&
      byLocalPart[0].subtitle === 'Subcontractor · Wallpaper',
  );

  // 6. Matches existing Person by display name
  const existingPerson = db.people[0];
  const existingPersonName = `${existingPerson.firstName} ${existingPerson.lastName}`.trim();
  const byPersonName = findContactMatchesForEmail(
    db,
    'personal.alias@gmail.com',
    existingPersonName,
  );
  check(
    'findContactMatchesForEmail matches existing Person by display name',
    byPersonName.some((m) => m.kind === 'person' && m.id === existingPerson.id),
  );

  // 7. Domain-matched account + member whose first name is in local part sorts account before person
  const withRep = findContactMatchesForEmail(db, 'carlos@goldenstatelumber.com');
  check(
    'findContactMatchesForEmail includes domain-matched account before matched member person',
    withRep.length >= 2 &&
      withRep[0].kind === 'account' &&
      withRep[0].id === gsl.id &&
      withRep.some((m) => m.kind === 'person' && m.id === gslRep.id),
  );
}

console.log(failed ? `\n${failed} triage UI check(s) failed` : '\nAll triage UI checks passed');
if (failed) process.exit(1);
