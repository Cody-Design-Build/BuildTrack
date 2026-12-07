// Pure helpers for Email Triage UI, human quick-connect actions, and CRM Mail drawers.
// Zero React or Electron dependencies so scripts/triage-ui.test.ts can test them directly.
import {
  findBySourceRef,
  partyRef,
  whyNotDecide,
  whyNotDuplicateSource,
  whyNotNote,
  type NoteInput,
} from '../../core/notes/notes';
import type { Notable, NoteKind, RecordRef } from '../../core/notes/types';
import type {
  LinkThreadInput,
  LocalMailMessage,
  LocalMailThread,
  LocalThreadLink,
  LocalTriageItem,
  MailLinkCollection,
  TriageActionKind,
  TriageBucket,
} from '../../desktop';
import { todayYmd } from '../../model';
import { contactHref, jobHref, projectHref } from '../../urls';
import type { TasksDb, WaitingOn } from './types';

export const TRIAGE_CHANGED_EVENT = 'buildtrack:triage-changed';
export const MAX_HUMAN_NOTE_CHARS = 1500;

export type QueueBucketKey = TriageBucket | 'untriaged';

export const QUEUE_BUCKET_ORDER: readonly QueueBucketKey[] = [
  'decision',
  'action',
  'fyi',
  'unmatched',
  'untriaged',
];

export const QUEUE_BUCKET_LABELS: Record<QueueBucketKey, string> = {
  decision: 'Needs decision',
  action: 'Action needed',
  fyi: 'FYI / Log to BuildTrack',
  unmatched: 'Unmatched',
  untriaged: 'Untriaged (no agent run yet)',
};

const BUCKET_RANK: Record<TriageBucket, number> = {
  decision: 0,
  action: 1,
  fyi: 2,
  unmatched: 3,
};

const VALID_COLLECTIONS = new Set<MailLinkCollection>(['jobs', 'projects', 'tasks', 'people', 'accounts']);
const EMAIL_RE = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/i;
const EMAIL_GLOBAL_RE =
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/gi;

export function dispatchTriageChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(TRIAGE_CHANGED_EVENT));
  }
}

export function readStr(obj: Record<string, unknown> | undefined, key: string): string {
  if (!obj) return '';
  const val = obj[key];
  return typeof val === 'string' ? val.trim() : '';
}

export function extractEmailAddress(raw: string): string {
  const m = EMAIL_RE.exec(raw);
  return m ? m[0].toLowerCase().replace(/^\.+|\.+$/g, '') : '';
}

export function extractEmailDomain(raw: string): string {
  const addr = extractEmailAddress(raw);
  const at = addr.indexOf('@');
  return at > 0 ? addr.slice(at + 1) : '';
}

function capitalizeWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * Splits a display name (or falls back to an email address's local part) into first and last names
 * for pre-filling the Add to CRM popover.
 */
export function splitNameFromEmail(
  displayName: string,
  email: string,
): { firstName: string; lastName: string } {
  const cleanEmail = (extractEmailAddress(email) || email.trim()).toLowerCase();
  const cleanedName = (displayName ?? '')
    .replace(/"/g, '')
    .trim()
    .replace(/^'+|'+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanedName && cleanedName.toLowerCase() !== cleanEmail) {
    if (cleanedName.includes(',')) {
      const commaIdx = cleanedName.indexOf(',');
      const lastPart = cleanedName.slice(0, commaIdx).trim();
      const firstPart = cleanedName.slice(commaIdx + 1).trim();
      if (firstPart && lastPart) {
        return { firstName: firstPart, lastName: lastPart };
      }
      const solo = (firstPart || lastPart).trim();
      if (solo) {
        const [first = '', ...rest] = solo.split(/\s+/);
        return { firstName: first, lastName: rest.join(' ') };
      }
    }
    const [first = '', ...rest] = cleanedName.split(/\s+/);
    return { firstName: first, lastName: rest.join(' ') };
  }

  if (!cleanEmail) return { firstName: '', lastName: '' };
  const at = cleanEmail.indexOf('@');
  const local = at > 0 ? cleanEmail.slice(0, at) : cleanEmail;
  const tokens = local
    .split(/[._\-+]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map(capitalizeWord);

  return {
    firstName: tokens[0] ?? '',
    lastName: tokens.slice(1).join(' '),
  };
}

/**
 * Strips repeated leading `Re:`, `Fwd:`, `Fw:` prefixes from an email subject and trims to 80 chars
 * for pre-filling a new Project name.
 */
export function cleanSubjectForProjectName(subject: string): string {
  let s = (subject ?? '').trim();
  const prefixRe = /^(?:re|fwd|fw)(?:\[\d+\])?\s*:\s*/i;
  while (prefixRe.test(s)) {
    s = s.replace(prefixRe, '').trim();
  }
  return s.replace(/\s+/g, ' ').slice(0, 80).trim();
}

export function extractAllEmailAddresses(raw: string | readonly string[]): string[] {
  const inputs = typeof raw === 'string' ? [raw] : raw;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of inputs) {
    if (typeof item !== 'string' || !item.trim()) continue;
    EMAIL_GLOBAL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMAIL_GLOBAL_RE.exec(item)) !== null) {
      const email = match[0].toLowerCase().replace(/^\.+|\.+$/g, '');
      const at = email.indexOf('@');
      if (at <= 0 || at === email.length - 1) continue;
      const local = email.slice(0, at);
      const domain = email.slice(at + 1);
      if (!local || !domain || local.startsWith('.') || local.endsWith('.')) continue;
      if (!seen.has(email)) {
        seen.add(email);
        out.push(email);
      }
    }
  }
  return out;
}

