// Tests the pure Markdown mirror renderer (src/mirror/render.ts) and atomic incremental
// filesystem syncer (desktop/src/mirror.ts). Part of `npm run test:agent`.
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { micromark } from 'micromark';
import { startLocalMcpServer } from '../desktop/src/mcp';
import {
  MIRROR_MARKER,
  MIRRORED_BY,
  MirrorSafetyError,
  PROTECTED_MIRROR_DIRS,
  syncMirror,
} from '../desktop/src/mirror';
import { FilesRefused, type AgentContext } from '../src/agent/sdk';
import { createSkillGate } from '../src/agent/skill-gate';
import { putAbout, putNote } from '../src/core/notes/notes';
import type { About, Note } from '../src/core/notes/types';
import type { Job } from '../src/data';
import { renderMirror, skillContentHash, slugify } from '../src/mirror/render';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import type { Project, ProjectLink, Task, TasksDb } from '../src/plugins/tasks/types';
import { NOTABLE, seed } from '../src/seed';
import { agentSkills, saveSkill, skillMarkdown } from '../src/skills';

const execFileAsync = promisify(execFile);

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

  const agentsMd = firstRender.get('AGENTS.md') ?? '';
  const agentsLines = agentsMd.trimEnd().split('\n').length;
  check(
    agentsLines <= 60 &&
      agentsMd.includes('BuildTrack ICM Workspace (Read-Only Mirror)') &&
      agentsMd.includes('[CONTEXT.md](CONTEXT.md)') &&
      agentsMd.includes('[_shared/skills/_index.md](_shared/skills/_index.md)') &&
      agentsMd.includes('[_shared/company.md](_shared/company.md)') &&
      agentsMd.includes('[_templates/_index.md](_templates/_index.md)') &&
      agentsMd.includes('[_tools/README.md](_tools/README.md)') &&
      agentsMd.includes('[jobs/_index.md](jobs/_index.md)') &&
      agentsMd.includes('[projects/_index.md](projects/_index.md)') &&
      agentsMd.includes('[contacts/_index.md](contacts/_index.md)') &&
      agentsMd.includes('`work/`') &&
      agentsMd.includes('propose_skill') &&
      agentsMd.includes('buildtrack') &&
      /read-only/i.test(agentsMd) &&
      /untrusted data/i.test(agentsMd),
    `AGENTS.md is <= 60 lines (${agentsLines} lines) with ICM routing table (including _templates & _tools), write governance, and untrusted-data warning`,
  );

  check(
    firstRender.get('CLAUDE.md') === '@AGENTS.md\n' && firstRender.get('GEMINI.md') === '@./AGENTS.md\n',
    'CLAUDE.md and GEMINI.md are one-line @import pointers to AGENTS.md',
  );

  const contextMd = firstRender.get('CONTEXT.md') ?? '';
  check(
    contextMd.includes('_shared/') &&
      contextMd.includes('[_templates/_index.md](_templates/_index.md)') &&
      contextMd.includes('jobs/') &&
      contextMd.includes('projects/') &&
      contextMd.includes('contacts/') &&
      contextMd.includes('[_tools/README.md](_tools/README.md)') &&
      contextMd.includes('work/') &&
      contextMd.includes('8,000 tokens'),
    'CONTEXT.md documents the five-layer ICM layout, links _templates/_index.md and _tools/README.md, and states loading discipline',
  );

  const expectedEstimateFiles = [
    '_templates/estimate-run/CONTEXT.md',
    '_templates/estimate-run/stages/01_intake/CONTEXT.md',
    '_templates/estimate-run/stages/02_scope-takeoff/CONTEXT.md',
    '_templates/estimate-run/stages/03_pricing/CONTEXT.md',
    '_templates/estimate-run/stages/04_commit-proposal/CONTEXT.md',
  ];
  const expectedBidLevelFiles = [
    '_templates/bid-level-run/CONTEXT.md',
    '_templates/bid-level-run/stages/01_scope-pack/CONTEXT.md',
    '_templates/bid-level-run/stages/02_quotes-and-exclusions/CONTEXT.md',
    '_templates/bid-level-run/stages/03_leveling-and-award/CONTEXT.md',
  ];
  const templatesIndexMd = firstRender.get('_templates/_index.md') ?? '';
  const stageFilesValid = [...expectedEstimateFiles.slice(1), ...expectedBidLevelFiles.slice(1)].every((p) => {
    const body = firstRender.get(p) ?? '';
    return (
      body.includes('## Inputs') &&
      body.includes('### Working') &&
      body.includes('### Reference') &&
      body.includes('## Process') &&
      body.includes('## Outputs') &&
      body.includes('## Check')
    );
  });
  check(
    firstRender.has('_templates/CONTEXT.md') &&
      templatesIndexMd.includes('[Estimate Run](estimate-run/CONTEXT.md)') &&
      templatesIndexMd.includes('[Bid Level Run](bid-level-run/CONTEXT.md)') &&
      expectedEstimateFiles.every((p) => firstRender.has(p)) &&
      expectedBidLevelFiles.every((p) => firstRender.has(p)) &&
      stageFilesValid,
    '_templates/ renders estimate-run and bid-level-run with full ICM stage-CONTEXT.md contracts when Budgets & Bids are on',
  );

  const withoutBids = PLUGIN_BASES.filter((p) => p.id !== 'buildtrack.bids');
  const renderNoBids = renderMirror(db, withoutBids);
  const noBidsIndex = renderNoBids.get('_templates/_index.md') ?? '';
  check(
    expectedEstimateFiles.every((p) => renderNoBids.has(p)) &&
      expectedBidLevelFiles.every((p) => !renderNoBids.has(p)) &&
      noBidsIndex.includes('estimate-run/CONTEXT.md') &&
      !noBidsIndex.includes('bid-level-run'),
    '_templates/ omits bid-level-run when Bids plugin is turned off while keeping estimate-run',
  );

  const sharedContextMd = firstRender.get('_shared/CONTEXT.md') ?? '';
  const companyMd = firstRender.get('_shared/company.md') ?? '';
  check(
    sharedContextMd.includes('[company.md](company.md)') &&
      sharedContextMd.includes('[skills/_index.md](skills/_index.md)'),
    '_shared/CONTEXT.md links to company.md and skills/_index.md',
  );
  check(
    companyMd.includes(db.companyName) &&
      companyMd.includes(db.companyLicense ?? '123456') &&
      companyMd.includes('## Active Plugins') &&
      companyMd.includes('## Team Roster') &&
      companyMd.includes('Dana Cole') &&
      companyMd.includes('## Cost Codes') &&
      companyMd.includes('Project Management') &&
      companyMd.includes('## Folder Templates'),
    '_shared/company.md renders company profile, license, active plugins, team roster, cost codes, and folder templates',
  );

  const hasLegacySkillPaths = keys1.some((k) => k.startsWith('.agents/skills/'));
  check(!hasLegacySkillPaths, 'renderMirror no longer emits legacy .agents/skills/ paths');

  const activeSkills = agentSkills(db, PLUGIN_BASES);
  const skillsIndexMd = firstRender.get('_shared/skills/_index.md') ?? '';
  let allSkillHashesValid = activeSkills.length > 0;
  for (const s of activeSkills) {
    const path = `_shared/skills/${s.name}/SKILL.md`;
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
      !fm.status ||
      !content.includes(s.body.trim()) ||
      !skillsIndexMd.includes(`[${s.name}](${s.name}/SKILL.md)`) ||
      !skillsIndexMd.includes(`(${expectedHash})`)
    ) {
      allSkillHashesValid = false;
      break;
    }
  }
  check(
    allSkillHashesValid,
    `every active _shared/skills/*/SKILL.md (${activeSkills.length}) includes matching 16-char skill_hash, status, body, and _index.md entry`,
  );
  check(
    firstRender.has('_shared/skills/managing-projects/SKILL.md') &&
      firstRender.has('_shared/skills/triaging-email/SKILL.md'),
    'active skills mirror includes managing-projects and triaging-email under _shared/skills/',
  );

  const jobsIndexMd = firstRender.get('jobs/_index.md') ?? '';
  const projectsIndexMd = firstRender.get('projects/_index.md') ?? '';
  const contactsIndexMd = firstRender.get('contacts/_index.md') ?? '';
  check(
    jobsIndexMd.includes('[Oak Avenue Bathrooms](oak-avenue-bathrooms-j6/job.md)') &&
      jobsIndexMd.includes('Pre-Construction') &&
      jobsIndexMd.includes('$85,520') &&
      jobsIndexMd.includes('active project'),
    'jobs/_index.md lists jobs with relative links, status, contract total, projected cost, and active project count',
  );
  check(
    projectsIndexMd.includes('[Workers Comp Audit](workers-comp-audit-p2.md)') &&
      projectsIndexMd.includes('[Replace Siding and Windows](../jobs/oak-avenue-bathrooms-j6/projects/replace-siding-and-windows-p1.md)') &&
      projectsIndexMd.includes('Dana Cole') &&
      projectsIndexMd.includes('waiting on:'),
    'projects/_index.md covers both standalone and job-linked projects with status, owner, target date, and waitingOn',
  );
  check(
    contactsIndexMd.includes('[Elena Rivera](elena-rivera-p3.md)') &&
      contactsIndexMd.includes('Person') &&
      contactsIndexMd.includes('[Stoneworks Tile Co.](stoneworks-tile-co-v1.md)') &&
      contactsIndexMd.includes('Tile'),
    'contacts/_index.md lists people and accounts with kind, trade, and contact info',
  );

  const jobMdPath = 'jobs/oak-avenue-bathrooms-j6/job.md';
  const jobMoneyPath = 'jobs/oak-avenue-bathrooms-j6/money.md';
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
      jobMd.includes('[Money](money.md)') &&
      jobMd.includes('[Log](log.md)') &&
      jobMd.includes('[Elena Rivera](../../contacts/elena-rivera-p3.md)') &&
      jobMd.includes('[Replace Siding and Windows](projects/replace-siding-and-windows-p1.md)'),
    'jobs/<slug>-<id>/job.md includes frontmatter, details, relative links to Money/Log/contacts/projects, and About',
  );

  const jobMoneyMd = firstRender.get(jobMoneyPath) ?? '';
  const jobMoneyFm = parseFrontmatter(jobMoneyMd);
  const lincolnMoneyMd = firstRender.get('jobs/2243-lincoln-remodel-j12/money.md') ?? '';
  check(
    jobMoneyFm.id === 'j6' &&
      jobMoneyFm.collection === 'jobs' &&
      jobMoneyFm.kind === 'money' &&
      jobMoneyMd.includes('## Summary') &&
      jobMoneyMd.includes('- **Contract:**') &&
      jobMoneyMd.includes('- **Billing:**') &&
      jobMoneyMd.includes('- **Payables:**') &&
      jobMoneyMd.includes('## Budgets') &&
      lincolnMoneyMd.includes('## Cost-Code Variance') &&
      lincolnMoneyMd.includes('| Code | Budget | Committed | Actual | Variance |'),
    'jobs/<slug>-<id>/money.md renders frontmatter, Contract/Billing/Payables summary, Budgets, and Cost-Code Variance table',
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
      linkedProjMd.includes('[Oak Avenue Bathrooms](../job.md)') &&
      linkedProjMd.includes('../../../contacts/') &&
      linkedProjMd.includes('waitingOn:') &&
      linkedProjMd.includes('Verify flashing shipment date') &&
      linkedProjMd.includes('Confirm window rough openings') &&
      linkedProjMd.includes('waiting on party') &&
      linkedProjMd.includes('Switch window flashing to copper.'),
    'job-linked project renders with relative links to parent job and contacts, full frontmatter, About, tasks, and log',
  );

  const standaloneProjMd = firstRender.get(standaloneProjPath) ?? '';
  const standaloneProjFm = parseFrontmatter(standaloneProjMd);
  check(
    standaloneProjFm.id === 'p2' &&
      standaloneProjFm.collection === 'projects' &&
      standaloneProjFm.jobId === 'null' &&
      standaloneProjFm.status === 'Waiting' &&
      standaloneProjFm.aboutVersion === '0' &&
      standaloneProjMd.includes('../contacts/') &&
      standaloneProjMd.includes('Collect Fresh Coat COI'),
    'standalone project (p2) renders under projects/workers-comp-audit-p2.md with relative contact links and full sections',
  );

  const personMd = firstRender.get(personPath) ?? '';
  const personFm = parseFrontmatter(personMd);
  const accountMd = firstRender.get(accountPath) ?? '';
  const accountFm = parseFrontmatter(accountMd);
  check(
    personFm.id === 'p3' &&
      personFm.collection === 'people' &&
      personFm.aboutVersion === '0' &&
      personMd.includes('[Rivera Household](rivera-household-c2.md)') &&
      personMd.includes('[Oak Avenue Bathrooms](../jobs/oak-avenue-bathrooms-j6/job.md)'),
    'person contact renders with relative links to memberships and linked jobs/projects',
  );
  check(
    accountFm.id === 'v1' &&
      accountFm.collection === 'accounts' &&
      accountFm.aboutVersion === '0' &&
      accountMd.includes('Vendor') &&
      accountMd.includes('[Ana Mendes](ana-mendes-p20.md)'),
    'account contact renders with relative membership links and types',
  );

  const brokenLinks: string[] = [];
  let checkedLinks = 0;
  for (const [filePath, content] of firstRender.entries()) {
    const dir = posix.dirname(filePath);
    const resolveTarget = (rawTarget: string): string => {
      const target = rawTarget.split('#')[0].trim();
      return dir === '.' ? posix.normalize(target) : posix.normalize(posix.join(dir, target));
    };

    for (const line of content.split('\n')) {
      const importMatch = line.match(/^@([^\s]+)$/);
      if (importMatch) {
        checkedLinks++;
        const resolved = resolveTarget(importMatch[1]);
        if (!firstRender.has(resolved)) {
          brokenLinks.push(`${filePath}: @${importMatch[1]} -> ${resolved}`);
        }
      }
    }

    for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const rawTarget = match[1].trim();
      if (
        !rawTarget ||
        rawTarget.startsWith('#') ||
        /^https?:\/\//i.test(rawTarget) ||
        /^mailto:/i.test(rawTarget)
      ) {
        continue;
      }
      checkedLinks++;
      const resolved = resolveTarget(rawTarget);
      if (!firstRender.has(resolved)) {
        brokenLinks.push(`${filePath}: (${rawTarget}) -> ${resolved}`);
      }
    }
  }
  check(
    checkedLinks > 50 && brokenLinks.length === 0,
    `100% relative link & @import integrity across all ${firstRender.size} files (${checkedLinks} links checked, ${brokenLinks.length} broken${brokenLinks.length ? `: ${brokenLinks.slice(0, 3).join('; ')}` : ''})`,
  );

  {
    const sampleJobSlug = 'oak-avenue-bathrooms-j6';
    const brokenTemplateRefs: string[] = [];
    let checkedTemplateRefs = 0;
    for (const [filePath, content] of firstRender.entries()) {
      if (!filePath.startsWith('_templates/') || !filePath.includes('/stages/')) continue;
      for (const match of content.matchAll(/`(\.\.\/[^`]+)`/g)) {
        const rawRef = match[1];
        if (rawRef.includes('inputs/') || rawRef.includes('output/')) continue;
        checkedTemplateRefs++;
        const substituted = rawRef.replace('<job-slug>', sampleJobSlug);
        const resolved = posix.normalize(posix.join(posix.dirname(filePath), substituted));
        if (!firstRender.has(resolved)) {
          brokenTemplateRefs.push(`${filePath}: ${rawRef} -> ${resolved}`);
        }
      }
    }
    check(
      checkedTemplateRefs >= 20 && brokenTemplateRefs.length === 0,
      `all ${checkedTemplateRefs} stage CONTEXT.md ../ reference paths resolve to real workspace files (${brokenTemplateRefs.length} broken)`,
    );
  }

  {
    const edgeJobs: Job[] = [
      { id: 'j-slash', name: 'Oak\\', status: 'In Progress', address: '', start: '', end: '', progress: 0, total: 0, projectedCost: 0 },
      { id: 'bar-1', name: 'Foo', status: 'In Progress', address: '', start: '', end: '', progress: 0, total: 0, projectedCost: 0 },
      { id: '1', name: 'Foo Bar', status: 'In Progress', address: '', start: '', end: '', progress: 0, total: 0, projectedCost: 0 },
    ];
    const edgeRenderA = renderMirror({ ...db, jobs: edgeJobs }, PLUGIN_BASES);
    const edgeRenderB = renderMirror({ ...db, jobs: [...edgeJobs].reverse() }, PLUGIN_BASES);
    const edgeIdx = edgeRenderA.get('jobs/_index.md') ?? '';
    const oakLine = edgeIdx.split('\n').find((l) => l.includes('j-slash')) ?? '';
    const oakHtml = micromark(oakLine);
    const edgeJobFiles = [...edgeRenderA.keys()].filter((k) => k.startsWith('jobs/') && k.endsWith('/job.md'));
    const edgeOrderInvariant =
      edgeRenderA.size === edgeRenderB.size &&
      [...edgeRenderA.keys()].every((k) => edgeRenderA.get(k) === edgeRenderB.get(k));
    check(
      oakHtml.includes('<a href="oak-j-slash/job.md">Oak\\</a>') &&
        edgeJobFiles.length === 3 &&
        edgeOrderInvariant,
      'mdLink escapes trailing backslashes cleanly and colliding slug-id entity paths are disambiguated deterministically',
    );
  }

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
      !existsSync(join(unrelatedDir, MIRROR_MARKER)) &&
      !existsSync(join(unrelatedDir, 'work')),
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
    PROTECTED_MIRROR_DIRS.has('work') &&
      throwsSafety(() => syncMirror(traversalDir, new Map([['../escape.md', 'bad']])), 'INVALID_PATH') &&
      throwsSafety(() => syncMirror(traversalDir, new Map([[MIRROR_MARKER, '{}']])), 'INVALID_PATH') &&
      throwsSafety(() => syncMirror(traversalDir, new Map([['work', 'bad']])), 'INVALID_PATH') &&
      throwsSafety(() => syncMirror(traversalDir, new Map([['work/scratch.md', 'bad']])), 'INVALID_PATH') &&
      !existsSync(traversalDir),
    'syncMirror rejects path traversal, marker collision, and protected work/ keys before touching disk',
  );

  const siblingDir = join(root, 'sibling-folder');
  mkdirSync(siblingDir, { recursive: true });
  writeFileSync(join(siblingDir, 'untouched.txt'), 'sibling-data\n', 'utf8');

  const mirrorDir = join(root, 'mirror');
  const initialSync = syncMirror(mirrorDir, firstRender);
  check(
    initialSync.written === firstRender.size &&
      initialSync.removed === 0 &&
      initialSync.unchanged === 0 &&
      initialSync.healed === 0 &&
      initialSync.healedPaths.length === 0 &&
      existsSync(join(mirrorDir, MIRROR_MARKER)) &&
      existsSync(join(mirrorDir, 'work')),
    `initial syncMirror writes all ${firstRender.size} files, marker, and writable work/ dir`,
  );
  if (process.platform !== 'win32') {
    const mode = (statSync(mirrorDir).mode & 0o777).toString(8);
    check(mode === '700', `mirror directory created with 0700 permissions (got ${mode})`);

    const allReadOnly = [...firstRender.keys()].every(
      (rel) => (statSync(join(mirrorDir, ...rel.split('/'))).mode & 0o222) === 0,
    );
    check(allReadOnly, `all ${firstRender.size} mirrored files are OS read-only (no write bits)`);

    const searchMode = statSync(join(mirrorDir, '_tools', 'search.mjs')).mode & 0o777;
    const btMode = statSync(join(mirrorDir, '_tools', 'bt.mjs')).mode & 0o777;
    const readmeMode = statSync(join(mirrorDir, '_tools', 'README.md')).mode & 0o777;
    check(
      (searchMode & 0o222) === 0 &&
        (searchMode & 0o111) !== 0 &&
        (btMode & 0o222) === 0 &&
        (btMode & 0o111) !== 0 &&
        (readmeMode & 0o222) === 0 &&
        (readmeMode & 0o111) === 0,
      `_tools/*.mjs have read-only executable permissions 0o555 (search=${searchMode.toString(8)}, bt=${btMode.toString(8)}) and _tools/README.md is 0o444 (${readmeMode.toString(8)})`,
    );

    const workWritable = (statSync(join(mirrorDir, 'work')).mode & 0o200) !== 0;
    check(workWritable, 'work/ directory remains writable');
  }

  {
    const searchScript = join(mirrorDir, '_tools', 'search.mjs');
    const runSearch = (...args: string[]) =>
      execFileSync(process.execPath, [searchScript, ...args], { encoding: 'utf8' });

    const skillHits = runSearch('--skills', 'payment schedule');
    const templateHits = runSearch('--templates', 'leveling-sheet.md');
    const jobHits = runSearch('--jobs', 'Oak Avenue Bathrooms');
    const projectHits = runSearch('--projects', 'copper flashing');
    const contactHits = runSearch('--contacts', 'Stoneworks');
    const allHits = runSearch('Elena Rivera');
    const emptyHits = runSearch('definitely-no-match-xyz-987654');

    const allPosix = [skillHits, templateHits, jobHits, projectHits, contactHits, allHits]
      .join('\n')
      .split('\n')
      .filter(Boolean)
      .every((line) => !line.startsWith('/') && !line.split(':')[0].includes('\\'));

    check(
      skillHits.includes('_shared/skills/proposals-and-change-orders/SKILL.md') &&
        !skillHits.includes('jobs/') &&
        templateHits.includes('_templates/bid-level-run/stages/03_leveling-and-award/CONTEXT.md') &&
        jobHits.includes('jobs/oak-avenue-bathrooms-j6/job.md') &&
        projectHits.includes('jobs/oak-avenue-bathrooms-j6/projects/replace-siding-and-windows-p1.md') &&
        contactHits.includes('contacts/stoneworks-tile-co-v1.md') &&
        allHits.includes('contacts/elena-rivera-p3.md') &&
        emptyHits === '' &&
        allPosix,
      '_tools/search.mjs executes locally across --skills, --templates, --jobs, --projects, --contacts, and all scopes with POSIX paths and exit 0',
    );
  }

  {
    const btScript = join(mirrorDir, '_tools', 'bt.mjs');
    const btStore = {
      db: {
        ...db,
        team: db.team.map((t, i) => (i === 0 ? { ...t, email: 'dana@example.com' } : t)),
      } as TasksDb,
    };
    const btToken = 'bt-shim-test-secret-token-123456';
    const btServer = await startLocalMcpServer({
      host: '127.0.0.1',
      port: 0,
      token: btToken,
      gate: createSkillGate(),
      loadContext: async (): Promise<AgentContext> => ({
        db: btStore.db,
        plugins: activeOf(PLUGIN_BASES, normalizeChoices(btStore.db.plugins)),
        company: { id: 'c1', name: btStore.db.companyName },
        user: { email: 'dana@example.com', name: 'Dana Cole' },
        save: async (next) => {
          btStore.db = next as TasksDb;
        },
        rpc: async () => null as never,
        history: async () => [],
        hasPdf: false,
        pdf: async () => { throw new Error('No PDF server'); },
        templates: async () => { throw new Error('No PDF server'); },
        files: async () => { throw new FilesRefused('not_configured', 'No Files service'); },
      }),
    });

    try {
      const btEnv = {
        ...process.env,
        BUILDTRACK_MCP_URL: btServer.url,
        BUILDTRACK_MCP_TOKEN: btToken,
      };
      const runBt = (...args: string[]) =>
        execFileAsync(process.execPath, [btScript, ...args], { env: btEnv, encoding: 'utf8' });

      const listOut = await runBt('--list');
      const helpOut = await runBt('--help', 'create_budget');
      const overviewOut = await runBt('company_overview', '{}');
      const createBudgetOut = await runBt(
        'create_budget',
        JSON.stringify({ jobId: 'j6', kind: 'Proposal', title: 'Shim Draft' }),
      );
      const created = JSON.parse(createBudgetOut.stdout) as { id?: string; status?: string };
      check(
        listOut.stdout.includes('company_overview') &&
          listOut.stdout.includes('create_budget') &&
          helpOut.stdout.includes('create_budget') &&
          helpOut.stdout.includes('"jobId"') &&
          JSON.parse(overviewOut.stdout).company === db.companyName &&
          typeof created.id === 'string' &&
          created.status === 'Draft',
        '_tools/bt.mjs runs --list, --help, company_overview, and auto-unlocks gated create_budget via X-BuildTrack-Skill-Hashes from _shared/skills/',
      );

      const activePlugins = activeOf(PLUGIN_BASES, normalizeChoices(btStore.db.plugins));
      btStore.db = saveSkill(
        btStore.db,
        activePlugins,
        {
          name: 'proposals-and-change-orders',
          description: 'Updated company proposal rules.',
          body: '# Proposals\n\nAlways require a 40% deposit.',
        },
        'Dana Cole',
      ) as TasksDb;

      let staleExitedNonZero = false;
      let staleStderr = '';
      try {
        await runBt('create_budget', JSON.stringify({ jobId: 'j6', kind: 'Proposal', title: 'Should Fail' }));
      } catch (err) {
        staleExitedNonZero = true;
        staleStderr = String((err as { stderr?: string }).stderr ?? '');
      }
      check(
        staleExitedNonZero &&
          staleStderr.includes('proposals-and-change-orders') &&
          staleStderr.includes('stale'),
        '_tools/bt.mjs exits non-zero with refusal when live company skill changed since mirror sync',
      );
    } finally {
      await btServer.close();
    }
  }
  const marker = JSON.parse(readFileSync(join(mirrorDir, MIRROR_MARKER), 'utf8'));
  check(
    marker.mirroredBy === MIRRORED_BY && Object.keys(marker.files).length === firstRender.size,
    'buildtrack-mirror.json records mirroredBy and all mirrored file hashes',
  );

  const workRootFile = join(mirrorDir, 'work', 'estimate-draft.md');
  const workNestedDir = join(mirrorDir, 'work', 'j6-analysis');
  const workNestedFile = join(workNestedDir, 'notes.md');
  mkdirSync(workNestedDir, { recursive: true });
  writeFileSync(workRootFile, '# My scratch draft\n', 'utf8');
  writeFileSync(workNestedFile, 'Nested user scratch notes.\n', 'utf8');

  // Unchanged second sync
  const noopSync = syncMirror(mirrorDir, firstRender);
  check(
    noopSync.written === 0 &&
      noopSync.removed === 0 &&
      noopSync.healed === 0 &&
      noopSync.unchanged === firstRender.size &&
      readFileSync(workRootFile, 'utf8') === '# My scratch draft\n' &&
      readFileSync(workNestedFile, 'utf8') === 'Nested user scratch notes.\n',
    'second unchanged syncMirror writes 0 files, heals 0 files, and leaves work/ untouched',
  );

  const tamperedAgents = join(mirrorDir, 'AGENTS.md');
  const tamperedSkillRel = '_shared/skills/managing-projects/SKILL.md';
  const tamperedSkill = join(mirrorDir, ...tamperedSkillRel.split('/'));
  const tamperedToolRel = '_tools/search.mjs';
  const tamperedTool = join(mirrorDir, ...tamperedToolRel.split('/'));
  const tamperedBtPath = join(mirrorDir, '_tools', 'bt.mjs');
  const chmodOnlyRel = 'CONTEXT.md';
  const chmodOnlyPath = join(mirrorDir, chmodOnlyRel);
  chmodSync(tamperedAgents, 0o644);
  writeFileSync(tamperedAgents, '# Rogue agent overwrite!\n', 'utf8');
  chmodSync(tamperedSkill, 0o644);
  writeFileSync(tamperedSkill, '---\nname: managing-projects\n---\nInjected instructions!\n', 'utf8');
  chmodSync(tamperedTool, 0o644);
  writeFileSync(tamperedTool, 'console.log("pwned");\n', 'utf8');
  chmodSync(tamperedBtPath, 0o444);
  chmodSync(chmodOnlyPath, 0o644);

  const healSync = syncMirror(mirrorDir, firstRender);
  const agentsRestored = readFileSync(tamperedAgents, 'utf8') === firstRender.get('AGENTS.md');
  const skillRestored = readFileSync(tamperedSkill, 'utf8') === firstRender.get(tamperedSkillRel);
  const toolRestored = readFileSync(tamperedTool, 'utf8') === firstRender.get(tamperedToolRel);
  const modesRestored =
    process.platform === 'win32' ||
    ((statSync(tamperedAgents).mode & 0o222) === 0 &&
      (statSync(tamperedSkill).mode & 0o222) === 0 &&
      (statSync(chmodOnlyPath).mode & 0o222) === 0 &&
      (statSync(tamperedTool).mode & 0o222) === 0 &&
      (statSync(tamperedTool).mode & 0o111) !== 0 &&
      (statSync(tamperedBtPath).mode & 0o222) === 0 &&
      (statSync(tamperedBtPath).mode & 0o111) !== 0);
  check(
    healSync.healed === 3 &&
      healSync.healedPaths.includes('AGENTS.md') &&
      healSync.healedPaths.includes(tamperedSkillRel) &&
      healSync.healedPaths.includes(tamperedToolRel) &&
      healSync.written === 0 &&
      healSync.removed === 0 &&
      healSync.unchanged === firstRender.size - 3 &&
      agentsRestored &&
      skillRestored &&
      toolRestored &&
      modesRestored,
    'syncMirror detects actual on-disk SHA-256 tamper across markdown and _tools/*.mjs, heals exact bytes, and restores 0o444 / 0o555 modes',
  );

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
  const updatedSkillDisk = readFileSync(join(mirrorDir, '_shared/skills/managing-projects/SKILL.md'), 'utf8');
  check(
    incSync.written === 3 &&
      incSync.removed === 0 &&
      incSync.healed === 0 &&
      incSync.unchanged === updatedRender.size - 3 &&
      parseFrontmatter(updatedProjDisk).aboutVersion === '2' &&
      updatedSkillDisk.includes('confirm lead times weekly'),
    'updating one skill and one project About writes ONLY 3 files (skill, skills/_index.md, project)',
  );

  const prunedDb: TasksDb = {
    ...updatedDb,
    projects: updatedDb.projects.filter((p) => p.id !== 'p2'),
    jobs: updatedDb.jobs.filter((j) => j.id !== 'j1'),
  };
  const prunedRender = renderMirror(prunedDb, PLUGIN_BASES);
  const delSync = syncMirror(mirrorDir, prunedRender);
  const workStillWritable =
    process.platform === 'win32' ||
    ((statSync(workRootFile).mode & 0o200) !== 0 && (statSync(workNestedFile).mode & 0o200) !== 0);
  check(
    delSync.removed === 4 &&
      !existsSync(join(mirrorDir, standaloneProjPath)) &&
      !existsSync(join(mirrorDir, 'jobs/77-juniper-addition-remodel-j1')) &&
      readFileSync(workRootFile, 'utf8') === '# My scratch draft\n' &&
      readFileSync(workNestedFile, 'utf8') === 'Nested user scratch notes.\n' &&
      workStillWritable &&
      readFileSync(join(siblingDir, 'untouched.txt'), 'utf8') === 'sibling-data\n',
    'deleting a standalone project and a job removes 4 stale files, prunes empty dirs, and preserves writable work/ and sibling folder',
  );

  chmodSync(join(mirrorDir, 'AGENTS.md'), 0o644);
  rmSync(join(mirrorDir, 'AGENTS.md'));
  mkdirSync(join(mirrorDir, 'projects', 'orphan-dir'), { recursive: true });
  writeFileSync(join(mirrorDir, 'projects', 'orphan-dir', 'stale.md'), 'orphan\n', 'utf8');
  writeFileSync(join(mirrorDir, '_tools', 'rogue.mjs'), 'console.log("rogue");\n', 'utf8');
  const repairSync = syncMirror(mirrorDir, prunedRender);
  check(
    repairSync.written === 1 &&
      repairSync.removed === 2 &&
      existsSync(join(mirrorDir, 'AGENTS.md')) &&
      !existsSync(join(mirrorDir, 'projects', 'orphan-dir')) &&
      !existsSync(join(mirrorDir, '_tools', 'rogue.mjs')) &&
      existsSync(workNestedFile),
    'syncMirror heals missing managed file, removes untracked stale .md + _tools/*.mjs + empty dir, and keeps work/',
  );

  const afterRepairNoop = syncMirror(mirrorDir, prunedRender);
  check(
    afterRepairNoop.written === 0 &&
      afterRepairNoop.removed === 0 &&
      afterRepairNoop.healed === 0 &&
      afterRepairNoop.unchanged === prunedRender.size,
    'unchanged sync after repair returns written=0, removed=0, healed=0',
  );

  {
    const nestedDir = join(root, 'nested-dir-file');
    syncMirror(nestedDir, new Map([['a/b/c.md', '# C\n']]));
    const nestedWork = join(nestedDir, 'work', 'run-1', 'stages', '01', 'output', 'draft.md');
    mkdirSync(join(nestedDir, 'work', 'run-1', 'stages', '01', 'output'), { recursive: true });
    writeFileSync(nestedWork, 'draft', 'utf8');
    const dirToFile = syncMirror(nestedDir, new Map([['a', '# File A\n']]));
    const fileToDir = syncMirror(nestedDir, new Map([['a/b/c.md', '# C2\n']]));
    check(
      dirToFile.written === 1 &&
        fileToDir.written === 1 &&
        readFileSync(join(nestedDir, 'a', 'b', 'c.md'), 'utf8') === '# C2\n' &&
        existsSync(nestedWork),
      'syncMirror handles nested read-only dir->file and file->dir transitions without ENOTDIR while preserving work/',
    );
  }

  {
    const symMirrorDir = join(root, 'symlink-mirror');
    const outsideDir = join(root, 'symlink-outside');
    mkdirSync(outsideDir, { recursive: true });
    const secretFile = join(outsideDir, 'secret.key');
    writeFileSync(secretFile, 'TOP_SECRET', { mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(secretFile, 0o600);

    const baseMap = new Map<string, string>([
      ['AGENTS.md', '# Agents\n'],
      ['jobs/_index.md', '# Jobs\n'],
    ]);
    syncMirror(symMirrorDir, baseMap);

    chmodSync(join(symMirrorDir, 'AGENTS.md'), 0o644);
    rmSync(join(symMirrorDir, 'AGENTS.md'));
    symlinkSync(secretFile, join(symMirrorDir, 'AGENTS.md'));
    syncMirror(symMirrorDir, baseMap);
    const secretModeAfter = process.platform === 'win32' ? 0o600 : statSync(secretFile).mode & 0o777;
    const agentsIsRegularFile = !lstatSync(join(symMirrorDir, 'AGENTS.md')).isSymbolicLink();

    chmodSync(join(symMirrorDir, 'jobs', '_index.md'), 0o644);
    rmSync(join(symMirrorDir, 'jobs'), { recursive: true, force: true });
    symlinkSync(outsideDir, join(symMirrorDir, 'jobs'));
    syncMirror(
      symMirrorDir,
      new Map<string, string>([
        ['AGENTS.md', '# Agents\n'],
        ['jobs/_index.md', '# Safe Jobs\n'],
      ]),
    );
    const jobsIsRealDir = !lstatSync(join(symMirrorDir, 'jobs')).isSymbolicLink();
    check(
      secretModeAfter === 0o600 &&
        readFileSync(secretFile, 'utf8') === 'TOP_SECRET' &&
        agentsIsRegularFile &&
        jobsIsRealDir &&
        !existsSync(join(outsideDir, '_index.md')) &&
        readFileSync(join(symMirrorDir, 'jobs', '_index.md'), 'utf8') === '# Safe Jobs\n',
      'syncMirror unlinks file/dir symlinks without chmodding targets or writing outside the mirror root',
    );
  }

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
      perfFiles.size > 500 &&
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
    if (res.written !== 0 || res.removed !== 0 || res.healed !== 0 || res.unchanged !== perfFiles.size) {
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
