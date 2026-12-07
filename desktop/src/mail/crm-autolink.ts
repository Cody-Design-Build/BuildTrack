import type { Db } from '../../../src/data';
import type { CrmAutoLinkBackfillResult, MailLinkCollection } from '../../../src/desktop';
import type { LocalDb } from '../db';
import { extractAllEmails } from './rules';

export type { CrmAutoLinkBackfillResult };

export interface CrmAutoLinkCandidate {
  collection: MailLinkCollection;
  recordId: string;
  reason: string;
}

export interface CrmAutoLinkResult {
  links: CrmAutoLinkCandidate[];
  matchedPeopleIds: string[];
  candidateJobIds: string[];
  ambiguousJobs: boolean;
}

interface OptionalProjectRecord {
  id: string;
  name: string;
  jobId: string;
  status: string;
}

interface OptionalProjectLinkRecord {
  projectId: string;
  partyId: string;
  role?: string;
}

interface DbWithProjects extends Db {
  projects?: ReadonlyArray<OptionalProjectRecord>;
  projectLinks?: ReadonlyArray<OptionalProjectLinkRecord>;
}

const INACTIVE_PROJECT_STATUSES = new Set<string>(['Done', 'Archived']);

function hash64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}:${input.length}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesSubjectWordBoundary(subject: string, jobName: string): boolean {
  const trimmed = jobName.trim();
  if (trimmed.length < 4 || !subject.trim()) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(trimmed)}(?![a-z0-9])`, 'i');
  return re.test(subject);
}

function personDisplayName(firstName: string, lastName: string, fallback: string): string {
  const full = `${firstName} ${lastName}`.trim();
  return full || fallback;
}

/**
 * Deterministic lightweight fingerprint of CRM contact-to-job/project associations.
 * Used so `pushDbSnapshot` only triggers a retroactive auto-link scan when relevant CRM data changes.
 */
export function crmLinksFingerprint(db: Db): string {
  const ext = db as DbWithProjects;
  const people = Array.isArray(db.people) ? db.people : [];
  const accounts = Array.isArray(db.accounts) ? db.accounts : [];
  const memberships = Array.isArray(db.memberships) ? db.memberships : [];
  const jobs = Array.isArray(db.jobs) ? db.jobs : [];
  const jobLinks = Array.isArray(db.jobLinks) ? db.jobLinks : [];
  const projects = Array.isArray(ext.projects) ? ext.projects : [];
  const projectLinks = Array.isArray(ext.projectLinks) ? ext.projectLinks : [];
  const team = Array.isArray(db.team) ? db.team : [];

  const sections = [
    people
      .map((p) => `${p.id}=${extractAllEmails([p.email]).join(',')}`)
      .sort()
      .join(';'),
    accounts
      .map((a) => `${a.id}=${extractAllEmails([a.email]).join(',')}`)
      .sort()
      .join(';'),
    memberships
      .map((m) => `${m.personId}>${m.accountId}`)
      .sort()
      .join(';'),
    jobs
      .map((j) => `${j.id}|${j.name}|${j.status}`)
      .sort()
      .join(';'),
    jobLinks
      .map((l) => `${l.jobId}>${l.partyId}`)
      .sort()
      .join(';'),
    projects
      .map((p) => `${p.id}|${p.name}|${p.jobId ?? ''}|${p.status}`)
      .sort()
      .join(';'),
    projectLinks
      .map((l) => `${l.projectId}>${l.partyId}`)
      .sort()
      .join(';'),
    team
      .map((t) => `${t.id}=${extractAllEmails([t.email]).join(',')}`)
      .sort()
      .join(';'),
  ];

  return hash64Hex(sections.join('\n'));
}

/**
 * Resolves deterministic CRM auto-links (`people`, `jobs`, `projects`) for an email thread
 * based on external participants matched against BuildTrack contacts and their job/project links.
 * Never guesses blindly when a contact belongs to multiple active jobs.
 */
export function resolveCrmAutoLinks(
  db: Db,
  thread: {
    subject: string;
    messages: ReadonlyArray<{
      fromAddr: string;
      toAddrs?: readonly string[];
      ccAddrs?: readonly string[];
    }>;
  },
  opts?: { excludeEmails?: readonly string[] },
): CrmAutoLinkResult {
  const team = Array.isArray(db.team) ? db.team : [];
  const excluded = new Set(
    extractAllEmails([
      ...(opts?.excludeEmails ?? []),
      ...team.map((t) => t.email),
    ]),
  );

  const rawAddresses: Array<string | null | undefined> = [];
  for (const msg of thread.messages) {
    rawAddresses.push(msg.fromAddr);
    if (msg.toAddrs) rawAddresses.push(...msg.toAddrs);
    if (msg.ccAddrs) rawAddresses.push(...msg.ccAddrs);
  }

  const externalEmails = new Set(
    extractAllEmails(rawAddresses).filter((email) => !excluded.has(email)),
  );
  if (externalEmails.size === 0) {
    return { links: [], matchedPeopleIds: [], candidateJobIds: [], ambiguousJobs: false };
  }

  const ext = db as DbWithProjects;
  const people = Array.isArray(db.people) ? db.people : [];
  const accounts = Array.isArray(db.accounts) ? db.accounts : [];
  const memberships = Array.isArray(db.memberships) ? db.memberships : [];
  const jobs = Array.isArray(db.jobs) ? db.jobs : [];
  const jobLinks = Array.isArray(db.jobLinks) ? db.jobLinks : [];
  const projects = Array.isArray(ext.projects) ? ext.projects : [];
  const projectLinks = Array.isArray(ext.projectLinks) ? ext.projectLinks : [];

  const jobsById = new Map(jobs.map((j) => [j.id, j]));
  const projectsById = new Map(projects.map((p) => [p.id, p]));

  const accountIdsByPersonId = new Map<string, string[]>();
  for (const m of memberships) {
    if (!m.personId || !m.accountId) continue;
    const list = accountIdsByPersonId.get(m.personId);
    if (list) list.push(m.accountId);
    else accountIdsByPersonId.set(m.personId, [m.accountId]);
  }

  const jobIdsByPartyId = new Map<string, Set<string>>();
  const addPartyJob = (partyId: string, jobId: string): void => {
    if (!partyId || !jobId || !jobsById.has(jobId)) return;
    let set = jobIdsByPartyId.get(partyId);
    if (!set) {
      set = new Set<string>();
      jobIdsByPartyId.set(partyId, set);
    }
    set.add(jobId);
  };

  for (const link of jobLinks) {
    addPartyJob(link.partyId, link.jobId);
  }

  const projectIdsByPartyId = new Map<string, Set<string>>();
  for (const link of projectLinks) {
    if (!link.partyId || !link.projectId) continue;
    const project = projectsById.get(link.projectId);
    if (!project) continue;
    let set = projectIdsByPartyId.get(link.partyId);
    if (!set) {
      set = new Set<string>();
      projectIdsByPartyId.set(link.partyId, set);
    }
    set.add(project.id);
    if (project.jobId) {
      addPartyJob(link.partyId, project.jobId);
    }
  }

  const links: CrmAutoLinkCandidate[] = [];
  const seenLinkKeys = new Set<string>();
  const addLink = (collection: MailLinkCollection, recordId: string, reason: string): void => {
    const key = `${collection}:${recordId}`;
    if (seenLinkKeys.has(key)) return;
    seenLinkKeys.add(key);
    links.push({ collection, recordId, reason });
  };

  const matchedPeopleIds: string[] = [];
  const coveredAccountIds = new Set<string>();
  const participantJobSets: Set<string>[] = [];
  const allCandidateJobIds = new Set<string>();
  const candidateActiveProjectIds = new Set<string>();

  const collectPartyAssociations = (partyIds: readonly string[]): Set<string> => {
    const jobIds = new Set<string>();
    for (const partyId of partyIds) {
      const pJobs = jobIdsByPartyId.get(partyId);
      if (pJobs) {
        for (const jId of pJobs) {
          jobIds.add(jId);
          allCandidateJobIds.add(jId);
        }
      }
      const pProjects = projectIdsByPartyId.get(partyId);
      if (pProjects) {
        for (const projId of pProjects) {
          const proj = projectsById.get(projId);
          if (proj && !INACTIVE_PROJECT_STATUSES.has(proj.status)) {
            candidateActiveProjectIds.add(proj.id);
          }
        }
      }
    }
    return jobIds;
  };

  // Match people by email and pull in their membership accounts
  for (const person of people) {
    const emails = extractAllEmails([person.email]);
    const matchedEmail = emails.find((e) => externalEmails.has(e));
    if (!matchedEmail) continue;

    matchedPeopleIds.push(person.id);
    const label = personDisplayName(person.firstName, person.lastName, matchedEmail);
    addLink('people', person.id, `Matched contact ${label} (${matchedEmail})`);

    const memberAccountIds = accountIdsByPersonId.get(person.id) ?? [];
    for (const accId of memberAccountIds) {
      coveredAccountIds.add(accId);
    }

    const partyIds = [person.id, ...memberAccountIds];
    participantJobSets.push(collectPartyAssociations(partyIds));
  }

  // Match accounts directly by email when not already covered via a matched person's membership
  for (const account of accounts) {
    if (coveredAccountIds.has(account.id)) continue;
    const emails = extractAllEmails([account.email]);
    const matchedEmail = emails.find((e) => externalEmails.has(e));
    if (!matchedEmail) continue;

    participantJobSets.push(collectPartyAssociations([account.id]));
  }

  // Separate active jobs vs completed jobs
  const activeUnion = new Set<string>();
  const participantActiveJobSets: Set<string>[] = [];
  for (const jobSet of participantJobSets) {
    const activeForParticipant = new Set<string>();
    for (const jobId of jobSet) {
      const job = jobsById.get(jobId);
      if (job && job.status !== 'Completed') {
        activeUnion.add(jobId);
        activeForParticipant.add(jobId);
      }
    }
    if (activeForParticipant.size > 0) {
      participantActiveJobSets.push(activeForParticipant);
    }
  }

  let resolvedJobId: string | null = null;
  let ambiguousJobs = false;

  if (activeUnion.size === 1) {
    const [jobId] = activeUnion;
    const job = jobsById.get(jobId)!;
    resolvedJobId = jobId;
    addLink('jobs', jobId, `Single active job ${job.name} for matched contact(s)`);
  } else if (activeUnion.size > 1) {
    // Intersect active job sets across participants who have >= 1 active job
    let intersection: Set<string> | null = null;
    for (const activeSet of participantActiveJobSets) {
      if (intersection === null) {
        intersection = new Set(activeSet);
      } else {
        for (const id of intersection) {
          if (!activeSet.has(id)) intersection.delete(id);
        }
      }
    }

    if (intersection && intersection.size === 1) {
      const [jobId] = intersection;
      const job = jobsById.get(jobId)!;
      resolvedJobId = jobId;
      addLink('jobs', jobId, `Single shared active job ${job.name} across thread participants`);
    } else {
      // Disambiguate via thread subject word-boundary match against candidate active job names (length >= 4)
      const subjectMatches: string[] = [];
      for (const jobId of activeUnion) {
        const job = jobsById.get(jobId);
        if (job && matchesSubjectWordBoundary(thread.subject, job.name)) {
          subjectMatches.push(jobId);
        }
      }

      if (subjectMatches.length === 1) {
        const jobId = subjectMatches[0];
        const job = jobsById.get(jobId)!;
        resolvedJobId = jobId;
        addLink('jobs', jobId, `Thread subject matched active job ${job.name}`);
      } else {
        ambiguousJobs = true;
      }
    }
  } else if (allCandidateJobIds.size === 1) {
    const [jobId] = allCandidateJobIds;
    const job = jobsById.get(jobId)!;
    resolvedJobId = jobId;
    addLink('jobs', jobId, `Single completed job ${job.name} for matched contact(s)`);
  } else if (allCandidateJobIds.size > 1) {
    ambiguousJobs = true;
  }

  // Unambiguous active project link
  const eligibleProjects = [...candidateActiveProjectIds]
    .map((id) => projectsById.get(id))
    .filter((proj): proj is OptionalProjectRecord => {
      if (!proj) return false;
      if (resolvedJobId) {
        return proj.jobId === resolvedJobId || !proj.jobId;
      }
      return true;
    });

  if (eligibleProjects.length === 1) {
    const project = eligibleProjects[0];
    addLink('projects', project.id, `Single active project ${project.name} for matched contact(s)`);
  }

  return {
    links,
    matchedPeopleIds,
    candidateJobIds: [...allCandidateJobIds],
    ambiguousJobs,
  };
}

/**
 * Retroactively scans non-ignored threads in `localDb` and links them to BuildTrack
 * `people`, `jobs`, and `projects` via `resolveCrmAutoLinks`, while always respecting
 * existing links and manual unlink tombstones.
 */
export function applyCrmAutoLinksToLocalDb(
  localDb: LocalDb,
  db: Db,
  opts?: { accountEmails?: readonly string[]; threadIds?: readonly string[] },
): CrmAutoLinkBackfillResult {
  const threads = opts?.threadIds
    ? [...new Set(opts.threadIds)]
        .map((id) => localDb.getThread(id))
        .filter((t): t is NonNullable<typeof t> => t !== null && !t.ignored && t.triageStatus !== 'ignored')
    : localDb.listThreads({ includeIgnored: false, limit: 1_000_000 });

  let threadsScanned = 0;
  let threadsLinked = 0;
  let linksAdded = 0;

  for (const thread of threads) {
    if (thread.ignored || thread.triageStatus === 'ignored') continue;
    threadsScanned++;

    const messages = localDb.listThreadMessages(thread.threadId);
    if (messages.length === 0) continue;

    const resolved = resolveCrmAutoLinks(
      db,
      { subject: thread.subject, messages },
      { excludeEmails: opts?.accountEmails },
    );
    if (resolved.links.length === 0) continue;

    const existingKeys = new Set(
      localDb.listThreadLinks(thread.threadId).map((l) => `${l.collection}:${l.recordId}`),
    );

    let addedForThread = 0;
    for (const link of resolved.links) {
      const key = `${link.collection}:${link.recordId}`;
      if (existingKeys.has(key)) continue;
      if (localDb.isLinkTombstoned(thread.threadId, link.collection, link.recordId)) continue;

      localDb.linkThreadRecord(thread.threadId, link.collection, link.recordId);
      existingKeys.add(key);
      addedForThread++;
      linksAdded++;
    }

    if (addedForThread > 0) {
      threadsLinked++;
    }
  }

  return { threadsScanned, threadsLinked, linksAdded };
}
