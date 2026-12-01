// Projects domain model, rules, task/project cascades, Notes sms + source.ref deduplication,
// rollUp/About integration, and readyDb() performance.
// Run with `node scripts/agent-test.mjs scripts/projects.test.ts`.
import { seed, readyDb, NOTABLE } from '../src/seed';
import { projectHref } from '../src/urls';
import { describeEntry } from '../src/core/history/describe';
import {
  aboutId,
  editNote,
  findBySourceRef,
  putAbout,
  putNote,
  rollUp,
  whyNotAbout,
  whyNotDuplicateSource,
  whyNotNote,
  type NoteInput,
} from '../src/core/notes/notes';
import { NOTE_KINDS, type RecordRef } from '../src/core/notes/types';
import tasksBase from '../src/plugins/tasks/base';
import {
  buildProject,
  linkProjectParty,
  projectLinksFor,
  putProject,
  removeTasksParty,
  unlinkProjectParty,
  whyNotProject,
  whyNotProjectLink,
} from '../src/plugins/tasks/projects';
import { buildTask, putTask, whyNotTask } from '../src/plugins/tasks/tasks';
import { PROJECT_STATUSES, type Project, type ProjectLink, type Task, type TasksDb } from '../src/plugins/tasks/types';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as TasksDb;
const hasRef = (refs: RecordRef[], collection: string, id: string) =>
  refs.some((r) => r.collection === collection && r.id === id);

// ── Sample data & URL helper ─────────────────────────────────────────────────────────────────
{
  const db = seedDb();
  check('seed() includes job-linked p1, standalone p2, projectLinks and tasks t1..t5',
    db.projects.some((p) => p.id === 'p1' && p.jobId === 'j6') &&
    db.projects.some((p) => p.id === 'p2' && p.jobId === '' && p.waitingOn?.side === 'us') &&
    db.projectLinks.length >= 4 &&
    db.tasks.map((t) => t.id).join(',') === 't1,t2,t3,t4,t5');
  check('every sample project passes whyNotProject', db.projects.every((p) => !whyNotProject(db, p)));
  const own = readyDb({ companyName: 'Own Co.' }) as TasksDb;
  check('a company without sample jobs/team gets empty projects, projectLinks and tasks',
    own.projects.length === 0 && own.projectLinks.length === 0 && own.tasks.length === 0);
  check('projectHref encodes project ids', projectHref('p 1/a') === '/projects/p%201%2Fa' && projectHref('p1') === '/projects/p1');
}

