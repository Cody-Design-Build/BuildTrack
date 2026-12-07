// Tests CRM contact-based email auto-linking:
// - pure resolution (desktop/src/mail/crm-autolink.ts)
// - tombstone checking (desktop/src/db.ts -> isLinkTombstoned)
// - live ingest (desktop/src/mail/sync.ts -> syncMailAccount with crmDb)
// - idempotent backfill (applyCrmAutoLinksToLocalDb)
// - IPC / Companion RPC wiring (runCrmAutoLinkNow + crmAutoLinkEnabled setting)
// Run with `node scripts/agent-test.mjs scripts/crm-autolink.test.ts`.
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import {
  applyCrmAutoLinksToLocalDb,
  crmLinksFingerprint,
  resolveCrmAutoLinks,
} from '../desktop/src/mail/crm-autolink';
import type { MailProvider, SyncedMailMessage, SyncedMailThread } from '../desktop/src/mail/provider';
import { syncMailAccount } from '../desktop/src/mail/sync';
import type { Db } from '../src/data';
import type { TasksDb } from '../src/plugins/tasks/types';
import { seed } from '../src/seed';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

function makeTestDb(): TasksDb {
  const base = seed() as TasksDb;
  return {
    ...base,
    team: [
      { id: 'u1', name: 'David Cody', initials: 'DC', color: '#ea580c', email: 'david@codydesignbuild.com' },
      { id: 'u2', name: 'Jordan Ellis', initials: 'JE', color: '#e11d48', email: 'jordan@codydesignbuild.com' },
    ],
    people: [
      { id: 'p-james', firstName: 'James', lastName: 'Steiner', email: 'james@steiner.example', phone: '', address: '', notes: '' },
      { id: 'p-casey', firstName: 'Casey', lastName: 'Steiner', email: 'casey@steiner.example', phone: '', address: '', notes: '' },
      { id: 'p-ana', firstName: 'Ana', lastName: 'Mendes', email: 'ana@stoneworks.example', phone: '', address: '', notes: '' },
      { id: 'p-sub', firstName: 'Rick', lastName: 'Vega', email: 'rick@multijob.example', phone: '', address: '', notes: '' },
      { id: 'p-proj', firstName: 'Nina', lastName: 'Park', email: 'nina@designer.example', phone: '', address: '', notes: '' },
      { id: 'p-old', firstName: 'Omar', lastName: 'Chen', email: 'omar@completed.example', phone: '', address: '', notes: '' },
      { id: 'p-mixed', firstName: 'Priya', lastName: 'Nair', email: 'priya@mixed.example', phone: '', address: '', notes: '' },
      { id: 'p-team-dup', firstName: 'Jordan', lastName: 'Ellis', email: 'jordan@codydesignbuild.com', phone: '', address: '', notes: '' },
    ],
    accounts: [
      { id: 'a-stoneworks', name: 'Stoneworks Tile Co.', types: ['Subcontractor'], phone: '', email: 'office@stoneworks.example', address: '', notes: '', color: '#0284c7' },
      { id: 'a-direct', name: 'Brightline Electric', types: ['Subcontractor'], phone: '', email: 'bids@brightline.example', address: '', notes: '', color: '#ca8a04' },
    ],
    memberships: [
      { id: 'm1', personId: 'p-ana', accountId: 'a-stoneworks', title: 'Estimator', primary: true },
    ],
    jobs: [
      { id: 'j-steiner', name: 'Steiner Remodel', address: '100 Steiner St', status: 'In Progress', total: 0, projectedCost: 0, start: '2026-01-01', end: '2026-12-31', progress: 30 },
      { id: 'j-oak', name: 'Oak Avenue', address: '40 Oak Ave', status: 'Pre-Construction', total: 0, projectedCost: 0, start: '2026-01-01', end: '2026-12-31', progress: 10 },
      { id: 'j-elm', name: 'Elm St ADU', address: '1448 Elm St', status: 'Estimating', total: 0, projectedCost: 0, start: '2026-01-01', end: '2026-12-31', progress: 0 },
      { id: 'j-short', name: 'ADU', address: '99 Short Way', status: 'In Progress', total: 0, projectedCost: 0, start: '2026-01-01', end: '2026-12-31', progress: 0 },
      { id: 'j-done', name: 'Completed Bath', address: '12 Old Rd', status: 'Completed', total: 0, projectedCost: 0, start: '2025-01-01', end: '2025-06-01', progress: 100 },
    ],
    jobLinks: [
      { id: 'jl1', jobId: 'j-steiner', partyId: 'p-james', role: 'Customer' },
      { id: 'jl2', jobId: 'j-steiner', partyId: 'p-casey', role: 'Customer' },
      { id: 'jl3', jobId: 'j-oak', partyId: 'a-stoneworks', role: 'Subcontractor' },
      { id: 'jl4', jobId: 'j-steiner', partyId: 'p-sub', role: 'Subcontractor' },
      { id: 'jl5', jobId: 'j-oak', partyId: 'p-sub', role: 'Subcontractor' },
      { id: 'jl6', jobId: 'j-elm', partyId: 'p-sub', role: 'Subcontractor' },
      { id: 'jl7', jobId: 'j-done', partyId: 'p-old', role: 'Customer' },
      { id: 'jl8', jobId: 'j-oak', partyId: 'p-mixed', role: 'Customer' },
      { id: 'jl9', jobId: 'j-done', partyId: 'p-mixed', role: 'Customer' },
      { id: 'jl10', jobId: 'j-elm', partyId: 'a-direct', role: 'Subcontractor' },
      { id: 'jl11', jobId: 'j-steiner', partyId: 'p-team-dup', role: 'Other' },
    ],
    projects: [
      {
        id: 'proj-tile',
        name: 'Oak Tile Package',
        jobId: 'j-oak',
        status: 'Active',
        ownerId: 'u1',
        targetDate: '2026-12-15',
        created: '2026-11-01',
        updated: '2026-11-10',
      },
      {
        id: 'proj-done',
        name: 'Old Tile Package',
        jobId: 'j-oak',
        status: 'Done',
        ownerId: 'u1',
        targetDate: '2026-10-01',
        created: '2026-09-01',
        updated: '2026-10-01',
      },
    ],
    projectLinks: [
      { id: 'pl1', projectId: 'proj-tile', partyId: 'p-proj', role: 'Designer' },
      { id: 'pl2', projectId: 'proj-done', partyId: 'p-proj', role: 'Designer' },
    ],
    tasks: [],
  };
}

