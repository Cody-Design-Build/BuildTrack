import type { Db } from '../../../src/data';
import type {
  CandidateThreadMatch,
  LocalMailThread,
  MailLinkCollection,
} from '../../../src/desktop';
import type { LocalDb } from '../db';

export interface MatchedPerson {
  id: string;
  name: string;
  email: string;
  accountId?: string;
}

export interface MatchedAccount {
  id: string;
  name: string;
  email?: string;
}

export interface CandidateJob {
  id: string;
  name: string;
  reason: string;
}

export interface CandidateProject {
  id: string;
  name: string;
  jobId?: string | null;
  reason: string;
}

export interface ParticipantMatches {
  matchedPeople: MatchedPerson[];
  matchedAccounts: MatchedAccount[];
  candidateJobs: CandidateJob[];
  candidateProjects: CandidateProject[];
}

interface OptionalPluginCollections {
  projects?: ReadonlyArray<{
    id: string;
    name: string;
    jobId: string;
    waitingOn?: { partyId?: string };
  }>;
  projectLinks?: ReadonlyArray<{
    projectId: string;
    partyId: string;
    role: string;
  }>;
  tasks?: ReadonlyArray<{
    id: string;
    name: string;
    partyId: string;
    jobId: string;
    projectId?: string;
  }>;
  bids?: ReadonlyArray<{
    jobId: string;
    vendorId: string;
  }>;
}

type DbWithOptionalCollections = Db & OptionalPluginCollections;

const EMAIL_RE =
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/gi;

/**
 * Extracts lowercased, deduplicated email addresses from display-name strings
 * (`"Doe, Jane" <jane@example.com>`), comma-separated lists, or string arrays.
 */
export function extractEmailAddresses(raw: string | readonly string[]): string[] {
  const inputs = typeof raw === 'string' ? [raw] : raw;
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of inputs) {
    if (typeof item !== 'string' || item.trim() === '') continue;
    EMAIL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMAIL_RE.exec(item)) !== null) {
      const candidate = match[0].toLowerCase().replace(/^\.+|\.+$/g, '');
      const at = candidate.indexOf('@');
      if (at <= 0 || at === candidate.length - 1) continue;
      const local = candidate.slice(0, at);
      const domain = candidate.slice(at + 1);
      if (!local || !domain || local.startsWith('.') || local.endsWith('.')) continue;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        out.push(candidate);
      }
    }
  }

  return out;
}

function personDisplayName(firstName: string, lastName: string, fallback: string): string {
  const full = `${firstName} ${lastName}`.trim();
  return full || fallback;
}

/**
 * Cross-references email participant addresses against BuildTrack `people`, `accounts`
 * (via exact email or `memberships`), and associated `jobs` / `projects` while excluding
 * the user's own connected mail address.
 */