// ── Project creation, validation, and waitingOn invariants ───────────────────────────────────
{
  const db = seedDb();

  const linked = buildProject({
    name: '  Kitchen Permit  ',
    jobId: ' j12 ',
    status: 'Active',
    ownerId: ' u1 ',
    targetDate: ' 2027-01-15 ',
    waitingOn: { side: 'party', partyId: ' a1 ', since: ' 2026-11-28 ', note: '  Waiting on stamped plans  ' },
  });
  check('buildProject trims fields and sets id/created/updated',
    linked.id.startsWith('p') &&
    linked.name === 'Kitchen Permit' &&
    linked.jobId === 'j12' &&
    linked.ownerId === 'u1' &&
    linked.targetDate === '2027-01-15' &&
    linked.waitingOn?.partyId === 'a1' &&
    linked.waitingOn?.since === '2026-11-28' &&
    linked.waitingOn?.note === 'Waiting on stamped plans' &&
    linked.created.length === 19 &&
    linked.updated === linked.created);
  check('putProject saves a valid job-linked project', putProject(db, linked).projects.some((p) => p.id === linked.id));

  const standalone = buildProject({
    name: 'Insurance Renewal',
    jobId: '',
    status: 'Waiting',
    ownerId: 'u2',
    waitingOn: { side: 'us', partyId: 'c1', since: '2026-11-29', note: '   ' },
  });
  check('buildProject normalizes waitingOn: drops partyId for side "us" and omits blank note',
    standalone.waitingOn?.side === 'us' &&
    !('partyId' in standalone.waitingOn) &&
    !('note' in standalone.waitingOn));
  const withStandalone = putProject(db, standalone);
  check('putProject saves a valid standalone project', withStandalone.projects.some((p) => p.id === standalone.id));

  const cleared = buildProject({ name: 'Insurance Renewal', waitingOn: undefined }, standalone);
  check('buildProject clears waitingOn when explicitly passed undefined and preserves id/created',
    cleared.id === standalone.id && cleared.created === standalone.created && !('waitingOn' in cleared));

  const preserved = buildProject({ name: 'Insurance Renewal 2027' }, standalone);
  check('buildProject preserves waitingOn when omitted on edit', preserved.waitingOn?.since === '2026-11-29');

  // Refusals
  const base = { name: 'Valid', jobId: '', status: 'Active' as const, ownerId: 'u1', targetDate: '' };
  check('whyNotProject refuses blank name', whyNotProject(db, { ...base, name: '   ' }) !== '');
  check('whyNotProject refuses invalid status', whyNotProject(db, { ...base, status: 'Bogus' as Project['status'] }) !== '');
  check('whyNotProject accepts every status in PROJECT_STATUSES', PROJECT_STATUSES.every((status) => !whyNotProject(db, { ...base, status })));
  check('whyNotProject refuses nonexistent jobId', whyNotProject(db, { ...base, jobId: 'no-job' }) !== '');
  check('whyNotProject refuses nonexistent ownerId', whyNotProject(db, { ...base, ownerId: 'no-member' }) !== '');
  check('whyNotProject refuses malformed targetDate', whyNotProject(db, { ...base, targetDate: '11/30/2026' }) !== '');
  check('whyNotProject refuses invalid waitingOn.side',
    whyNotProject(db, { ...base, waitingOn: { side: 'other' as 'us', since: '2026-11-28' } }) !== '');
  check('whyNotProject refuses malformed waitingOn.since',
    whyNotProject(db, { ...base, waitingOn: { side: 'us', since: '2026-1-5' } }) !== '');
  check('whyNotProject refuses waitingOn party without partyId',
    whyNotProject(db, { ...base, waitingOn: { side: 'party', since: '2026-11-28' } }) !== '');
  check('whyNotProject refuses waitingOn party with nonexistent partyId',
    whyNotProject(db, { ...base, waitingOn: { side: 'party', partyId: 'no-party', since: '2026-11-28' } }) !== '');
  check('whyNotProject refuses waitingOn us with a non-empty partyId',
    whyNotProject(db, { ...base, waitingOn: { side: 'us', partyId: 'c1', since: '2026-11-28' } }) !== '');
  check('putProject returns db unchanged when refused',
    putProject(db, { ...linked, jobId: 'no-job' }) === db);
}

// ── projectLinks: add, case-insensitive dedupe, unlink ───────────────────────────────────────
{
  const db = seedDb();
  const afterAdd = linkProjectParty(db, 'p2', 'p1', '  Auditor  ');
  const added = projectLinksFor(afterAdd, 'p2').find((l) => l.partyId === 'p1');
  check('linkProjectParty adds a trimmed link and projectLinksFor returns it',
    added !== undefined && added.role === 'Auditor');

  check('whyNotProjectLink refuses duplicate (projectId, partyId, role) case-insensitively',
    whyNotProjectLink(afterAdd, 'p2', 'p1', ' auditor ') !== '' &&
    linkProjectParty(afterAdd, 'p2', 'p1', 'AUDITOR') === afterAdd);

  const secondRole = linkProjectParty(afterAdd, 'p2', 'p1', 'Broker');
  check('linkProjectParty allows the same party in a different role on the same project',
    projectLinksFor(secondRole, 'p2').filter((l) => l.partyId === 'p1').length === 2);

  check('whyNotProjectLink refuses missing project, missing party, or blank role',
    whyNotProjectLink(db, 'no-proj', 'p1', 'Customer') !== '' &&
    whyNotProjectLink(db, 'p2', 'no-party', 'Customer') !== '' &&
    whyNotProjectLink(db, 'p2', 'p1', '   ') !== '');

  const unlinked = unlinkProjectParty(secondRole, added!.id);
  check('unlinkProjectParty removes the link and is a no-op for unknown ids',
    !unlinked.projectLinks.some((l) => l.id === added!.id) &&
    unlinkProjectParty(unlinked, 'no-such-link') === unlinked);
}