export interface ThreadParticipant {
  email: string;
  displayName: string;
  label: string;
}

function parseHeaderDisplayName(raw: string, email: string): string {
  const idx = raw.toLowerCase().indexOf(email);
  if (idx <= 0) return '';
  const before = raw.slice(0, idx);
  const lastComma = before.lastIndexOf(',');
  const chunk = (lastComma >= 0 ? before.slice(lastComma + 1) : before)
    .replace(/[<"]/g, '')
    .trim();
  if (!chunk || chunk.includes('@')) return '';
  return chunk;
}

/**
 * Collects unique external participant emails across all messages (`fromAddr`, `toAddrs`, `ccAddrs`),
 * excluding any addresses in `excludeEmails`, with resolved CRM contact names when available.
 */
export function collectThreadExternalParticipants(
  db: TasksDb,
  messages: readonly Pick<LocalMailMessage, 'fromAddr' | 'toAddrs' | 'ccAddrs'>[],
  excludeEmails: readonly (string | null | undefined)[],
): ThreadParticipant[] {
  const excluded = new Set(
    extractAllEmailAddresses(excludeEmails.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)),
  );
  const seen = new Set<string>();
  const headerNames = new Map<string, string>();
  const orderedEmails: string[] = [];

  const ingest = (raw: string) => {
    const emails = extractAllEmailAddresses(raw);
    for (const email of emails) {
      if (excluded.has(email)) continue;
      if (!headerNames.has(email)) {
        const parsed = parseHeaderDisplayName(raw, email);
        if (parsed) headerNames.set(email, parsed);
      }
      if (!seen.has(email)) {
        seen.add(email);
        orderedEmails.push(email);
      }
    }
  };

  for (const msg of messages) {
    if (msg.fromAddr) ingest(msg.fromAddr);
    for (const addr of msg.toAddrs) ingest(addr);
    for (const addr of msg.ccAddrs) ingest(addr);
  }

  return orderedEmails.map((email) => {
    const party = resolveSenderParty(db, email);
    const displayName = party?.name || headerNames.get(email) || email;
    const label = displayName.toLowerCase() !== email ? `${displayName} (${email})` : email;
    return { email, displayName, label };
  });
}

export function parseAutoLinkTarget(
  target: Record<string, unknown> | undefined,
): { collection: MailLinkCollection; recordId: string } | null {
  if (!target) return null;
  const col = readStr(target, 'collection') as MailLinkCollection;
  const recordId = readStr(target, 'recordId');
  if (!VALID_COLLECTIONS.has(col) || !recordId) return null;
  return { collection: col, recordId };
}

export interface ResolvedSenderParty {
  id: string;
  kind: 'person' | 'account';
  name: string;
  email: string;
  href: string;
}

export function resolveSenderParty(db: TasksDb, fromAddr: string): ResolvedSenderParty | null {
  const email = extractEmailAddress(fromAddr);
  if (!email) return null;

  for (const p of db.people) {
    if (extractEmailAddress(p.email) === email) {
      const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
      return { id: p.id, kind: 'person', name, email, href: contactHref('person', p.id) };
    }
  }
  for (const a of db.accounts) {
    if (extractEmailAddress(a.email) === email) {
      return { id: a.id, kind: 'account', name: a.name, email, href: contactHref('account', a.id) };
    }
  }
  return null;
}

export interface QueueThreadEntry {
  threadId: string;
  thread: LocalMailThread | null;
  bucket: QueueBucketKey;
  proposals: LocalTriageItem[];
  summary: string;
  lastDate: string;
  subject: string;
}

export interface QueueBucketGroup {
  key: QueueBucketKey;
  label: string;
  entries: QueueThreadEntry[];
}

export function itemThreadId(
  item: LocalTriageItem,
  messageThreadMap?: Readonly<Record<string, string>>,
): string {
  return (
    readStr(item.target, 'threadId') ||
    readStr(item.payload, 'threadId') ||
    (messageThreadMap ? messageThreadMap[item.messageId] ?? '' : '')
  );
}

/**
 * Groups local threads and pending proposals into the ordered two-pane Queue buckets:
 * 1. Needs decision (`decision`)
 * 2. Action needed (`action`)
 * 3. FYI / Log to BuildTrack (`fyi`)
 * 4. Unmatched (`unmatched`)
 * 5. Untriaged (`triageStatus === 'new'` with 0 pending proposals)
 */
export function groupThreadsForQueue(
  threads: readonly LocalMailThread[],
  pendingItems: readonly LocalTriageItem[],
  messageThreadMap?: Readonly<Record<string, string>>,
): QueueBucketGroup[] {
  const threadById = new Map(threads.map((t) => [t.threadId, t]));
  const proposalsByThread = new Map<string, LocalTriageItem[]>();

  for (const item of pendingItems) {
    if (item.status !== 'pending') continue;
    const tid = itemThreadId(item, messageThreadMap) || `orphan:${item.messageId || item.id}`;
    const list = proposalsByThread.get(tid);
    if (list) list.push(item);
    else proposalsByThread.set(tid, [item]);
  }

  const buckets = new Map<QueueBucketKey, QueueThreadEntry[]>(
    QUEUE_BUCKET_ORDER.map((k) => [k, []]),
  );

  for (const [tid, proposals] of proposalsByThread) {
    const thread = threadById.get(tid) ?? null;
    if (thread?.ignored) continue;

    let bestBucket: TriageBucket = 'unmatched';
    let bestRank = BUCKET_RANK.unmatched;
    for (const p of proposals) {
      const b: TriageBucket = p.bucket in BUCKET_RANK ? p.bucket : 'action';
      if (BUCKET_RANK[b] < bestRank) {
        bestRank = BUCKET_RANK[b];
        bestBucket = b;
      }
    }

    const summary =
      proposals.find((p) => p.summary.trim())?.summary.trim() ||
      proposals.find((p) => p.rationale.trim())?.rationale.trim() ||
      '';
    const latestProposalDate = proposals.reduce(
      (max, p) => (p.createdAt > max ? p.createdAt : max),
      '',
    );
    const subject =
      thread?.subject ||
      readStr(proposals[0]?.payload, 'subject') ||
      readStr(proposals[0]?.payload, 'label') ||
      '(No subject)';

    buckets.get(bestBucket)!.push({
      threadId: tid,
      thread,
      bucket: bestBucket,
      proposals,
      summary,
      lastDate: thread?.lastDate || latestProposalDate,
      subject,
    });
  }

  for (const thread of threads) {
    if (thread.ignored) continue;
    if (proposalsByThread.has(thread.threadId)) continue;
    if (thread.triageStatus !== 'new') continue;
    buckets.get('untriaged')!.push({
      threadId: thread.threadId,
      thread,
      bucket: 'untriaged',
      proposals: [],
      summary: '',
      lastDate: thread.lastDate,
      subject: thread.subject || '(No subject)',
    });
  }

  return QUEUE_BUCKET_ORDER.map((key) => ({
    key,
    label: QUEUE_BUCKET_LABELS[key],
    entries: buckets
      .get(key)!
      .sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.threadId.localeCompare(b.threadId)),
  })).filter((g) => g.entries.length > 0);
}