export function matchThreadParticipants(
  db: Db,
  addresses: readonly string[],
  ownEmail?: string | null,
): ParticipantMatches {
  const excluded = new Set(ownEmail ? extractEmailAddresses(ownEmail) : []);
  const participantEmails = new Set(
    extractEmailAddresses(addresses).filter((email) => !excluded.has(email)),
  );

  if (participantEmails.size === 0) {
    return {
      matchedPeople: [],
      matchedAccounts: [],
      candidateJobs: [],
      candidateProjects: [],
    };
  }

  const memberships = Array.isArray(db.memberships) ? db.memberships : [];
  const people = Array.isArray(db.people) ? db.people : [];
  const accounts = Array.isArray(db.accounts) ? db.accounts : [];

  const matchedPeople: MatchedPerson[] = [];
  const matchedAccountIds = new Set<string>();

  for (const person of people) {
    const emails = extractEmailAddresses(person.email);
    const matchedEmail = emails.find((e) => participantEmails.has(e));
    if (!matchedEmail) continue;

    const personMemberships = memberships.filter((m) => m.personId === person.id);
    const primaryMembership =
      personMemberships.find((m) => m.primary) ?? personMemberships[0];
    for (const m of personMemberships) {
      if (m.accountId) matchedAccountIds.add(m.accountId);
    }

    matchedPeople.push({
      id: person.id,
      name: personDisplayName(person.firstName, person.lastName, matchedEmail),
      email: matchedEmail,
      ...(primaryMembership?.accountId ? { accountId: primaryMembership.accountId } : {}),
    });
  }

  const matchedAccounts: MatchedAccount[] = [];
  for (const account of accounts) {
    const emails = extractEmailAddresses(account.email);
    const directMatch = emails.find((e) => participantEmails.has(e));
    if (!directMatch && !matchedAccountIds.has(account.id)) continue;

    const email = directMatch ?? emails[0];
    matchedAccounts.push({
      id: account.id,
      name: account.name,
      ...(email ? { email } : {}),
    });
  }

  const partyIds = new Set<string>();
  const partyNames = new Map<string, string>();
  for (const p of matchedPeople) {
    partyIds.add(p.id);
    partyNames.set(p.id, p.name);
  }
  for (const a of matchedAccounts) {
    partyIds.add(a.id);
    partyNames.set(a.id, a.name);
  }

  if (partyIds.size === 0) {
    return {
      matchedPeople,
      matchedAccounts,
      candidateJobs: [],
      candidateProjects: [],
    };
  }

  const ext = db as DbWithOptionalCollections;
  const jobs = Array.isArray(db.jobs) ? db.jobs : [];
  const jobLinks = Array.isArray(db.jobLinks) ? db.jobLinks : [];
  const budgets = Array.isArray(db.budgets) ? db.budgets : [];
  const bills = Array.isArray(db.bills) ? db.bills : [];
  const projects = Array.isArray(ext.projects) ? ext.projects : [];
  const projectLinks = Array.isArray(ext.projectLinks) ? ext.projectLinks : [];
  const tasks = Array.isArray(ext.tasks) ? ext.tasks : [];
  const bids = Array.isArray(ext.bids) ? ext.bids : [];

  const jobsById = new Map(jobs.map((j) => [j.id, j]));
  const projectsById = new Map(projects.map((p) => [p.id, p]));

  const candidateJobsMap = new Map<string, CandidateJob>();
  const candidateProjectsMap = new Map<string, CandidateProject>();

  const labelParty = (partyId: string): string => partyNames.get(partyId) ?? partyId;

  const addJob = (jobId: string | undefined, reason: string): void => {
    if (!jobId || candidateJobsMap.has(jobId)) return;
    const job = jobsById.get(jobId);
    if (!job) return;
    candidateJobsMap.set(jobId, { id: job.id, name: job.name, reason });
  };

  const addProject = (projectId: string | undefined, reason: string): void => {
    if (!projectId || candidateProjectsMap.has(projectId)) return;
    const project = projectsById.get(projectId);
    if (!project) return;
    candidateProjectsMap.set(projectId, {
      id: project.id,
      name: project.name,
      jobId: project.jobId || null,
      reason,
    });
  };

  // Direct job links
  for (const link of jobLinks) {
    if (!partyIds.has(link.partyId)) continue;
    const role = link.role ? `${link.role} on job` : 'linked to job';
    addJob(link.jobId, `${labelParty(link.partyId)} (${role})`);
  }

  // Direct project links & waitingOn
  for (const link of projectLinks) {
    if (!partyIds.has(link.partyId)) continue;
    const role = link.role ? `${link.role} on project` : 'linked to project';
    addProject(link.projectId, `${labelParty(link.partyId)} (${role})`);
  }
  for (const project of projects) {
    const waitingPartyId = project.waitingOn?.partyId;
    if (waitingPartyId && partyIds.has(waitingPartyId)) {
      addProject(project.id, `Waiting on ${labelParty(waitingPartyId)}`);
    }
  }

  // Tasks referencing matched parties
  for (const task of tasks) {
    if (!task.partyId || !partyIds.has(task.partyId)) continue;
    if (task.projectId) {
      addProject(task.projectId, `${labelParty(task.partyId)} on task "${task.name}"`);
    }
    if (task.jobId) {
      addJob(task.jobId, `${labelParty(task.partyId)} on task "${task.name}"`);
    }
  }

  // Budgets, bills, and bids referencing matched parties
  for (const budget of budgets) {
    if (!partyIds.has(budget.partyId)) continue;
    addJob(budget.jobId, `${labelParty(budget.partyId)} on ${budget.kind} ${budget.number}`);
  }
  for (const bill of bills) {
    if (!partyIds.has(bill.vendorId)) continue;
    addJob(bill.jobId, `${labelParty(bill.vendorId)} on Bill ${bill.number}`);
  }
  for (const bid of bids) {
    if (!partyIds.has(bid.vendorId)) continue;
    addJob(bid.jobId, `${labelParty(bid.vendorId)} bid on job`);
  }

  // Propagate candidate projects -> their parent job
  for (const proj of candidateProjectsMap.values()) {
    if (proj.jobId) {
      addJob(proj.jobId, `Linked via project ${proj.name}`);
    }
  }

  // Propagate candidate jobs -> projects on those jobs
  for (const project of projects) {
    if (!project.jobId) continue;
    const job = candidateJobsMap.get(project.jobId);
    if (job) {
      addProject(project.id, `Project on job ${job.name}`);
    }
  }

  return {
    matchedPeople,
    matchedAccounts,
    candidateJobs: [...candidateJobsMap.values()],
    candidateProjects: [...candidateProjectsMap.values()],
  };
}