// ── Tasks: whyNotTask, buildTask compat, putTask jobId sync & putProject cascade ─────────────
{
  const db = seedDb();

  // Backward-compatible buildTask preserves projectId & waitingOnParty on partial edit
  const tProj = buildTask({ name: '  Verify window flashing  ', projectId: ' p1 ', partyId: 'v1', waitingOnParty: true, jobId: 'j12' });
  check('buildTask carries trimmed projectId and waitingOnParty when true',
    tProj.projectId === 'p1' && tProj.waitingOnParty === true);
  const editedByForm = buildTask({ name: 'Verify flashing delivery', partyId: 'v1', jobId: 'j6', due: '2026-12-05', type: '', assignees: ['u1'] }, tProj);
  check('buildTask preserves projectId and waitingOnParty when omitted on edit (TaskForm compat)',
    editedByForm.projectId === 'p1' && editedByForm.waitingOnParty === true);
  const plainTask = buildTask({ name: 'Plain task', partyId: '', jobId: 'j6' });
  check('buildTask omits projectId and waitingOnParty when absent/false',
    !('projectId' in plainTask) && !('waitingOnParty' in plainTask));

  // whyNotTask refusals
  check('whyNotTask refuses empty name, missing project, and waitingOnParty without partyId',
    whyNotTask(db, { name: '  ', jobId: '', partyId: '' }) !== '' &&
    whyNotTask(db, { name: 'Check', projectId: 'no-proj', jobId: '', partyId: '' }) !== '' &&
    whyNotTask(db, { name: 'Check', jobId: '', partyId: '', waitingOnParty: true }) !== '' &&
    whyNotTask(db, { name: 'Check', projectId: 'p1', jobId: '', partyId: 'v1', waitingOnParty: true }) === '');

  // putTask refuses missing project and syncs jobId from project
  check('putTask returns db unchanged when project does not exist',
    putTask(db, buildTask({ name: 'Orphan', projectId: 'no-proj' })) === db);
  check('putTask returns db unchanged when waitingOnParty has no partyId',
    putTask(db, buildTask({ name: 'Waiting', partyId: '', waitingOnParty: true })) === db);

  const dbWithTask = putTask(db, tProj); // tProj had jobId 'j12', p1 has jobId 'j6'
  const savedTask = dbWithTask.tasks.find((t) => t.id === tProj.id);
  check('putTask inherits jobId from its project (overriding mismatched jobId)',
    savedTask !== undefined && savedTask.jobId === 'j6');

  const standaloneTask = buildTask({ name: 'Gather COIs', projectId: 'p2', jobId: 'j6' });
  const dbWithStandaloneTask = putTask(dbWithTask, standaloneTask);
  check('putTask clears jobId to "" when attached to a standalone project',
    dbWithStandaloneTask.tasks.find((t) => t.id === standaloneTask.id)?.jobId === '');

  // putProject cascades jobId changes to tasks in that project only
  const untouchedBefore = dbWithStandaloneTask.tasks.find((t) => t.id === 't2');
  const p1 = dbWithStandaloneTask.projects.find((p) => p.id === 'p1')!;
  const moved = putProject(dbWithStandaloneTask, buildProject({ name: p1.name, jobId: 'j12' }, p1));
  check('putProject cascades jobId change to project tasks and leaves unrelated tasks untouched by reference',
    moved.tasks.find((t) => t.id === tProj.id)?.jobId === 'j12' &&
    moved.tasks.find((t) => t.id === standaloneTask.id)?.jobId === '' &&
    moved.tasks.find((t) => t.id === 't2') === untouchedBefore);

  const detached = putProject(moved, buildProject({ name: p1.name, jobId: '' }, moved.projects.find((p) => p.id === 'p1')!));
  check('putProject cascades clearing jobId to "" on its tasks',
    detached.tasks.find((t) => t.id === tProj.id)?.jobId === '');
}