export function isNoteKind(kind: TriageActionKind): boolean {
  return kind === 'log_note' || kind === 'flag_change_order' || kind === 'other';
}

export function isTaskKind(kind: TriageActionKind): boolean {
  return kind === 'create_task' || kind === 'update_task';
}

export function isWaitingOnClearing(item: LocalTriageItem): boolean {
  return item.kind === 'update_waiting_on' && (item.payload.clear === true || item.payload.waitingOn === null);
}

export function initialDraftFor(item: LocalTriageItem, db: TasksDb): string {
  if (item.kind === 'create_task' || item.kind === 'update_task') {
    const explicit = readStr(item.payload, 'name') || readStr(item.payload, 'title');
    if (explicit) return explicit;
    if (item.kind === 'update_task') {
      const taskId = readStr(item.payload, 'taskId') || readStr(item.target, 'taskId');
      return db.tasks.find((t) => t.id === taskId)?.name ?? '';
    }
    return '';
  }
  if (item.kind === 'log_note' || item.kind === 'flag_change_order' || item.kind === 'other') {
    return (
      readStr(item.payload, 'body') ||
      readStr(item.payload, 'note') ||
      readStr(item.payload, 'text') ||
      readStr(item.payload, 'summary') ||
      (item.kind !== 'log_note' ? item.rationale.trim() : '')
    );
  }
  if (item.kind === 'update_waiting_on') {
    if (isWaitingOnClearing(item)) return '';
    const raw =
      item.payload.waitingOn &&
      typeof item.payload.waitingOn === 'object' &&
      !Array.isArray(item.payload.waitingOn)
        ? (item.payload.waitingOn as Record<string, unknown>)
        : item.payload;
    return readStr(raw, 'note') || readStr(raw, 'what');
  }
  return '';
}