function collectEmailsForParties(
  db: Db,
  partyIds: Iterable<string>,
  expandAccountMembers: boolean,
): string[] {
  const idSet = new Set<string>();
  for (const id of partyIds) {
    if (id) idSet.add(id);
  }
  if (idSet.size === 0) return [];

  const people = Array.isArray(db.people) ? db.people : [];
  const accounts = Array.isArray(db.accounts) ? db.accounts : [];
  const memberships = Array.isArray(db.memberships) ? db.memberships : [];

  const rawEmails: string[] = [];
  const accountIds = new Set<string>();

  for (const account of accounts) {
    if (!idSet.has(account.id)) continue;
    accountIds.add(account.id);
    if (account.email) rawEmails.push(account.email);
  }

  const expandedPersonIds = new Set<string>(idSet);
  if (expandAccountMembers && accountIds.size > 0) {
    for (const membership of memberships) {
      if (accountIds.has(membership.accountId) && membership.personId) {
        expandedPersonIds.add(membership.personId);
      }
    }
  }

  for (const person of people) {
    if (!expandedPersonIds.has(person.id)) continue;
    if (person.email) rawEmails.push(person.email);
  }

  return extractEmailAddresses(rawEmails);
}

/**
 * Returns all lowercased, deduplicated contact email addresses associated with a BuildTrack
 * `job`, `project`, `task`, `person`, or `account`.
 */