// ── removeParty cleanup across projectLinks, projects.waitingOn, and tasks ───────────────────
{
  let db = seedDb();
  const wt = buildTask({ name: 'Await flashing quote', projectId: 'p1', partyId: 'v1', waitingOnParty: true });
  db = putTask(db, wt);

  const p2Before = db.projects.find((p) => p.id === 'p2');
  const t2Before = db.tasks.find((t) => t.id === 't2');
  const cleaned = removeTasksParty(db, 'v1');
  const cleanedViaHook = tasksBase.removeParty!(db, 'v1') as TasksDb;

  check('removeTasksParty removes matching projectLinks and preserves others',
    !cleaned.projectLinks.some((l) => l.partyId === 'v1') &&
    cleaned.projectLinks.some((l) => l.partyId === 'c2'));
  check('removeTasksParty clears waitingOn on projects waiting on that party and preserves untouched projects',
    !('waitingOn' in cleaned.projects.find((p) => p.id === 'p1')!) &&
    cleaned.projects.find((p) => p.id === 'p2') === p2Before);
  check('removeTasksParty clears partyId and waitingOnParty on matching tasks and preserves untouched tasks',
    cleaned.tasks.find((t) => t.id === wt.id)?.partyId === '' &&
    !('waitingOnParty' in cleaned.tasks.find((t) => t.id === wt.id)!) &&
    cleaned.tasks.find((t) => t.id === 't5')?.partyId === '' &&
    cleaned.tasks.find((t) => t.id === 't2') === t2Before);
  check('tasksBase.removeParty delegates to removeTasksParty',
    JSON.stringify(cleaned) === JSON.stringify(cleanedViaHook));
  check('removeTasksParty returns db unchanged when party is unused',
    removeTasksParty(cleaned, 'v1') === cleaned);
}

// ── Notes rollUp, About versioning, and history describe on projects ─────────────────────────
{
  const db = seedDb();
  const p1Ref: RecordRef = { collection: 'projects', id: 'p1' };
  const p2Ref: RecordRef = { collection: 'projects', id: 'p2' };

  const rolledP1 = rollUp(db, NOTABLE, [p1Ref]);
  check('rollUp from job-linked project includes project, job, and all linked contacts',
    hasRef(rolledP1, 'projects', 'p1') &&
    hasRef(rolledP1, 'jobs', 'j6') &&
    hasRef(rolledP1, 'accounts', 'c2') &&
    hasRef(rolledP1, 'people', 'p3') &&
    hasRef(rolledP1, 'accounts', 'v1') &&
    rolledP1.length === 5);

  const rolledP2 = rollUp(db, NOTABLE, [p2Ref]);
  check('rollUp from standalone project includes project and linked contacts, with no job',
    hasRef(rolledP2, 'projects', 'p2') &&
    hasRef(rolledP2, 'accounts', 'v2') &&
    !rolledP2.some((r) => r.collection === 'jobs') &&
    rolledP2.length === 2);

  const projNotable = NOTABLE.find((n) => n.collection === 'projects');
  const p1 = db.projects.find((p) => p.id === 'p1')!;
  check('projects notable declares about, label, and projectHref',
    projNotable?.about === true &&
    projNotable.label?.(p1, db) === 'Replace Siding and Windows' &&
    projNotable.href?.(p1) === '/projects/p1');

  // About versioning on a project
  const v1Db = putAbout(db, NOTABLE, { about: p1Ref, body: 'Waiting on window flashing from Stoneworks.', from: [], updatedBy: 'Dana Cole' }, 0);
  const a1 = v1Db.abouts.find((a) => a.id === aboutId(p1Ref));
  check('putAbout saves version 1 on a project', a1?.version === 1 && a1.body.includes('Stoneworks'));
  const v2Db = putAbout(v1Db, NOTABLE, { about: p1Ref, body: 'Flashing arrived; siding crew starts Monday.', from: [], updatedBy: 'Dana Cole' }, 1);
  check('putAbout advances project About to version 2', v2Db.abouts.find((a) => a.id === aboutId(p1Ref))?.version === 2);
  check('putAbout refuses stale version on a project',
    whyNotAbout(v2Db, NOTABLE, p1Ref, 1) !== '' &&
    putAbout(v2Db, NOTABLE, { about: p1Ref, body: 'Stale write', from: [], updatedBy: 'Alex Chen' }, 1) === v2Db);

  // History descriptions
  const link = db.projectLinks.find((l) => l.id === 'pl3')!;
  check('describeEntry names project status changes and projectLinks ops',
    describeEntry({ collection: 'projects', recordId: 'p1', op: 'update', before: p1, after: { ...p1, status: 'Done' } }, db) === 'Marked project Replace Siding and Windows as Done' &&
    describeEntry({ collection: 'projectLinks', recordId: link.id, op: 'insert', before: null, after: link }, db) === 'Linked Stoneworks Tile Co. to project Replace Siding and Windows as Supplier' &&
    describeEntry({ collection: 'projectLinks', recordId: link.id, op: 'delete', before: link, after: null }, db) === 'Removed Stoneworks Tile Co. from project Replace Siding and Windows' &&
    describeEntry({ collection: 'projectLinks', recordId: link.id, op: 'update', before: link, after: { ...link, role: 'Subcontractor' } }, db) === 'Made Stoneworks Tile Co. Subcontractor on project Replace Siding and Windows');
}