export function buildApprovalOverrides(
  item: LocalTriageItem,
  draftValue: string | undefined,
): Record<string, unknown> | undefined {
  if (draftValue === undefined) return undefined;
  if (isNoteKind(item.kind)) return { body: draftValue };
  if (isTaskKind(item.kind)) return { name: draftValue };
  if (item.kind === 'update_waiting_on' && !isWaitingOnClearing(item)) {
    const raw = item.payload.waitingOn;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        waitingOn: {
          ...(raw as Record<string, unknown>),
          note: draftValue,
          what: draftValue,
        },
      };
    }
    return { note: draftValue, what: draftValue };
  }
  return undefined;
}

export interface ExtractedProposalLinks {
  threadId: string;
  recordLinks: { collection: MailLinkCollection; recordId: string }[];
  legacyLink: LinkThreadInput | null;
}

/**
 * Extracts local thread-to-record links from a `link_thread` proposal or from multi-record
 * `links` arrays inside `target` / `payload` on any proposal.
 */
export function extractProposalLinks(
  item: LocalTriageItem,
  db: TasksDb,
  fallbackThreadId?: string,
): ExtractedProposalLinks {
  const threadId =
    readStr(item.target, 'threadId') ||
    readStr(item.payload, 'threadId') ||
    (fallbackThreadId ?? '').trim();

  const recordLinks: { collection: MailLinkCollection; recordId: string }[] = [];
  const addLink = (collection: MailLinkCollection, recordId: string) => {
    const clean = recordId.trim();
    if (!clean) return;
    if (!recordLinks.some((l) => l.collection === collection && l.recordId === clean)) {
      recordLinks.push({ collection, recordId: clean });
    }
  };

  for (const rawList of [item.target.links, item.payload.links]) {
    if (!Array.isArray(rawList)) continue;
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const col = readStr(entry as Record<string, unknown>, 'collection') as MailLinkCollection;
      const rid = readStr(entry as Record<string, unknown>, 'recordId') || readStr(entry as Record<string, unknown>, 'id');
      if (VALID_COLLECTIONS.has(col) && rid) {
        addLink(col, rid);
      }
    }
  }

  let legacyLink: LinkThreadInput | null = null;
  if (item.kind === 'link_thread') {
    const projectId = readStr(item.payload, 'projectId') || readStr(item.target, 'projectId');
    const jobId = readStr(item.payload, 'jobId') || readStr(item.target, 'jobId');
    const taskId = readStr(item.payload, 'taskId') || readStr(item.target, 'taskId');
    const partyId = readStr(item.payload, 'partyId') || readStr(item.target, 'partyId');

    if (projectId) addLink('projects', projectId);
    if (jobId) addLink('jobs', jobId);
    if (taskId) addLink('tasks', taskId);
    if (partyId) {
      if (db.people.some((p) => p.id === partyId)) addLink('people', partyId);
      else if (db.accounts.some((a) => a.id === partyId)) addLink('accounts', partyId);
    }

    const link: LinkThreadInput = {};
    if (projectId) link.projectId = projectId;
    else if (item.payload.projectId === null) link.projectId = null;
    if (jobId) link.jobId = jobId;
    else if (item.payload.jobId === null) link.jobId = null;
    if (typeof item.payload.ignored === 'boolean') link.ignored = item.payload.ignored;
    if (Object.keys(link).length > 0) legacyLink = link;
  }

  return { threadId, recordLinks, legacyLink };
}

/**
 * Produces a concise, editable summary suggestion for `+ Log note` without ever copying raw
 * `bodyText` into the cloud-bound note input.
 */
export function buildDefaultNoteSummary(
  thread: Pick<LocalMailThread, 'subject'>,
  messages: readonly Pick<LocalMailMessage, 'fromAddr' | 'snippet'>[],
  proposals?: readonly Pick<LocalTriageItem, 'summary'>[],
): string {
  const fromProposal = proposals?.find((p) => p.summary.trim())?.summary.trim();
  if (fromProposal) return fromProposal.slice(0, 240);

  const latest = messages[messages.length - 1];
  const subj = (thread.subject || '').trim();
  const snippet = (latest?.snippet || '').replace(/\s+/g, ' ').trim();
  const combined = subj && snippet ? `${subj} — ${snippet}` : subj || snippet;
  return combined.length > 240 ? `${combined.slice(0, 237)}…` : combined;
}