function makeFakeProvider(
  batches: Array<{ threads: SyncedMailThread[]; messages: SyncedMailMessage[]; nextCursor: string }>,
): MailProvider {
  let idx = 0;
  return {
    kind: 'imap',
    async syncChanges() {
      const batch = batches[Math.min(idx, batches.length - 1)];
      idx++;
      return batch;
    },
    async sendReply() {
      throw new Error('not used in test');
    },
  };
}

const hasLink = (
  links: ReadonlyArray<{ collection: string; recordId: string }>,
  collection: string,
  recordId: string,
): boolean => links.some((l) => l.collection === collection && l.recordId === recordId);

const db = makeTestDb();

// 1. Single-job contact (inbound AND outbound) -> links people + jobs
{
  const inbound = resolveCrmAutoLinks(
    db,
    {
      subject: 'Kitchen cabinets question',
      messages: [
        {
          fromAddr: 'James Steiner <james@steiner.example>',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(inbound.links, 'people', 'p-james') &&
      hasLink(inbound.links, 'jobs', 'j-steiner') &&
      !inbound.ambiguousJobs &&
      inbound.matchedPeopleIds.includes('p-james'),
    'single-job contact inbound links people + jobs',
    JSON.stringify(inbound),
  );

  const outbound = resolveCrmAutoLinks(
    db,
    {
      subject: 'Sending updated schedule',
      messages: [
        {
          fromAddr: 'David Cody <david@codydesignbuild.com>',
          toAddrs: ['James Steiner <james@steiner.example>'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(outbound.links, 'people', 'p-james') &&
      hasLink(outbound.links, 'jobs', 'j-steiner') &&
      !outbound.ambiguousJobs,
    'single-job contact outbound links people + jobs',
    JSON.stringify(outbound),
  );
}

// 2. Two contacts on the same job (James & Casey -> Steiner) -> links both people + jobs
{
  const res = resolveCrmAutoLinks(
    db,
    {
      subject: 'Lighting fixtures',
      messages: [
        {
          fromAddr: 'james@steiner.example',
          toAddrs: ['david@codydesignbuild.com'],
          ccAddrs: ['Casey Steiner <casey@steiner.example>'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(res.links, 'people', 'p-james') &&
      hasLink(res.links, 'people', 'p-casey') &&
      hasLink(res.links, 'jobs', 'j-steiner') &&
      res.links.filter((l) => l.collection === 'jobs').length === 1 &&
      !res.ambiguousJobs,
    'two contacts on the same job link both people and the single job',
    JSON.stringify(res),
  );
}

// 3. Account membership -> jobLinks -> links people + jobs (and direct account match without person)
{
  const viaMembership = resolveCrmAutoLinks(
    db,
    {
      subject: 'Tile delivery timing',
      messages: [
        {
          fromAddr: 'Ana Mendes <ana@stoneworks.example>',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(viaMembership.links, 'people', 'p-ana') &&
      hasLink(viaMembership.links, 'jobs', 'j-oak') &&
      !viaMembership.ambiguousJobs,
    'person matched via account membership links person + account job',
    JSON.stringify(viaMembership),
  );

  const directAccount = resolveCrmAutoLinks(
    db,
    {
      subject: 'Electrical bid follow-up',
      messages: [
        {
          fromAddr: 'bids@brightline.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(directAccount.links, 'jobs', 'j-elm') && !directAccount.ambiguousJobs,
    'directly-matched account without a person links account job',
    JSON.stringify(directAccount),
  );
}

// 4. projectLinks -> links people + active projects + parent jobs (ignores Done projects)
{
  const res = resolveCrmAutoLinks(
    db,
    {
      subject: 'Grout color sample',
      messages: [
        {
          fromAddr: 'nina@designer.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(res.links, 'people', 'p-proj') &&
      hasLink(res.links, 'projects', 'proj-tile') &&
      !hasLink(res.links, 'projects', 'proj-done') &&
      hasLink(res.links, 'jobs', 'j-oak') &&
      !res.ambiguousJobs,
    'projectLinks links person + active project + parent job (skips Done projects)',
    JSON.stringify(res),
  );
}

// 5. Multi-job contact (3 active jobs) -> links people, ambiguousJobs=true, does NOT guess a job
{
  const res = resolveCrmAutoLinks(
    db,
    {
      subject: 'Updated invoice attached',
      messages: [
        {
          fromAddr: 'rick@multijob.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(res.links, 'people', 'p-sub') &&
      res.links.filter((l) => l.collection === 'jobs').length === 0 &&
      res.ambiguousJobs === true &&
      res.candidateJobIds.length === 3,
    'multi-job contact (3 active jobs) links person only and marks ambiguousJobs=true',
    JSON.stringify(res),
  );
}

// 6. Multi-job sub + single-job homeowner on same thread -> intersection resolves to 1 shared job
{
  const res = resolveCrmAutoLinks(
    db,
    {
      subject: 'Site walkthrough Tuesday',
      messages: [
        {
          fromAddr: 'rick@multijob.example',
          toAddrs: ['david@codydesignbuild.com', 'james@steiner.example'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(res.links, 'people', 'p-sub') &&
      hasLink(res.links, 'people', 'p-james') &&
      hasLink(res.links, 'jobs', 'j-steiner') &&
      res.links.filter((l) => l.collection === 'jobs').length === 1 &&
      !res.ambiguousJobs,
    'multi-job sub + single-job homeowner intersects to the single shared job',
    JSON.stringify(res),
  );
}

// 7. Multi-job sub with job name in thread subject -> word-boundary resolves to that 1 job
{
  const matched = resolveCrmAutoLinks(
    db,
    {
      subject: 'Re: Oak Avenue - framing schedule',
      messages: [
        {
          fromAddr: 'rick@multijob.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(matched.links, 'people', 'p-sub') &&
      hasLink(matched.links, 'jobs', 'j-oak') &&
      !matched.ambiguousJobs,
    'multi-job sub disambiguated by exact job name in thread subject',
    JSON.stringify(matched),
  );

  // Ambiguous subject mentioning two candidate jobs must NOT guess
  const twoMatches = resolveCrmAutoLinks(
    db,
    {
      subject: 'Oak Avenue and Elm St ADU quotes',
      messages: [
        {
          fromAddr: 'rick@multijob.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    twoMatches.links.filter((l) => l.collection === 'jobs').length === 0 &&
      twoMatches.ambiguousJobs === true,
    'subject matching multiple candidate jobs stays ambiguous',
    JSON.stringify(twoMatches),
  );

  // Short (<4 char) job name must NOT match subject
  const dbWithShortJob: TasksDb = {
    ...db,
    jobLinks: [...db.jobLinks, { id: 'jl-short', jobId: 'j-short', partyId: 'p-sub', role: 'Subcontractor' }],
  };
  const shortMatch = resolveCrmAutoLinks(
    dbWithShortJob,
    {
      subject: 'ADU permit note',
      messages: [
        {
          fromAddr: 'rick@multijob.example',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    shortMatch.links.filter((l) => l.collection === 'jobs').length === 0 &&
      shortMatch.ambiguousJobs === true,
    'short (<4 char) job name is ignored for subject disambiguation',
    JSON.stringify(shortMatch),
  );
}

// 8. Completed job fallback vs active job preference
{
  const onlyCompleted = resolveCrmAutoLinks(
    db,
    {
      subject: 'Warranty question',
      messages: [{ fromAddr: 'omar@completed.example', toAddrs: ['david@codydesignbuild.com'] }],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(onlyCompleted.links, 'people', 'p-old') &&
      hasLink(onlyCompleted.links, 'jobs', 'j-done') &&
      !onlyCompleted.ambiguousJobs,
    'contact with only 1 completed job links that completed job',
    JSON.stringify(onlyCompleted),
  );

  const oneActiveOneCompleted = resolveCrmAutoLinks(
    db,
    {
      subject: 'Schedule check',
      messages: [{ fromAddr: 'priya@mixed.example', toAddrs: ['david@codydesignbuild.com'] }],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    hasLink(oneActiveOneCompleted.links, 'people', 'p-mixed') &&
      hasLink(oneActiveOneCompleted.links, 'jobs', 'j-oak') &&
      !hasLink(oneActiveOneCompleted.links, 'jobs', 'j-done') &&
      !oneActiveOneCompleted.ambiguousJobs,
    'contact with 1 active + 1 completed job links the active job unambiguously',
    JSON.stringify(oneActiveOneCompleted),
  );
}

// 9. Internal team member email excluded from triggering person or job links
{
  const internalOnly = resolveCrmAutoLinks(
    db,
    {
      subject: 'Internal payroll note',
      messages: [
        {
          fromAddr: 'Jordan Ellis <jordan@codydesignbuild.com>',
          toAddrs: ['david@codydesignbuild.com'],
        },
      ],
    },
    { excludeEmails: ['david@codydesignbuild.com'] },
  );
  check(
    internalOnly.links.length === 0 &&
      internalOnly.matchedPeopleIds.length === 0 &&
      internalOnly.candidateJobIds.length === 0,
    'internal team member email is excluded even if email also exists in db.people',
    JSON.stringify(internalOnly),
  );
}

// 10. crmLinksFingerprint stability and change detection
{
  const fp1 = crmLinksFingerprint(db);
  const fp2 = crmLinksFingerprint({
    ...db,
    people: [...db.people].reverse(),
    jobLinks: [...db.jobLinks].reverse(),
  });
  const fpChanged = crmLinksFingerprint({
    ...db,
    jobLinks: [...db.jobLinks, { id: 'jl-new', jobId: 'j-oak', partyId: 'p-james', role: 'Customer' }],
  });
  check(fp1 === fp2, 'crmLinksFingerprint is deterministic regardless of array order');
  check(fp1 !== fpChanged, 'crmLinksFingerprint changes when jobLinks change');
}

// 11 & 12 & 13. Tombstones, live syncMailAccount ingest, and idempotent applyCrmAutoLinksToLocalDb backfill
{
  const localDb = openLocalDb(':memory:');
  try {
    const provider = makeFakeProvider([
      {
        nextCursor: 'c1',
        threads: [
          { threadId: 't-james', subject: 'Cabinets check', lastDate: '2026-12-01T10:00:00.000Z' },
          { threadId: 't-sub-ambig', subject: 'General question', lastDate: '2026-12-01T11:00:00.000Z' },
          { threadId: 't-ignored', subject: 'Promo newsletter', lastDate: '2026-12-01T12:00:00.000Z', ignored: true },
        ],
        messages: [
          {
            messageId: 'm-1',
            sourceRef: 'email:m1',
            threadId: 't-james',
            fromAddr: 'James Steiner <james@steiner.example>',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-01T10:00:00.000Z',
            direction: 'inbound',
            snippet: 'Checking cabinets',
            bodyText: 'Checking cabinets',
            attachments: [],
          },
          {
            messageId: 'm-2',
            sourceRef: 'email:m2',
            threadId: 't-sub-ambig',
            fromAddr: 'rick@multijob.example',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-01T11:00:00.000Z',
            direction: 'inbound',
            snippet: 'Quick question',
            bodyText: 'Quick question',
            attachments: [],
          },
          {
            messageId: 'm-3',
            sourceRef: 'email:m3',
            threadId: 't-ignored',
            fromAddr: 'james@steiner.example',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-01T12:00:00.000Z',
            direction: 'inbound',
            snippet: 'Ignored',
            bodyText: 'Ignored',
            attachments: [],
          },
        ],
      },
      // Second sync batch: James gets cc'd on t-sub-ambig (narrowing multi-job sub to j-steiner!)
      // and a new message arrives on t-james AFTER the user manually unlinked j-steiner from t-james.
      {
        nextCursor: 'c2',
        threads: [
          { threadId: 't-james', subject: 'Cabinets check', lastDate: '2026-12-02T10:00:00.000Z' },
          { threadId: 't-sub-ambig', subject: 'General question', lastDate: '2026-12-02T11:00:00.000Z' },
        ],
        messages: [
          {
            messageId: 'm-4',
            sourceRef: 'email:m4',
            threadId: 't-james',
            fromAddr: 'james@steiner.example',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-02T10:00:00.000Z',
            direction: 'inbound',
            snippet: 'Follow up',
            bodyText: 'Follow up',
            attachments: [],
          },
          {
            messageId: 'm-5',
            sourceRef: 'email:m5',
            threadId: 't-sub-ambig',
            fromAddr: 'david@codydesignbuild.com',
            toAddrs: ['rick@multijob.example'],
            ccAddrs: ['james@steiner.example'],
            date: '2026-12-02T11:00:00.000Z',
            direction: 'outbound',
            snippet: 'Looping in James',
            bodyText: 'Looping in James',
            attachments: [],
          },
        ],
      },
    ]);

    await syncMailAccount(
      localDb,
      provider,
      { id: 'acct-1', email: 'david@codydesignbuild.com' },
      undefined,
      { crmDb: db, crmAutoLinkEnabled: true },
    );

    const jamesLinks1 = localDb.listThreadLinks('t-james');
    const subLinks1 = localDb.listThreadLinks('t-sub-ambig');
    const ignoredLinks1 = localDb.listThreadLinks('t-ignored');

    check(
      hasLink(jamesLinks1, 'people', 'p-james') && hasLink(jamesLinks1, 'jobs', 'j-steiner'),
      'syncMailAccount live-links single-job thread to person + job',
      JSON.stringify(jamesLinks1),
    );
    check(
      hasLink(subLinks1, 'people', 'p-sub') && !subLinks1.some((l) => l.collection === 'jobs'),
      'syncMailAccount live-links multi-job thread to person only without guessing job',
      JSON.stringify(subLinks1),
    );
    check(
      ignoredLinks1.length === 0,
      'syncMailAccount does not CRM auto-link ignored threads',
      JSON.stringify(ignoredLinks1),
    );

    // Manually unlink j-steiner from t-james -> writes tombstone
    localDb.unlinkThreadRecord('t-james', 'jobs', 'j-steiner');
    check(
      localDb.isLinkTombstoned('t-james', 'jobs', 'j-steiner') === true,
      'isLinkTombstoned returns true after unlinkThreadRecord',
    );
    check(
      localDb.isLinkTombstoned('t-james', 'people', 'p-james') === false,
      'isLinkTombstoned returns false for still-linked records',
    );

    // Backfill must respect the tombstone and NOT re-link j-steiner to t-james
    const backfillAfterUnlink = applyCrmAutoLinksToLocalDb(localDb, db, {
      accountEmails: ['david@codydesignbuild.com'],
    });
    const jamesLinksAfterBackfill = localDb.listThreadLinks('t-james');
    check(
      !hasLink(jamesLinksAfterBackfill, 'jobs', 'j-steiner') &&
        backfillAfterUnlink.linksAdded === 0,
      'applyCrmAutoLinksToLocalDb respects unlinkThreadRecord tombstone',
      JSON.stringify({ backfillAfterUnlink, jamesLinksAfterBackfill }),
    );

    // Live sync batch 2: new reply on t-james must STILL respect tombstone;
    // reply adding James on t-sub-ambig combines with previous Rick message and intersects to j-steiner!
    await syncMailAccount(
      localDb,
      provider,
      { id: 'acct-1', email: 'david@codydesignbuild.com' },
      undefined,
      { crmDb: db, crmAutoLinkEnabled: true },
    );

    const jamesLinks2 = localDb.listThreadLinks('t-james');
    const subLinks2 = localDb.listThreadLinks('t-sub-ambig');
    check(
      !hasLink(jamesLinks2, 'jobs', 'j-steiner'),
      'syncMailAccount respects unlinkThreadRecord tombstone on subsequent replies',
      JSON.stringify(jamesLinks2),
    );
    check(
      hasLink(subLinks2, 'people', 'p-sub') &&
        hasLink(subLinks2, 'people', 'p-james') &&
        hasLink(subLinks2, 'jobs', 'j-steiner'),
      'syncMailAccount combines previous and new messages to intersect multi-job thread to 1 job',
      JSON.stringify(subLinks2),
    );

    // Re-linking manually clears the tombstone
    localDb.linkThreadRecord('t-james', 'jobs', 'j-steiner');
    check(
      localDb.isLinkTombstoned('t-james', 'jobs', 'j-steiner') === false,
      'manual linkThreadRecord clears tombstone',
    );

    // Backfill test on pre-existing unlinked threads (when synced with crmAutoLinkEnabled: false)
    const providerDisabled = makeFakeProvider([
      {
        nextCursor: 'c3',
        threads: [
          { threadId: 't-ana', subject: 'Stoneworks order', lastDate: '2026-12-03T10:00:00.000Z' },
          { threadId: 't-nina', subject: 'Tile layout', lastDate: '2026-12-03T11:00:00.000Z' },
        ],
        messages: [
          {
            messageId: 'm-6',
            sourceRef: 'email:m6',
            threadId: 't-ana',
            fromAddr: 'ana@stoneworks.example',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-03T10:00:00.000Z',
            direction: 'inbound',
            snippet: 'Tile ready',
            bodyText: 'Tile ready',
            attachments: [],
          },
          {
            messageId: 'm-7',
            sourceRef: 'email:m7',
            threadId: 't-nina',
            fromAddr: 'nina@designer.example',
            toAddrs: ['david@codydesignbuild.com'],
            ccAddrs: [],
            date: '2026-12-03T11:00:00.000Z',
            direction: 'inbound',
            snippet: 'Layout attached',
            bodyText: 'Layout attached',
            attachments: [],
          },
        ],
      },
    ]);

    await syncMailAccount(
      localDb,
      providerDisabled,
      { id: 'acct-1', email: 'david@codydesignbuild.com' },
      undefined,
      { crmDb: db, crmAutoLinkEnabled: false },
    );

    check(
      localDb.listThreadLinks('t-ana').length === 0 && localDb.listThreadLinks('t-nina').length === 0,
      'syncMailAccount skips CRM auto-linking when crmAutoLinkEnabled is false',
    );

    // First backfill pass links t-ana (person + job) and t-nina (person + project + job)
    const firstBackfill = applyCrmAutoLinksToLocalDb(localDb, db, {
      accountEmails: ['david@codydesignbuild.com'],
    });
    check(
      firstBackfill.threadsScanned === 4 &&
        firstBackfill.threadsLinked === 2 &&
        firstBackfill.linksAdded === 5 &&
        hasLink(localDb.listThreadLinks('t-ana'), 'people', 'p-ana') &&
        hasLink(localDb.listThreadLinks('t-ana'), 'jobs', 'j-oak') &&
        hasLink(localDb.listThreadLinks('t-nina'), 'people', 'p-proj') &&
        hasLink(localDb.listThreadLinks('t-nina'), 'projects', 'proj-tile') &&
        hasLink(localDb.listThreadLinks('t-nina'), 'jobs', 'j-oak'),
      'applyCrmAutoLinksToLocalDb retroactively links unlinked threads',
      JSON.stringify(firstBackfill),
    );

    // Second backfill pass is completely idempotent
    const secondBackfill = applyCrmAutoLinksToLocalDb(localDb, db, {
      accountEmails: ['david@codydesignbuild.com'],
    });
    check(
      secondBackfill.threadsScanned === 4 &&
        secondBackfill.threadsLinked === 0 &&
        secondBackfill.linksAdded === 0,
      'applyCrmAutoLinksToLocalDb is idempotent on repeat runs',
      JSON.stringify(secondBackfill),
    );

    // IPC handlers: crmAutoLinkEnabled defaults to true, validates boolean, and exposes runCrmAutoLinkNow
    const ipc = createIpcHandlers(
      localDb,
      { version: '1.0.0', dbPath: ':memory:' },
      {
        onRunCrmAutoLinkNow: () =>
          applyCrmAutoLinksToLocalDb(localDb, db as Db, {
            accountEmails: ['david@codydesignbuild.com'],
          }),
      },
    );
    const defaultSettings = await ipc.getLocalSettings();
    check(
      defaultSettings.crmAutoLinkEnabled === true,
      'IPC getLocalSettings defaults crmAutoLinkEnabled to true',
    );
    const rpcScan = await ipc.runCrmAutoLinkNow();
    check(
      rpcScan.threadsScanned === 4 && rpcScan.linksAdded === 0,
      'IPC runCrmAutoLinkNow invokes backfill handler',
      JSON.stringify(rpcScan),
    );
    try {
      await ipc.setLocalSettings({ crmAutoLinkEnabled: 'yes' });
      check(false, 'IPC setLocalSettings rejects non-boolean crmAutoLinkEnabled');
    } catch (err) {
      check(
        err instanceof IpcValidationError,
        'IPC setLocalSettings rejects non-boolean crmAutoLinkEnabled',
        String(err),
      );
    }
  } finally {
    localDb.close();
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