export function collectRecordContactEmails(
  db: Db,
  collection: MailLinkCollection,
  recordId: string,
): string[] {
  const id = recordId.trim();
  if (!id) return [];

  const ext = db as DbWithOptionalCollections;
  const jobs = Array.isArray(db.jobs) ? db.jobs : [];
  const jobLinks = Array.isArray(db.jobLinks) ? db.jobLinks : [];
  const budgets = Array.isArray(db.budgets) ? db.budgets : [];
  const bills = Array.isArray(db.bills) ? db.bills : [];
  const projects = Array.isArray(ext.projects) ? ext.projects : [];
  const projectLinks = Array.isArray(ext.projectLinks) ? ext.projectLinks : [];
  const tasks = Array.isArray(ext.tasks) ? ext.tasks : [];
  const bids = Array.isArray(ext.bids) ? ext.bids : [];

  switch (collection) {
    case 'people': {
      const person = (Array.isArray(db.people) ? db.people : []).find((p) => p.id === id);
      return person ? extractEmailAddresses(person.email) : [];
    }

    case 'accounts': {
      const account = (Array.isArray(db.accounts) ? db.accounts : []).find((a) => a.id === id);
      if (!account) return [];
      return collectEmailsForParties(db, [account.id], true);
    }

    case 'jobs': {
      if (!jobs.some((j) => j.id === id)) return [];
      const partyIds = new Set<string>();
      for (const l of jobLinks) {
        if (l.jobId === id && l.partyId) partyIds.add(l.partyId);
      }
      for (const b of budgets) {
        if (b.jobId === id && b.partyId) partyIds.add(b.partyId);
      }
      for (const b of bills) {
        if (b.jobId === id && b.vendorId) partyIds.add(b.vendorId);
      }
      for (const b of bids) {
        if (b.jobId === id && b.vendorId) partyIds.add(b.vendorId);
      }
      for (const t of tasks) {
        if (t.jobId === id && t.partyId) partyIds.add(t.partyId);
      }
      const jobProjectIds = new Set<string>();
      for (const p of projects) {
        if (p.jobId !== id) continue;
        jobProjectIds.add(p.id);
        if (p.waitingOn?.partyId) partyIds.add(p.waitingOn.partyId);
      }
      if (jobProjectIds.size > 0) {
        for (const l of projectLinks) {
          if (jobProjectIds.has(l.projectId) && l.partyId) partyIds.add(l.partyId);
        }
      }
      return collectEmailsForParties(db, partyIds, true);
    }

    case 'projects': {
      const project = projects.find((p) => p.id === id);
      if (!project) return [];
      const partyIds = new Set<string>();
      for (const l of projectLinks) {
        if (l.projectId === id && l.partyId) partyIds.add(l.partyId);
      }
      if (project.waitingOn?.partyId) {
        partyIds.add(project.waitingOn.partyId);
      }
      for (const t of tasks) {
        if (t.projectId === id && t.partyId) partyIds.add(t.partyId);
      }
      if (partyIds.size === 0 && project.jobId) {
        for (const l of jobLinks) {
          if (l.jobId === project.jobId && l.partyId) partyIds.add(l.partyId);
        }
      }
      return collectEmailsForParties(db, partyIds, true);
    }

    case 'tasks': {
      const task = tasks.find((t) => t.id === id);
      if (!task) return [];
      if (task.partyId) {
        return collectEmailsForParties(db, [task.partyId], true);
      }
      if (task.projectId) {
        return collectRecordContactEmails(db, 'projects', task.projectId);
      }
      if (task.jobId) {
        return collectRecordContactEmails(db, 'jobs', task.jobId);
      }
      return [];
    }

    default:
      return [];
  }
}

/**
 * Finds unlinked, non-ignored local mail threads involving at least one contact email
 * associated with `(collection, recordId)`. Shared between local MCP (`mail_for_record`)
 * and Desktop IPC (`listCandidateThreadsForRecord`) so agents and UI show identical matches.
 */
export function findCandidateThreadsForRecord(
  localDb: LocalDb,
  db: Db,
  collection: MailLinkCollection,
  recordId: string,
  opts?: { ownEmail?: string | null; limit?: number },
): CandidateThreadMatch[] {
  const limit = opts?.limit ?? 25;
  if (limit <= 0) return [];

  const excluded = new Set(opts?.ownEmail ? extractEmailAddresses(opts.ownEmail) : []);
  const targetEmails = new Set(
    collectRecordContactEmails(db, collection, recordId).filter((e) => !excluded.has(e)),
  );
  if (targetEmails.size === 0) return [];

  const linkedIds = new Set(
    localDb
      .listLinkedThreadsForRecord(collection, recordId, 1_000_000)
      .map((t) => t.threadId),
  );

  const threads = localDb.listThreads({ includeIgnored: false, limit: 1_000_000 });
  const results: CandidateThreadMatch[] = [];

  for (const thread of threads) {
    if (thread.ignored || thread.triageStatus === 'ignored') continue;
    if (linkedIds.has(thread.threadId)) continue;
    if (collection === 'projects' && thread.linkedProjectId === recordId) continue;
    if (collection === 'jobs' && thread.linkedJobId === recordId) continue;

    const messages = localDb.listThreadMessages(thread.threadId);
    const rawParticipants: string[] = [];
    for (const msg of messages) {
      if (msg.fromAddr) rawParticipants.push(msg.fromAddr);
      for (const addr of msg.toAddrs) rawParticipants.push(addr);
      for (const addr of msg.ccAddrs) rawParticipants.push(addr);
    }

    const threadEmails = extractEmailAddresses(rawParticipants).filter(
      (email) => !excluded.has(email),
    );
    const matchedEmails = threadEmails.filter((email) => targetEmails.has(email));
    if (matchedEmails.length === 0) continue;

    results.push({
      thread: thread as LocalMailThread,
      matchedEmails,
      candidate: true,
    });
    if (results.length >= limit) break;
  }

  return results;
}