export interface BuildHumanNoteParams {
  thread: Pick<LocalMailThread, 'subject' | 'lastDate'>;
  anchorMessage?: Pick<LocalMailMessage, 'sourceRef' | 'fromAddr' | 'date'>;
  body: string;
  targets: readonly { collection: MailLinkCollection; recordId: string }[];
  authorId: string;
  kind?: NoteKind;
  date?: string;
}

/**
 * Builds and validates a human-authored BuildTrack Note from a local email thread.
 * Enforces concise summaries (never raw full email dumps) and deterministic `source.ref` dedupe.
 */
export function buildHumanNoteInput(
  db: TasksDb,
  notable: Notable[],
  params: BuildHumanNoteParams,
): { input?: NoteInput; error?: string; duplicateNoteId?: string } {
  const body = params.body.trim();
  if (!body) return { error: 'Write a concise summary before sharing to BuildTrack.' };
  if (body.length > MAX_HUMAN_NOTE_CHARS) {
    return {
      error: `Note is ${body.length} characters (max ${MAX_HUMAN_NOTE_CHARS}). Keep it a concise summary rather than pasting the full email body.`,
    };
  }

  const sourceRef = params.anchorMessage?.sourceRef?.trim() ?? '';
  if (sourceRef) {
    const existing = findBySourceRef(db, sourceRef);
    if (existing) {
      return {
        error: `This email was already logged to BuildTrack (${existing.date}).`,
        duplicateNoteId: existing.id,
      };
    }
  }

  const about: RecordRef[] = [];
  const addRef = (ref: RecordRef) => {
    if (!about.some((r) => r.collection === ref.collection && r.id === ref.id)) {
      about.push(ref);
    }
  };

  for (const t of params.targets) {
    if (t.collection === 'tasks') {
      const task = db.tasks.find((x) => x.id === t.recordId);
      if (task) {
        if (notable.some((n) => n.collection === 'tasks')) addRef({ collection: 'tasks', id: task.id });
        if (task.projectId) addRef({ collection: 'projects', id: task.projectId });
        if (task.jobId) addRef({ collection: 'jobs', id: task.jobId });
        if (task.partyId) {
          for (const ref of partyRef(db, task.partyId)) addRef(ref);
        }
      }
    } else {
      addRef({ collection: t.collection, id: t.recordId });
    }
  }

  const rawDate = params.date?.trim() || params.anchorMessage?.date || params.thread.lastDate;
  const date = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : todayYmd();
  const label = params.thread.subject?.trim() || (params.anchorMessage?.fromAddr ? `Email from ${params.anchorMessage.fromAddr}` : 'Email');

  const input: NoteInput = {
    about,
    kind: params.kind ?? 'email',
    date,
    author: params.authorId.trim(),
    byAgent: false,
    body,
    ...(sourceRef ? { source: { kind: 'email', ref: sourceRef, label } } : {}),
  };

  const reason = whyNotNote(db, notable, input) || whyNotDecide(input, false) || whyNotDuplicateSource(db, input);
  if (reason) return { error: reason };
  return { input };
}

export interface HumanTaskPreset {
  presetName: string;
  presetJobId?: string;
  presetProjectId?: string;
  presetPartyId?: string;
}

export function buildHumanTaskPreset(
  thread: Pick<LocalMailThread, 'subject' | 'linkedJobId' | 'linkedProjectId'>,
  links: readonly Pick<LocalThreadLink, 'collection' | 'recordId'>[],
  db: TasksDb,
): HumanTaskPreset {
  const linkedProject =
    links.find((l) => l.collection === 'projects')?.recordId || thread.linkedProjectId || undefined;
  const project = linkedProject ? db.projects.find((p) => p.id === linkedProject) : undefined;
  const linkedJob =
    project?.jobId || links.find((l) => l.collection === 'jobs')?.recordId || thread.linkedJobId || undefined;
  const linkedParty =
    links.find((l) => l.collection === 'people' || l.collection === 'accounts')?.recordId || undefined;

  const cleanSubject = (thread.subject || '').replace(/^(re|fwd|fw):\s*/i, '').trim();
  return {
    presetName: cleanSubject,
    ...(linkedJob ? { presetJobId: linkedJob } : {}),
    ...(linkedProject ? { presetProjectId: linkedProject } : {}),
    ...(linkedParty ? { presetPartyId: linkedParty } : {}),
  };
}

export function gmailThreadUrl(
  connectedEmail: string | null | undefined,
  isGmailProvider: boolean,
  threadId: string,
): string | null {
  if (!isGmailProvider || !connectedEmail || !threadId) return null;
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(connectedEmail)}#all/${encodeURIComponent(threadId)}`;
}

