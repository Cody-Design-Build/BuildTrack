// Tests the pure Markdown mirror renderer (src/mirror/render.ts) and atomic incremental
// filesystem syncer (desktop/src/mirror.ts). Part of `npm run test:agent`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  MIRROR_MARKER,
  MIRRORED_BY,
  MirrorSafetyError,
  syncMirror,
} from '../desktop/src/mirror';
import { putAbout, putNote } from '../src/core/notes/notes';
import type { About, Note } from '../src/core/notes/types';
import type { Job } from '../src/data';
import { renderMirror, skillContentHash, slugify } from '../src/mirror/render';
import { PLUGIN_BASES } from '../src/plugins/bases';
import type { Project, ProjectLink, Task, TasksDb } from '../src/plugins/tasks/types';
import { NOTABLE, seed } from '../src/seed';
import { agentSkills, saveSkill, skillMarkdown } from '../src/skills';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

function throwsSafety(fn: () => unknown, code: MirrorSafetyError['code']): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return err instanceof MirrorSafetyError && err.code === code;
  }
}

function parseFrontmatter(markdown: string): Record<string, string> {
  const m = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):[ \t]*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

const root = mkdtempSync(join(tmpdir(), 'buildtrack-mirror-test-'));

try {
  // ---------- Seed data with project About, tasks, and notes ----------
  let db = seed() as TasksDb;
  db = {
    ...db,
    tasks: [
      ...db.tasks,
      {
        id: 't-p1-open',
        name: 'Verify flashing shipment date',
        partyId: 'v1',
        jobId: 'j6',
        projectId: 'p1',
        due: '2026-12-03',
        type: 'Purchasing',
        assignees: ['u1'],
        done: false,
        waitingOnParty: true,
      },
      {
        id: 't-p1-done',
        name: 'Confirm window rough openings',
        partyId: 'c2',
        jobId: 'j6',
        projectId: 'p1',
        due: '2026-11-22',
        type: 'Site Visit',
        assignees: ['u2'],
        done: true,
      },
      {
        id: 't-p2-open',
        name: 'Collect Fresh Coat COI',
        partyId: 'v2',
        jobId: '',
        projectId: 'p2',
        due: '2026-12-05',
        type: 'Admin',
        assignees: ['u1'],
        done: false,
      },
    ],
  };

  db = putNote(db, NOTABLE, {
    id: 'n-job-older',
    about: [{ collection: 'jobs', id: 'j6' }],
    kind: 'email',
    date: '2026-11-20',
    author: 'u1',
    body: 'Customer approved siding color sample.',
    source: { kind: 'email', ref: 'gmail:acct-1:msg-100', label: 'Email from Elena Rivera, Nov 20' },
  }) as TasksDb;

  db = putNote(db, NOTABLE, {
    id: 'n-job-newer',
    about: [
      { collection: 'jobs', id: 'j6' },
      { collection: 'projects', id: 'p1' },
    ],
    kind: 'decision',
    date: '2026-11-25',
    author: 'u1',
    body: 'Switch window flashing to copper.',
    decision: { status: 'decided', decidedBy: 'Elena Rivera' },
    source: { kind: 'email', ref: 'gmail:acct-1:msg-101', label: 'Email from Elena Rivera, Nov 25' },
  }) as TasksDb;

  db = putAbout(
    db,
    NOTABLE,
    {
      about: { collection: 'projects', id: 'p1' },
      body: 'Siding and window swap active; waiting on copper flashing lead time from Stoneworks.',
      from: ['n-job-newer'],
      updatedBy: 'Dana Cole',
    },
    0,
  ) as TasksDb;

  // ---------- Determinism & sorted keys ----------
  const firstRender = renderMirror(db, PLUGIN_BASES);
  const secondRender = renderMirror(db, PLUGIN_BASES);
  const keys1 = [...firstRender.keys()];
  const keys2 = [...secondRender.keys()];
  const sortedKeys = [...keys1].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const identicalBytes =
    keys1.length === keys2.length &&
    keys1.every((k, i) => k === keys2[i] && firstRender.get(k) === secondRender.get(k));

  check(identicalBytes, 'renderMirror produces byte-identical output across repeated calls');
  check(
    keys1.every((k, i) => k === sortedKeys[i]),
    'renderMirror returns keys sorted deterministically',
  );

  // Shuffled input arrays still produce byte-identical output
  const reversedDb: TasksDb = {
    ...db,
    jobs: [...db.jobs].reverse(),
    projects: [...db.projects].reverse(),
    tasks: [...db.tasks].reverse(),
    notes: [...db.notes].reverse(),
    people: [...db.people].reverse(),
    accounts: [...db.accounts].reverse(),
  };
  const reversedRender = renderMirror(reversedDb, PLUGIN_BASES);
  check(
    keys1.every((k) => firstRender.get(k) === reversedRender.get(k)) &&
      reversedRender.size === firstRender.size,
    'renderMirror output is invariant to Db record ordering',
  );

  // ---------- AGENTS.md & Skills frontmatter + skill_hash ----------
  const agentsMd = firstRender.get('AGENTS.md') ?? '';
  check(
    agentsMd.includes('.agents/skills/*/SKILL.md') &&
      agentsMd.includes('Local MCP') &&
      agentsMd.includes('buildtrack') &&
      /read-only/i.test(agentsMd),
    'AGENTS.md directs agents to skills, Local MCP / CLI, and warns read-only projection',
  );

  const activeSkills = agentSkills(db, PLUGIN_BASES);
  let allSkillHashesValid = activeSkills.length > 0;
  for (const s of activeSkills) {
    const path = `.agents/skills/${s.name}/SKILL.md`;
    const content = firstRender.get(path);
    if (!content) {
      allSkillHashesValid = false;
      break;
    }
    const fm = parseFrontmatter(content);
    const expectedHash = skillContentHash(skillMarkdown(s));
    if (
      fm.name !== s.name ||
      fm.skill_hash !== expectedHash ||
      !/^[0-9a-f]{16}$/.test(fm.skill_hash) ||
      !fm.source ||
      !content.includes(s.body.trim())
    ) {
      allSkillHashesValid = false;
      break;
    }
  }
  check(
    allSkillHashesValid,
    `every active .agents/skills/*/SKILL.md (${activeSkills.length}) includes matching 16-char skill_hash and body`,
  );
  check(
    firstRender.has('.agents/skills/managing-projects/SKILL.md') &&
      firstRender.has('.agents/skills/triaging-email/SKILL.md'),
    'active skills mirror includes managing-projects and triaging-email',
  );

  // ---------- Job, job log, job-linked project, standalone project, contacts ----------
  const jobMdPath = 'jobs/oak-avenue-bathrooms-j6/job.md';
  const jobLogPath = 'jobs/oak-avenue-bathrooms-j6/log.md';
  const linkedProjPath = 'jobs/oak-avenue-bathrooms-j6/projects/replace-siding-and-windows-p1.md';
  const standaloneProjPath = 'projects/workers-comp-audit-p2.md';
  const personPath = 'contacts/elena-rivera-p3.md';
  const accountPath = 'contacts/stoneworks-tile-co-v1.md';

  const jobMd = firstRender.get(jobMdPath) ?? '';
  const jobFm = parseFrontmatter(jobMd);
  check(
    jobFm.id === 'j6' &&
      jobFm.collection === 'jobs' &&
      jobFm.status === 'Pre-Construction' &&
      jobFm.aboutVersion !== undefined &&
      jobMd.includes('Replace Siding and Windows'),
    'jobs/<slug>-<id>/job.md includes frontmatter, details, contacts, About, and linked projects',
  );

  const jobLogMd = firstRender.get(jobLogPath) ?? '';
  check(
    jobLogMd.includes('gmail:acct-1:msg-101') &&
      jobLogMd.includes('gmail:acct-1:msg-100') &&
      jobLogMd.indexOf('n-job-newer') < jobLogMd.indexOf('n-job-older'),
    'jobs/<slug>-<id>/log.md orders notes newest-first and includes source refs',
  );

  const linkedProjMd = firstRender.get(linkedProjPath) ?? '';
  const linkedProjFm = parseFrontmatter(linkedProjMd);
  check(
    linkedProjFm.id === 'p1' &&
      linkedProjFm.collection === 'projects' &&
      linkedProjFm.jobId === 'j6' &&
      linkedProjFm.status === 'Active' &&
      linkedProjFm.ownerId === 'u1' &&
      linkedProjFm.targetDate === '2026-12-18' &&
      linkedProjFm.aboutVersion === '1' &&
      linkedProjMd.includes('waitingOn:') &&
      linkedProjMd.includes('Verify flashing shipment date') &&
      linkedProjMd.includes('Confirm window rough openings') &&
      linkedProjMd.includes('waiting on party') &&
      linkedProjMd.includes('Switch window flashing to copper.'),
    'job-linked project renders under jobs/<slug>-<id>/projects/<slug>-<id>.md with full frontmatter, About, contacts, tasks, and log',
  );

  const standaloneProjMd = firstRender.get(standaloneProjPath) ?? '';
  const standaloneProjFm = parseFrontmatter(standaloneProjMd);
  check(
    standaloneProjFm.id === 'p2' &&
      standaloneProjFm.collection === 'projects' &&
      standaloneProjFm.jobId === 'null' &&
      standaloneProjFm.status === 'Waiting' &&
      standaloneProjFm.aboutVersion === '0' &&
      standaloneProjMd.includes('Collect Fresh Coat COI'),
    'standalone project (p2) renders under projects/workers-comp-audit-p2.md with full sections',
  );

  const personMd = firstRender.get(personPath) ?? '';
  const personFm = parseFrontmatter(personMd);
  const accountMd = firstRender.get(accountPath) ?? '';
  const accountFm = parseFrontmatter(accountMd);
  check(
    personFm.id === 'p3' &&
      personFm.collection === 'people' &&
      personFm.aboutVersion === '0' &&
      personMd.includes('Rivera Household') &&
      personMd.includes('Oak Avenue Bathrooms'),
    'person contact renders under contacts/<slug>-<id>.md with memberships and linked jobs/projects',
  );
  check(
    accountFm.id === 'v1' &&
      accountFm.collection === 'accounts' &&
      accountFm.aboutVersion === '0' &&
      accountMd.includes('Vendor') &&
      accountMd.includes('Ana Mendes'),
    'account contact renders under contacts/<slug>-<id>.md with types and memberships',
  );

  // Slug safety against path traversal / punctuation
  check(
    slugify('  ../../Evil: Name!  ') === 'evil-name' && slugify('!!!') === 'item',
    'slugify produces safe ASCII slugs with fallback',
  );

  // ---------- syncMirror safety guards ----------
  const unrelatedDir = join(root, 'user-notes');
  mkdirSync(unrelatedDir, { recursive: true });
  writeFileSync(join(unrelatedDir, 'keep.txt'), 'do not touch\n', 'utf8');
  check(
    throwsSafety(() => syncMirror(unrelatedDir, firstRender), 'UNSAFE_TARGET') &&
      readFileSync(join(unrelatedDir, 'keep.txt'), 'utf8') === 'do not touch\n' &&
      !existsSync(join(unrelatedDir, MIRROR_MARKER)),
    'syncMirror refuses non-empty folder containing unrelated user files without modifying it',
  );

  const fileAsTarget = join(root, 'plain-file.txt');
  writeFileSync(fileAsTarget, 'hello\n', 'utf8');
  check(
    throwsSafety(() => syncMirror(fileAsTarget, firstRender), 'NOT_A_DIRECTORY'),
    'syncMirror refuses when target path is a regular file',
  );

  const traversalDir = join(root, 'traversal-check');
  check(
    throwsSafety(
      () => syncMirror(traversalDir, new Map([['../escape.md', 'bad']])),
      'INVALID_PATH',
    ) &&
      throwsSafety(
        () => syncMirror(traversalDir, new Map([[MIRROR_MARKER, '{}']])),
        'INVALID_PATH',
      ) &&
      !existsSync(traversalDir),
    'syncMirror rejects path traversal and marker collision keys before touching disk',
  );

  // ---------- Incremental re-sync, deletions, sibling safety, idempotency ----------
  const siblingDir = join(root, 'sibling-folder');
  mkdirSync(siblingDir, { recursive: true });
  writeFileSync(join(siblingDir, 'untouched.txt'), 'sibling-data\n', 'utf8');

  const mirrorDir = join(root, 'mirror');
  const initialSync = syncMirror(mirrorDir, firstRender);
  check(
    initialSync.written === firstRender.size &&
      initialSync.removed === 0 &&
      initialSync.unchanged === 0 &&
      existsSync(join(mirrorDir, MIRROR_MARKER)),
    `initial syncMirror writes all ${firstRender.size} files and marker`,
  );
  if (process.platform !== 'win32') {
    const mode = (statSync(mirrorDir).mode & 0o777).toString(8);
    check(mode === '700', `mirror directory created with 0700 permissions (got ${mode})`);
  }
  const marker = JSON.parse(readFileSync(join(mirrorDir, MIRROR_MARKER), 'utf8'));
  check(
    marker.mirroredBy === MIRRORED_BY && Object.keys(marker.files).length === firstRender.size,
    'buildtrack-mirror.json records mirroredBy and all mirrored file hashes',
  );

  // Unchanged second sync
  const noopSync = syncMirror(mirrorDir, firstRender);
  check(
    noopSync.written === 0 && noopSync.removed === 0 && noopSync.unchanged === firstRender.size,
    'second unchanged syncMirror writes 0 files and removes 0 files',
  );

  // Update ONE skill and ONE project About -> ONLY 2 files written
  const managingSkill = activeSkills.find((s) => s.name === 'managing-projects')!;
  let updatedDb = saveSkill(
    db,
    PLUGIN_BASES,
    {
      name: managingSkill.name,
      description: managingSkill.description,
      body: `${managingSkill.body.trim()}\n\n- Updated rule: confirm lead times weekly.`,
    },
    'Dana Cole',
  ) as TasksDb;
  updatedDb = putAbout(
    updatedDb,
    NOTABLE,
    {
      about: { collection: 'projects', id: 'p1' },
      body: 'Copper flashing confirmed for Dec 4 delivery; siding crew booked for Dec 8.',
      from: ['n-job-newer'],
      updatedBy: 'Dana Cole',
    },
    1,
  ) as TasksDb;

  const updatedRender = renderMirror(updatedDb, PLUGIN_BASES);
  const incSync = syncMirror(mirrorDir, updatedRender);
  const updatedProjDisk = readFileSync(join(mirrorDir, linkedProjPath), 'utf8');
  const updatedSkillDisk = readFileSync(join(mirrorDir, '.agents/skills/managing-projects/SKILL.md'), 'utf8');
  check(
    incSync.written === 2 &&
      incSync.removed === 0 &&
      incSync.unchanged === updatedRender.size - 2 &&
      parseFrontmatter(updatedProjDisk).aboutVersion === '2' &&
      updatedSkillDisk.includes('confirm lead times weekly'),
    'updating one skill and one project About writes ONLY 2 files',
  );

  // Delete a standalone project and a job -> removed cleanly, empty dir pruned, sibling untouched
  const prunedDb: TasksDb = {
    ...updatedDb,
    projects: updatedDb.projects.filter((p) => p.id !== 'p2'),
    jobs: updatedDb.jobs.filter((j) => j.id !== 'j1'),
  };
  const prunedRender = renderMirror(prunedDb, PLUGIN_BASES);
  const delSync = syncMirror(mirrorDir, prunedRender);
  check(
    delSync.removed === 3 &&
      !existsSync(join(mirrorDir, standaloneProjPath)) &&
      !existsSync(join(mirrorDir, 'jobs/77-juniper-addition-remodel-j1')) &&
      readFileSync(join(siblingDir, 'untouched.txt'), 'utf8') === 'sibling-data\n',
    'deleting a standalone project and a job removes stale files, prunes empty dirs, and leaves sibling folder untouched',
  );

  // External file deletion + orphan stale .md recovery (crash idempotency)
  rmSync(join(mirrorDir, 'AGENTS.md'));
  mkdirSync(join(mirrorDir, 'projects', 'orphan-dir'), { recursive: true });
  writeFileSync(join(mirrorDir, 'projects', 'orphan-dir', 'stale.md'), 'orphan\n', 'utf8');
  const repairSync = syncMirror(mirrorDir, prunedRender);
  check(
    repairSync.written === 1 &&
      repairSync.removed === 1 &&
      existsSync(join(mirrorDir, 'AGENTS.md')) &&
      !existsSync(join(mirrorDir, 'projects', 'orphan-dir')),
    'syncMirror heals missing managed file and removes untracked stale .md + empty dir',
  );

  const afterRepairNoop = syncMirror(mirrorDir, prunedRender);
  check(
    afterRepairNoop.written === 0 && afterRepairNoop.removed === 0 && afterRepairNoop.unchanged === prunedRender.size,
    'unchanged sync after repair returns written=0, removed=0',
  );

  // ---------- Performance benchmark: 100 jobs, 200 projects, 1,000 tasks, 2,000 notes ----------
  const baseDb = seed() as TasksDb;
  const perfJobs: Job[] = Array.from({ length: 100 }, (_, i) => ({
    id: `perf-j${i + 1}`,
    name: `Performance Job ${i + 1} - Elm St Remodel`,
    address: `${100 + i} Elm Street`,
    status: 'In Progress',
    total: 100_000 + i * 500,
    projectedCost: 75_000 + i * 300,
    start: '2026-10-01',
    end: '2027-03-15',
    progress: i % 100,
  }));

  const perfProjects: Project[] = Array.from({ length: 200 }, (_, i) => ({
    id: `perf-p${i + 1}`,
    name: i < 160 ? `Job Phase ${i + 1}` : `Company Initiative ${i + 1}`,
    jobId: i < 160 ? perfJobs[i % 100].id : '',
    status: i % 3 === 0 ? 'Waiting' : 'Active',
    ownerId: 'u1',
    ...(i % 3 === 0 ? { waitingOn: { side: 'us' as const, since: '2026-11-20', note: 'Pending review' } } : {}),
    targetDate: '2027-01-15',
    created: '2026-11-01T09:00:00',
    updated: '2026-11-25T10:00:00',
  }));

  const perfLinks: ProjectLink[] = perfProjects.map((p, i) => ({
    id: `perf-pl${i + 1}`,
    projectId: p.id,
    partyId: baseDb.accounts[i % baseDb.accounts.length].id,
    role: 'Subcontractor',
  }));

  const perfTasks: Task[] = Array.from({ length: 1000 }, (_, i) => {
    const proj = perfProjects[i % 200];
    return {
      id: `perf-t${i + 1}`,
      name: `Task ${i + 1} for ${proj.name}`,
      partyId: baseDb.accounts[i % baseDb.accounts.length].id,
      jobId: proj.jobId,
      projectId: proj.id,
      due: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
      type: 'Project Management',
      assignees: ['u1'],
      done: i % 4 === 0,
    };
  });

  const perfNotes: Note[] = Array.from({ length: 2000 }, (_, i) => {
    const proj = perfProjects[i % 200];
    const about = proj.jobId
      ? [
          { collection: 'jobs', id: proj.jobId },
          { collection: 'projects', id: proj.id },
        ]
      : [{ collection: 'projects', id: proj.id }];
    const day = String((i % 28) + 1).padStart(2, '0');
    return {
      id: `perf-n${i + 1}`,
      about,
      kind: i % 5 === 0 ? 'decision' : 'email',
      date: `2026-11-${day}`,
      author: 'u1',
      body: `Summary update #${i + 1} recorded for ${proj.name}.`,
      source: { kind: 'email', ref: `gmail:perf:msg-${i + 1}`, label: `Email #${i + 1}` },
      ...(i % 5 === 0 ? { decision: { status: 'decided' as const, decidedBy: 'Dana Cole' } } : {}),
      created: `2026-11-${day}T10:00:00`,
      updated: `2026-11-${day}T10:00:00`,
    };
  });

  const perfAbouts: About[] = perfProjects.slice(0, 100).map((p, i) => ({
    id: `projects:${p.id}`,
    about: { collection: 'projects', id: p.id },
    body: `Current status summary for ${p.name} (batch ${i + 1}).`,
    from: [`perf-n${i + 1}`],
    version: 1,
    updated: '2026-11-26T09:00:00',
    updatedBy: 'Dana Cole',
  }));

  const perfDb: TasksDb = {
    ...baseDb,
    jobs: perfJobs,
    projects: perfProjects,
    projectLinks: perfLinks,
    tasks: perfTasks,
    notes: perfNotes,
    abouts: perfAbouts,
  };

  const perfDir = join(root, 'perf-mirror');
  const tFull0 = performance.now();
  const perfFiles = renderMirror(perfDb, PLUGIN_BASES);
  const tRenderEnd = performance.now();
  const perfFullRes = syncMirror(perfDir, perfFiles);
  const tFullEnd = performance.now();
  const renderMs = tRenderEnd - tFull0;
  const fullSyncMs = tFullEnd - tRenderEnd;
  const fullTotalMs = tFullEnd - tFull0;

  check(
    perfFullRes.written === perfFiles.size &&
      perfFiles.size > 400 &&
      existsSync(join(perfDir, 'projects/company-initiative-200-perf-p200.md')) &&
      fullTotalMs < 500,
    `perf full renderMirror + syncMirror (${perfFiles.size} files: 100 jobs, 200 projects, 1k tasks, 2k notes) < 500 ms (total=${fullTotalMs.toFixed(1)}ms, render=${renderMs.toFixed(1)}ms, sync=${fullSyncMs.toFixed(1)}ms)`,
  );

  // Measure unchanged re-sync across 3 runs
  const resyncTimesMs: number[] = [];
  let resyncClean = true;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const res = syncMirror(perfDir, perfFiles);
    const dt = performance.now() - t0;
    resyncTimesMs.push(dt);
    if (res.written !== 0 || res.removed !== 0 || res.unchanged !== perfFiles.size) {
      resyncClean = false;
    }
  }
  const sortedResync = [...resyncTimesMs].sort((a, b) => a - b);
  const medianResync = sortedResync[1];
  const maxResync = sortedResync[sortedResync.length - 1];
  check(
    resyncClean && medianResync < 50 && maxResync < 50,
    `perf unchanged re-sync (${perfFiles.size} files) < 50 ms across 3 runs (min=${sortedResync[0].toFixed(1)}ms median=${medianResync.toFixed(1)}ms max=${maxResync.toFixed(1)}ms)`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} mirror check(s) failed` : '\nAll mirror checks passed');
process.exit(failures ? 1 : 0);