// ── Note 'sms' kind & source.ref deduplication ───────────────────────────────────────────────
{
  const db = seedDb();
  check('NOTE_KINDS includes "sms"', NOTE_KINDS.includes('sms'));

  const smsInput: NoteInput = {
    id: 'n-sms-1',
    about: [{ collection: 'projects', id: 'p1' }],
    kind: 'sms',
    date: '2026-11-28',
    author: 'u1',
    body: 'Ana texted: flashing ships Tuesday morning.',
    source: { kind: 'sms', ref: 'sms-thread-42-msg-9', label: 'SMS from Ana Mendes' },
  };
  check('whyNotNote accepts kind "sms" and project about ref', !whyNotNote(db, NOTABLE, smsInput));

  const withSms = putNote(db, NOTABLE, smsInput);
  const savedSms = withSms.notes.find((n) => n.id === 'n-sms-1');
  check('putNote saves an sms note and rolls up project links',
    savedSms?.kind === 'sms' &&
    savedSms.source?.kind === 'sms' &&
    hasRef(savedSms.about, 'jobs', 'j6') &&
    hasRef(savedSms.about, 'accounts', 'v1'));

  check('findBySourceRef finds exact trimmed match and ignores blank refs',
    findBySourceRef(withSms, '  sms-thread-42-msg-9  ')?.id === 'n-sms-1' &&
    findBySourceRef(withSms, '   ') === undefined &&
    findBySourceRef(withSms, 'unknown-ref') === undefined);

  const dupReason = whyNotDuplicateSource(withSms, { source: { kind: 'sms', ref: '  sms-thread-42-msg-9 ' } });
  check('whyNotDuplicateSource names existing note id and date',
    dupReason.includes('n-sms-1') && dupReason.includes('2026-11-28'));

  check('whyNotDuplicateSource allows missing or blank source.ref',
    whyNotDuplicateSource(withSms, {}) === '' &&
    whyNotDuplicateSource(withSms, { source: { kind: 'link', ref: '   ' } }) === '');

  // Insert duplicate refused
  const dupInsert = putNote(withSms, NOTABLE, {
    about: [{ collection: 'jobs', id: 'j6' }],
    kind: 'sms',
    date: '2026-11-29',
    author: 'u1',
    body: 'Duplicate import of same text.',
    source: { kind: 'sms', ref: 'sms-thread-42-msg-9' },
  });
  check('putNote refuses a new note with duplicate source.ref', dupInsert === withSms);

  // Self-replace via putNote allowed
  const selfReplace = putNote(withSms, NOTABLE, { ...smsInput, body: 'Ana texted: ships Tuesday 8am.' });
  check('putNote allows replacing the same note id with its own source.ref',
    selfReplace !== withSms && selfReplace.notes.find((n) => n.id === 'n-sms-1')?.body === 'Ana texted: ships Tuesday 8am.');

  // Self-edit via editNote allowed
  const selfEdit = editNote(withSms, NOTABLE, 'n-sms-1', { body: 'Edited body.' });
  check('editNote allows editing a note keeping its own source.ref',
    selfEdit !== withSms && selfEdit.notes.find((n) => n.id === 'n-sms-1')?.body === 'Edited body.');

  // Cross-note collision on editNote refused
  const secondSms = putNote(withSms, NOTABLE, {
    id: 'n-sms-2',
    about: [{ collection: 'jobs', id: 'j6' }],
    kind: 'sms',
    date: '2026-11-29',
    author: 'u1',
    body: 'Follow-up text.',
    source: { kind: 'sms', ref: 'sms-thread-42-msg-10' },
  });
  check('editNote refuses changing source.ref to another note\'s source.ref',
    editNote(secondSms, NOTABLE, 'n-sms-2', { source: { kind: 'sms', ref: ' sms-thread-42-msg-9 ' } }) === secondSms);
}