export interface LinkDisplayMeta {
  collection: MailLinkCollection;
  recordId: string;
  label: string;
  kindLabel: string;
  href: string | null;
}

export function resolveLinkMeta(
  db: TasksDb,
  collection: MailLinkCollection,
  recordId: string,
): LinkDisplayMeta {
  switch (collection) {
    case 'jobs': {
      const job = db.jobs.find((j) => j.id === recordId);
      return { collection, recordId, label: job?.name ?? recordId, kindLabel: 'Job', href: job ? jobHref(job.id) : null };
    }
    case 'projects': {
      const proj = db.projects.find((p) => p.id === recordId);
      return { collection, recordId, label: proj?.name ?? recordId, kindLabel: 'Project', href: proj ? projectHref(proj.id) : null };
    }
    case 'tasks': {
      const task = db.tasks.find((t) => t.id === recordId);
      return { collection, recordId, label: task?.name ?? recordId, kindLabel: 'Task', href: task ? `/projects?tab=tasks&id=${encodeURIComponent(task.id)}` : null };
    }
    case 'people': {
      const person = db.people.find((p) => p.id === recordId);
      const name = person ? `${person.firstName} ${person.lastName}`.trim() || person.email : recordId;
      return { collection, recordId, label: name, kindLabel: 'Person', href: person ? contactHref('person', person.id) : null };
    }
    case 'accounts': {
      const account = db.accounts.find((a) => a.id === recordId);
      return { collection, recordId, label: account?.name ?? recordId, kindLabel: 'Company', href: account ? contactHref('account', account.id) : null };
    }
  }
}

export function formatRecordKindSingular(collection: MailLinkCollection): string {
  switch (collection) {
    case 'jobs':
      return 'job';
    case 'projects':
      return 'project';
    case 'tasks':
      return 'task';
    case 'people':
      return 'person';
    case 'accounts':
      return 'company';
  }
}

export type ParticipantKind = 'self' | 'team' | 'person' | 'account' | 'unknown';
export type ParticipantRole = 'from' | 'to' | 'cc';

export interface ThreadParticipantSummary {
  email: string;
  displayName: string;
  kind: ParticipantKind;
  recordId?: string;
  href?: string;
  subtitle?: string;
  roles: ParticipantRole[];
}

export interface ResolvedAddressDisplay {
  displayName: string;
  email: string;
  kind: ParticipantKind;
  href?: string;
}

const PARTICIPANT_KIND_RANK: Record<ParticipantKind, number> = {
  person: 0,
  account: 0,
  unknown: 1,
  team: 2,
  self: 3,
};

const ROLE_ORDER: readonly ParticipantRole[] = ['from', 'to', 'cc'];

function buildOwnEmailSet(ownEmails?: readonly (string | null | undefined)[]): Set<string> {
  if (!ownEmails || ownEmails.length === 0) return new Set();
  const valid = ownEmails.filter((e): e is string => typeof e === 'string' && e.trim().length > 0);
  return new Set(extractAllEmailAddresses(valid));
}

function personCompanySubtitle(db: TasksDb, personId: string): string | undefined {
  const memberships = db.memberships.filter((m) => m.personId === personId);
  if (memberships.length === 0) return undefined;
  const preferred = memberships.find((m) => m.primary) ?? memberships[0];
  const account = db.accounts.find((a) => a.id === preferred.accountId);
  return account?.name || undefined;
}

/**
 * Splits a raw RFC-style address header list into individual address entries without breaking
 * quoted display names that contain commas (e.g. `"Doe, Jane" <jane@example.com>`).
 */
export function splitAddressHeaderEntries(rawAddrs: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of rawAddrs) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let current = '';
    let inQuotes = false;
    let angleDepth = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '"' && raw[i - 1] !== '\\') {
        inQuotes = !inQuotes;
        current += ch;
      } else if (!inQuotes && ch === '<') {
        angleDepth++;
        current += ch;
      } else if (!inQuotes && ch === '>' && angleDepth > 0) {
        angleDepth--;
        current += ch;
      } else if (!inQuotes && angleDepth === 0 && ch === ',') {
        const trimmed = current.trim();
        if (trimmed) out.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    }
    const tail = current.trim();
    if (tail) out.push(tail);
  }
  return out;
}

/**
 * Resolves a single raw email address string (e.g. `"Ana Mendes <ana@tile.co>"`) against
 * own connected email (`You`), CRM people/companies, and teammates.
 */
export function resolveAddressDisplay(
  db: TasksDb,
  rawAddr: string,
  ownEmails?: readonly (string | null | undefined)[],
): ResolvedAddressDisplay {
  const email = extractEmailAddress(rawAddr);
  if (!email) {
    return { displayName: rawAddr.trim(), email: '', kind: 'unknown' };
  }

  const ownSet = buildOwnEmailSet(ownEmails);
  if (ownSet.has(email)) {
    return { displayName: 'You', email, kind: 'self' };
  }

  for (const p of db.people) {
    if (extractEmailAddress(p.email) === email) {
      const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
      return { displayName: name, email, kind: 'person', href: contactHref('person', p.id) };
    }
  }

  for (const a of db.accounts) {
    if (extractEmailAddress(a.email) === email) {
      return { displayName: a.name, email, kind: 'account', href: contactHref('account', a.id) };
    }
  }

  for (const t of db.team) {
    if (t.email && extractEmailAddress(t.email) === email) {
      return { displayName: t.name, email, kind: 'team' };
    }
  }

  const parsed = parseHeaderDisplayName(rawAddr, email);
  return { displayName: parsed || email, email, kind: 'unknown' };
}

/**
 * Collects every unique participant across `fromAddr`, `toAddrs`, and `ccAddrs` of all messages
 * in a thread, resolved against CRM people, companies, teammates, and own connected email (`You`).
 * Ordered: CRM contacts first, then unknown external addresses, then teammates, then `You`.
 */
export function resolveThreadParticipants(
  db: TasksDb,
  messages: readonly Pick<LocalMailMessage, 'fromAddr' | 'toAddrs' | 'ccAddrs'>[],
  ownEmails?: readonly (string | null | undefined)[],
): ThreadParticipantSummary[] {
  const ownSet = buildOwnEmailSet(ownEmails);
  const headerNames = new Map<string, string>();
  const rolesByEmail = new Map<string, Set<ParticipantRole>>();
  const orderedEmails: string[] = [];

  const ingest = (raw: string, role: ParticipantRole) => {
    const emails = extractAllEmailAddresses(raw);
    for (const email of emails) {
      if (!headerNames.has(email)) {
        const parsed = parseHeaderDisplayName(raw, email);
        if (parsed) headerNames.set(email, parsed);
      }
      let roleSet = rolesByEmail.get(email);
      if (!roleSet) {
        roleSet = new Set();
        rolesByEmail.set(email, roleSet);
        orderedEmails.push(email);
      }
      roleSet.add(role);
    }
  };

  for (const msg of messages) {
    if (msg.fromAddr) ingest(msg.fromAddr, 'from');
    for (const addr of msg.toAddrs) ingest(addr, 'to');
    for (const addr of msg.ccAddrs) ingest(addr, 'cc');
  }

  const summaries: ThreadParticipantSummary[] = orderedEmails.map((email) => {
    const roleSet = rolesByEmail.get(email)!;
    const roles = ROLE_ORDER.filter((r) => roleSet.has(r));

    if (ownSet.has(email)) {
      const teamMember = db.team.find((t) => t.email && extractEmailAddress(t.email) === email);
      return {
        email,
        displayName: teamMember?.name || headerNames.get(email) || 'You',
        kind: 'self',
        ...(teamMember ? { recordId: teamMember.id } : {}),
        subtitle: 'You',
        roles,
      };
    }

    for (const p of db.people) {
      if (extractEmailAddress(p.email) === email) {
        const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
        const company = personCompanySubtitle(db, p.id);
        return {
          email,
          displayName: name,
          kind: 'person',
          recordId: p.id,
          href: contactHref('person', p.id),
          ...(company ? { subtitle: company } : {}),
          roles,
        };
      }
    }

    for (const a of db.accounts) {
      if (extractEmailAddress(a.email) === email) {
        const typeLabel = a.types[0];
        return {
          email,
          displayName: a.name,
          kind: 'account',
          recordId: a.id,
          href: contactHref('account', a.id),
          ...(typeLabel ? { subtitle: typeLabel } : {}),
          roles,
        };
      }
    }

    for (const t of db.team) {
      if (t.email && extractEmailAddress(t.email) === email) {
        return {
          email,
          displayName: t.name,
          kind: 'team',
          recordId: t.id,
          subtitle: 'Team',
          roles,
        };
      }
    }

    return {
      email,
      displayName: headerNames.get(email) || email,
      kind: 'unknown',
      roles,
    };
  });

  return summaries.sort((a, b) => PARTICIPANT_KIND_RANK[a.kind] - PARTICIPANT_KIND_RANK[b.kind]);
}

/**
 * Formats a concise inline summary for a project's `waitingOn` state, e.g. `Waiting on: Richard (4d)`
 * or `Waiting on: Us (2d)`. Returns `null` when nothing is set.
 */