// ── Performance check: readyDb() on 5,000 records stays under 50 ms ──────────────────────────
{
  const base = seedDb();
  const jobs = Array.from({ length: 1000 }, (_, i) => ({
    ...base.jobs[0],
    id: `perf-j-${i}`,
    name: `Job ${i}`,
  }));
  const people = Array.from({ length: 1500 }, (_, i) => ({
    ...base.people[0],
    id: `perf-per-${i}`,
    firstName: `Person`,
    lastName: `${i}`,
  }));
  const accounts = Array.from({ length: 500 }, (_, i) => ({
    ...base.accounts[0],
    id: `perf-acc-${i}`,
    name: `Account ${i}`,
  }));
  const tasks: Task[] = Array.from({ length: 2000 }, (_, i) => ({
    id: `perf-t-${i}`,
    name: `Task ${i}`,
    partyId: `perf-acc-${i % 500}`,
    jobId: `perf-j-${i % 1000}`,
    due: '2026-12-15',
    type: 'Follow-up',
    assignees: ['u1'],
    done: false,
  }));
  // Case 1: migration path (projects & projectLinks missing, forcing sampleTasks over 5,000 records)
  const { projects: _p, projectLinks: _pl, ...withoutProjects } = { ...base, jobs, people, accounts, tasks };
  const measure = (input: unknown) => {
    readyDb(input); // warm up
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const out = readyDb(input) as TasksDb;
      times.push(performance.now() - t0);
      if (!Array.isArray(out.projects) || !Array.isArray(out.projectLinks)) throw new Error('missing lists');
    }
    times.sort((a, b) => a - b);
    return { median: times[2], max: times[4] };
  };
  const mig = measure(withoutProjects);
  // Case 2: steady-state path (all lists present, 5,000+ project/link/task records)
  const projects: Project[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `perf-p-${i}`,
    name: `Project ${i}`,
    jobId: `perf-j-${i}`,
    status: 'Active',
    ownerId: 'u1',
    targetDate: '2026-12-31',
    created: '2026-11-28T09:00:00',
    updated: '2026-11-28T09:00:00',
  }));
  const projectLinks: ProjectLink[] = Array.from({ length: 2000 }, (_, i) => ({
    id: `perf-pl-${i}`,
    projectId: `perf-p-${i % 1000}`,
    partyId: i % 2 === 0 ? `perf-acc-${i % 500}` : `perf-per-${i % 1500}`,
    role: i % 2 === 0 ? 'Customer' : 'Supplier',
  }));
  const full = measure({ ...base, jobs, people, accounts, projects, projectLinks, tasks });
  check(
    `readyDb() on 5,000+ records stays under 50 ms (migration median ${mig.median.toFixed(2)} ms / max ${mig.max.toFixed(2)} ms; steady median ${full.median.toFixed(2)} ms)`,
    mig.median < 50 && full.median < 50,
  );
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