export function formatWaitingOnSummary(
  db: TasksDb,
  waitingOn: WaitingOn | undefined,
  today: string = todayYmd(),
): string | null {
  if (!waitingOn) return null;

  let who = 'Contact';
  if (waitingOn.side === 'us') {
    who = 'Us';
  } else if (waitingOn.partyId) {
    const person = db.people.find((p) => p.id === waitingOn.partyId);
    if (person) {
      who = person.firstName.trim() || `${person.firstName} ${person.lastName}`.trim() || person.email || 'Contact';
    } else {
      const account = db.accounts.find((a) => a.id === waitingOn.partyId);
      if (account?.name) who = account.name;
    }
  }

  let ageLabel = '';
  if (/^\d{4}-\d{2}-\d{2}/.test(waitingOn.since) && /^\d{4}-\d{2}-\d{2}/.test(today)) {
    const sinceMs = Date.parse(`${waitingOn.since.slice(0, 10)}T12:00:00Z`);
    const todayMs = Date.parse(`${today.slice(0, 10)}T12:00:00Z`);
    if (Number.isFinite(sinceMs) && Number.isFinite(todayMs)) {
      const days = Math.max(0, Math.round((todayMs - sinceMs) / 86_400_000));
      ageLabel = ` (${days}d)`;
    }
  }

  return `Waiting on: ${who}${ageLabel}`;
}

function decodeHtmlEntitiesBasic(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n');
}

function isDangerousEmailUrl(rawValue: string): boolean {
  const decoded = decodeHtmlEntitiesBasic(rawValue)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase();
  return (
    decoded.startsWith('javascript:') ||
    decoded.startsWith('vbscript:') ||
    decoded.startsWith('data:text/html')
  );
}

function sanitizeTagAttributes(rawAttrs: string): string {
  let attrs = rawAttrs;
  // Strip inline event handlers (on*=) and srcdoc
  let prev = '';
  while (prev !== attrs) {
    prev = attrs;
    attrs = attrs.replace(
      /\s+(?:on[a-z0-9_-]*|srcdoc)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi,
      '',
    );
  }
  // Neutralize javascript:/vbscript:/data:text/html URLs in URL-bearing attributes
  attrs = attrs.replace(
    /(\s+(?:href|src|action|xlink:href|formaction|poster|background)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
    (full, prefix: string, dq?: string, sq?: string, bare?: string) => {
      const val = dq ?? sq ?? bare ?? '';
      if (!isDangerousEmailUrl(val)) return full;
      const isHref = /\bhref\s*=/i.test(prefix);
      return `${prefix}"${isHref ? '#' : ''}"`;
    },
  );
  return attrs;
}

/**
 * Sanitizes raw email HTML and wraps it in an isolated, strict-CSP HTML5 document for safe
 * rendering inside a sandboxed `<iframe srcDoc={...}>` (never `allow-scripts`, never `allow-same-origin`).
 */
export function buildSafeEmailHtmlDoc(
  rawHtml: string,
  opts?: { allowRemoteImages?: boolean },
): string {
  const allowRemoteImages = Boolean(opts?.allowRemoteImages);
  const csp = allowRemoteImages
    ? "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;";

  let sanitized = String(rawHtml ?? '');

  // Loop until stable to defeat nested tag evasion (e.g. <scr<script>ipt>)
  let prev = '';
  while (prev !== sanitized) {
    prev = sanitized;
    sanitized = sanitized
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, '')
      .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, '')
      .replace(/<applet\b[^>]*>[\s\S]*?<\/applet\s*>/gi, '')
      .replace(/<\/?(?:script|iframe|object|embed|applet|meta|base|form|link)\b[^>]*>/gi, '');
  }

  // Unwrap outer document shell tags so our strict <head> CSP & <base> are always authoritative
  sanitized = sanitized
    .replace(/<!doctype\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '');

  // Sanitize attributes on remaining HTML opening tags
  sanitized = sanitized.replace(/<([a-z][a-z0-9:-]*)(\s[^>]*?)?(\s*\/?)>/gi, (_full, tag: string, attrs = '', selfClose = '') => {
    const cleanAttrs = attrs ? sanitizeTagAttributes(attrs) : '';
    return `<${tag}${cleanAttrs}${selfClose}>`;
  });

  return [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<base target="_blank" rel="noopener noreferrer">',
    '<style>',
    'html, body { margin: 0; padding: 16px; background: #fff; color: #111827; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 14px; line-height: 1.5; max-width: 100%; overflow-wrap: break-word; word-wrap: break-word; }',
    'img { max-width: 100%; height: auto; }',
    'table { max-width: 100%; }',
    'pre, code { white-space: pre-wrap; overflow-wrap: break-word; }',
    'a { color: #1d4ed8; }',
    '</style>',
    '</head>',
    '<body>',
    sanitized,
    '</body>',
    '</html>',
  ].join('\n');
}
