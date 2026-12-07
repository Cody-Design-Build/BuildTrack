// Pure, idempotent reducer for applying Desktop triage proposals to BuildTrack data.
// Zero React or Electron dependencies so tests and server/tooling can execute it directly.
import { MAX_PARTS, type PartSpec } from '../../core/documents/package';
import { budgetLabel, setSignedCopy } from '../../core/money-in/budgets';
import { createBill, editBill, tradeCostCode } from '../../core/money-out/bills';
import {
  findBySourceRef,
  partyRef,
  putNote,
  recordOf,
  whyNotDecide,
  whyNotDuplicateSource,
  whyNotNote,
  type NoteInput,
} from '../../core/notes/notes';
import { NOTE_KINDS, type Notable, type Note, type NoteKind, type RecordRef } from '../../core/notes/types';
import type { StoredFile } from '../../data';
import type { LocalTriageItem } from '../../desktop';
import { addDays, localIso, round2, todayYmd, uid } from '../../model';
import { buildProject, putProject, whyNotProject } from './projects';
import { buildTask, putTask, whyNotTask, type TaskFields } from './tasks';
import type { TasksDb, WaitingOn } from './types';

export interface ApplyTriageOptions {
  authorId: string;
  overrides?: Record<string, unknown>;
  uploadedFiles?: StoredFile[];
}

export interface ApplyTriageResult {
  db: TasksDb;
  applied: boolean;
  skippedDuplicate?: boolean;
  reason?: string;
  createdId?: string;
}

function trimStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pickStr(key: string, ...sources: (Record<string, unknown> | undefined)[]): string {
  for (const src of sources) {
    if (src && key in src && src[key] !== undefined) {
      return trimStr(src[key]);
    }
  }
  return '';
}

function parseStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim());
}

function resolvePartyIdByName(db: TasksDb, partyName: string): string {
  const needle = partyName.trim().toLowerCase();
  if (!needle) return '';
  const person = db.people.find(
    (p) => `${p.firstName} ${p.lastName}`.trim().toLowerCase() === needle,
  );
  if (person) return person.id;
  const account = db.accounts.find((a) => a.name.trim().toLowerCase() === needle);
  return account ? account.id : '';
}

function extractEmail(raw: string): string {
  const match = /<([^<>]+)>/.exec(raw);
  const candidate = (match ? match[1] : raw).trim().toLowerCase();
  return candidate.includes('@') ? candidate : '';
}

function accountForPersonId(db: TasksDb, personId: string): string {
  const primary = db.memberships.find((m) => m.personId === personId && m.primary);
  const any = primary ?? db.memberships.find((m) => m.personId === personId);
  if (!any) return '';
  return db.accounts.some((a) => a.id === any.accountId) ? any.accountId : '';
}

/**
 * Resolves a vendor account ID from explicit `vendorId`, `partyId` (account or person→membership),
 * vendor/party name, or sender email address.
 */
export function resolveVendorId(
  db: TasksDb,
  ...sources: (Record<string, unknown> | undefined)[]
): string {
  const explicitVendor = pickStr('vendorId', ...sources);
  if (explicitVendor && db.accounts.some((a) => a.id === explicitVendor)) {
    return explicitVendor;
  }

  const explicitParty = pickStr('partyId', ...sources);
  if (explicitParty) {
    if (db.accounts.some((a) => a.id === explicitParty)) return explicitParty;
    const fromMembership = accountForPersonId(db, explicitParty);
    if (fromMembership) return fromMembership;
  }

  const vendorName =
    pickStr('vendorName', ...sources) ||
    pickStr('vendor', ...sources) ||
    pickStr('accountName', ...sources) ||
    pickStr('partyName', ...sources);
  if (vendorName) {
    const needle = vendorName.toLowerCase();
    const acct = db.accounts.find((a) => a.name.trim().toLowerCase() === needle);
    if (acct) return acct.id;
    const person = db.people.find(
      (p) => `${p.firstName} ${p.lastName}`.trim().toLowerCase() === needle,
    );
    if (person) {
      const fromMembership = accountForPersonId(db, person.id);
      if (fromMembership) return fromMembership;
    }
  }

  const rawEmail =
    pickStr('senderEmail', ...sources) ||
    pickStr('fromEmail', ...sources) ||
    pickStr('fromAddr', ...sources) ||
    pickStr('email', ...sources);
  const email = extractEmail(rawEmail);
  if (email) {
    const acct = db.accounts.find((a) => a.email.trim().toLowerCase() === email);
    if (acct) return acct.id;
    const person = db.people.find((p) => p.email.trim().toLowerCase() === email);
    if (person) {
      const fromMembership = accountForPersonId(db, person.id);
      if (fromMembership) return fromMembership;
    }
  }

  return '';
}

function parseOptionalAmount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return round2(value);
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[$,\s]/g, '');
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return round2(n);
  }
  return undefined;
}

function parseOptionalYmd(value: unknown): string | undefined {
  const s = trimStr(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
}

function appendUniqueFiles(existing: readonly StoredFile[], incoming: readonly StoredFile[]): StoredFile[] {
  const seen = new Set(existing.map((f) => f.fileId));
  const added = incoming.filter((f) => f.fileId && !seen.has(f.fileId) && Boolean(seen.add(f.fileId)));
  return added.length > 0 ? [...existing, ...added] : [...existing];
}

export interface CreateDraftBillInput {
  jobId: string;
  vendorId: string;
  vendorRef?: string;
  title?: string;
  date?: string;
  due?: string;
  amount?: number;
  costCodeId?: string;
  lineDescription?: string;
  notes?: string;
  attachments?: readonly StoredFile[];
  id?: string;
}

/** Creates a Draft vendor bill on `jobId` with optional header fields, single charge line, and attachments. */
export function createDraftBillWithFiles(
  db: TasksDb,
  input: CreateDraftBillInput,
): ApplyTriageResult {
  if (!input.jobId || !db.jobs.some((j) => j.id === input.jobId)) {
    return { db, applied: false, reason: 'Select a valid job for the bill.' };
  }
  if (!input.vendorId || !db.accounts.some((a) => a.id === input.vendorId)) {
    return { db, applied: false, reason: 'Could not resolve a vendor account for the bill.' };
  }

  const billId = input.id ?? uid('bill');
  let next = createBill(db, input.jobId, input.vendorId, billId);
  const validCostCodeId =
    input.costCodeId && db.costCodes.some((c) => c.id === input.costCodeId)
      ? input.costCodeId
      : tradeCostCode(next, input.vendorId);

  next = editBill(next, billId, (b) => {
    const date = input.date ?? b.date;
    const due = input.due ?? (input.date ? addDays(input.date, 30) : b.due);
    const title = input.title ?? '';
    const lines =
      input.amount !== undefined
        ? [
            {
              id: uid('bl'),
              description: input.lineDescription?.trim() || title || 'Vendor invoice',
              costCodeId: validCostCodeId,
              amount: round2(input.amount),
            },
          ]
        : validCostCodeId
          ? [{ ...b.lines[0], costCodeId: validCostCodeId }]
          : b.lines;

    return {
      vendorRef: input.vendorRef ?? '',
      title,
      date,
      due,
      lines,
      notes: input.notes ?? '',
      attachments: input.attachments && input.attachments.length > 0 ? [...input.attachments] : b.attachments,
    };
  });

  return { db: next as TasksDb, applied: true, createdId: billId };
}

/** Appends uploaded files immutably to a Bill's `attachments`. */
export function attachFilesToBill(
  db: TasksDb,
  billId: string,
  files: readonly StoredFile[],
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  const bill = db.bills.find((b) => b.id === billId);
  if (!bill) return { db, applied: false, reason: `There's no bill ${billId}.` };
  const next = editBill(db, billId, (b) => ({
    attachments: appendUniqueFiles(b.attachments, files),
  })) as TasksDb;
  return { db: next, applied: true };
}

/** Attaches standalone uploaded files to a notable record (`fileRefs` + `fileLinks`) immutably. */
export function attachStandaloneFiles(
  db: TasksDb,
  notable: Notable[],
  files: readonly StoredFile[],
  to: RecordRef,
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  if (!notable.some((n) => n.collection === to.collection) || !recordOf(db, to)) {
    return { db, applied: false, reason: `Cannot attach files to ${to.collection} record ${to.id}.` };
  }

  const rawDb = db as unknown as Record<string, unknown>;
  const prevRefs = Array.isArray(rawDb.fileRefs)
    ? (rawDb.fileRefs as Array<{ id: string; name: string; path: string; size: number; modified: string }>)
    : [];
  const prevLinks = Array.isArray(rawDb.fileLinks)
    ? (rawDb.fileLinks as Array<{ id: string; file: string; to: RecordRef }>)
    : [];

  let nextRefs = prevRefs;
  let nextLinks = prevLinks;

  for (const file of files) {
    const ref = `stored:${file.fileId}`;
    if (!nextRefs.some((r) => r.id === ref)) {
      nextRefs = [
        ...nextRefs,
        { id: ref, name: file.name, path: '', size: file.size, modified: file.uploaded },
      ];
    }
    const linkId = `${ref}|${to.collection}:${to.id}`;
    if (!nextLinks.some((l) => l.id === linkId)) {
      nextLinks = [
        ...nextLinks,
        { id: linkId, file: ref, to: { collection: to.collection, id: to.id } },
      ];
    }
  }

  if (nextRefs === prevRefs && nextLinks === prevLinks) {
    return { db, applied: true };
  }

  return {
    db: { ...db, fileRefs: nextRefs, fileLinks: nextLinks } as TasksDb,
    applied: true,
  };
}

/** Attaches an uploaded file as a Proposal/CO's `signedCopy` (and any extra files to its job). */
export function attachFilesToBudgetSignedCopy(
  db: TasksDb,
  notable: Notable[],
  budgetId: string,
  files: readonly StoredFile[],
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  const budget = db.budgets.find((b) => b.id === budgetId);
  if (!budget) return { db, applied: false, reason: `There's no proposal or change order ${budgetId}.` };
  if (budget.status !== 'Sent' && budget.status !== 'Approved') {
    return {
      db,
      applied: false,
      reason: `${budgetLabel(budget)} is ${budget.status}; signed copies can only be attached to Sent or Approved proposals and change orders.`,
    };
  }
  let next = setSignedCopy(db, budgetId, files[0]) as TasksDb;
  if (files.length > 1 && budget.jobId) {
    const extra = attachStandaloneFiles(next, notable, files.slice(1), {
      collection: 'jobs',
      id: budget.jobId,
    });
    if (extra.applied) next = extra.db;
  }
  return { db: next, applied: true };
}

/** Appends uploaded files immutably to a BidPackage's `attachments`. */
export function attachFilesToBidPackage(
  db: TasksDb,
  bidPackageId: string,
  files: readonly StoredFile[],
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  const rawDb = db as unknown as Record<string, unknown>;
  const list = Array.isArray(rawDb.bidPackages)
    ? (rawDb.bidPackages as Array<{ id: string; attachments?: StoredFile[]; updated?: string }>)
    : [];
  const target = list.find((p) => p.id === bidPackageId);
  if (!target) return { db, applied: false, reason: `There's no bid package ${bidPackageId}.` };

  const updatedList = list.map((p) =>
    p.id === bidPackageId
      ? {
          ...p,
          attachments: appendUniqueFiles(p.attachments ?? [], files),
          updated: localIso(),
        }
      : p,
  );
  return { db: { ...db, bidPackages: updatedList } as TasksDb, applied: true };
}

/** Appends uploaded files immutably to a Bid's `attachments`. */
export function attachFilesToBid(
  db: TasksDb,
  bidId: string,
  files: readonly StoredFile[],
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  const rawDb = db as unknown as Record<string, unknown>;
  const list = Array.isArray(rawDb.bids)
    ? (rawDb.bids as Array<{ id: string; attachments?: StoredFile[] }>)
    : [];
  const target = list.find((b) => b.id === bidId);
  if (!target) return { db, applied: false, reason: `There's no bid ${bidId}.` };

  const updatedList = list.map((b) =>
    b.id === bidId
      ? {
          ...b,
          attachments: appendUniqueFiles(b.attachments ?? [], files),
        }
      : b,
  );
  return { db: { ...db, bids: updatedList } as TasksDb, applied: true };
}

/** Appends uploaded files immutably as `{ file }` parts on a Draft Document Package (`packageParts`). */
export function attachFilesToDraftPackage(
  db: TasksDb,
  packageId: string,
  files: readonly StoredFile[],
): ApplyTriageResult {
  if (files.length === 0) return { db, applied: false, reason: 'Select at least one attachment to attach.' };
  const rawDb = db as unknown as Record<string, unknown>;
  const packages = Array.isArray(rawDb.packages)
    ? (rawDb.packages as Array<{ id: string; name?: string; status?: string }>)
    : [];
  const pkg = packages.find((p) => p.id === packageId);
  if (!pkg) return { db, applied: false, reason: `There's no package ${packageId}.` };
  if (pkg.status !== 'Draft') {
    return {
      db,
      applied: false,
      reason: `${pkg.name || packageId} is ${pkg.status || 'locked'}; only Draft packets can accept new files.`,
    };
  }

  const prevParts = Array.isArray(rawDb.packageParts)
    ? (rawDb.packageParts as Array<{ id: string; packageId: string; part: PartSpec }>)
    : [];
  const existingForPkg = prevParts.filter((p) => p.packageId === packageId);
  const existingFileIds = new Set(
    existingForPkg.flatMap((p) => ('file' in p.part ? [p.part.file.fileId] : [])),
  );
  const toAdd = files.filter((f) => f.fileId && !existingFileIds.has(f.fileId));
  if (existingForPkg.length + toAdd.length > MAX_PARTS) {
    return {
      db,
      applied: false,
      reason: `${pkg.name || packageId} would exceed the ${MAX_PARTS}-part limit.`,
    };
  }
  if (toAdd.length === 0) return { db, applied: true };

  const newParts = toAdd.map((file) => ({
    id: uid('pp'),
    packageId,
    part: { file } as PartSpec,
  }));
  return {
    db: { ...db, packageParts: [...prevParts, ...newParts] } as TasksDb,
    applied: true,
  };
}

function resolveStandaloneAttachmentTarget(
  db: TasksDb,
  notable: Notable[],
  item: LocalTriageItem,
  overrides?: Record<string, unknown>,
): RecordRef | null {
  const jobId = pickStr('jobId', overrides, item.payload, item.target);
  if (jobId && notable.some((n) => n.collection === 'jobs') && recordOf(db, { collection: 'jobs', id: jobId })) {
    return { collection: 'jobs', id: jobId };
  }
  const projectId = pickStr('projectId', overrides, item.payload, item.target);
  if (projectId) {
    if (notable.some((n) => n.collection === 'projects') && recordOf(db, { collection: 'projects', id: projectId })) {
      return { collection: 'projects', id: projectId };
    }
    const proj = db.projects.find((p) => p.id === projectId);
    if (proj?.jobId && notable.some((n) => n.collection === 'jobs') && recordOf(db, { collection: 'jobs', id: proj.jobId })) {
      return { collection: 'jobs', id: proj.jobId };
    }
  }
  const partyId = pickStr('partyId', overrides, item.payload, item.target);
  if (partyId) {
    for (const ref of partyRef(db, partyId)) {
      if (notable.some((n) => n.collection === ref.collection) && recordOf(db, ref)) {
        return ref;
      }
    }
  }
  for (const ref of resolveAbout(db, notable, item, overrides)) {
    if (notable.some((n) => n.collection === ref.collection) && recordOf(db, ref)) {
      return ref;
    }
  }
  return null;
}

function withOptionalStandaloneAttachments(
  result: ApplyTriageResult,
  notable: Notable[],
  item: LocalTriageItem,
  opts: ApplyTriageOptions,
): ApplyTriageResult {
  if (!result.applied || !opts.uploadedFiles || opts.uploadedFiles.length === 0) {
    return result;
  }
  const target = resolveStandaloneAttachmentTarget(result.db, notable, item, opts.overrides);
  if (!target) return result;
  const attached = attachStandaloneFiles(result.db, notable, opts.uploadedFiles, target);
  return attached.applied ? { ...result, db: attached.db } : result;
}

function resolveAbout(
  db: TasksDb,
  notable: Notable[],
  item: LocalTriageItem,
  overrides?: Record<string, unknown>,
): RecordRef[] {
  const refs: RecordRef[] = [];
  const add = (ref: RecordRef) => {
    if (!refs.some((r) => r.collection === ref.collection && r.id === ref.id)) {
      refs.push(ref);
    }
  };

  const projectId = pickStr('projectId', overrides, item.payload, item.target);
  const jobId = pickStr('jobId', overrides, item.payload, item.target);
  const partyId = pickStr('partyId', overrides, item.payload, item.target);
  const taskId = pickStr('taskId', overrides, item.payload, item.target);

  if (projectId) add({ collection: 'projects', id: projectId });
  if (jobId) add({ collection: 'jobs', id: jobId });
  if (partyId) {
    for (const ref of partyRef(db, partyId)) add(ref);
  }
  if (taskId) {
    const task = db.tasks.find((t) => t.id === taskId);
    if (task) {
      if (notable.some((n) => n.collection === 'tasks')) {
        add({ collection: 'tasks', id: task.id });
      }
      if (task.projectId) add({ collection: 'projects', id: task.projectId });
      if (task.jobId) add({ collection: 'jobs', id: task.jobId });
      if (task.partyId) {
        for (const ref of partyRef(db, task.partyId)) add(ref);
      }
    }
  }

  const rawAbout = overrides?.about ?? item.payload.about ?? item.target.about;
  if (Array.isArray(rawAbout)) {
    for (const entry of rawAbout) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const collection = trimStr((entry as Record<string, unknown>).collection);
        const id = trimStr((entry as Record<string, unknown>).id);
        if (collection && id) add({ collection, id });
      }
    }
  }

  return refs;
}

function resolveDate(merged: Record<string, unknown>, item: LocalTriageItem): string {
  const explicit = trimStr(merged.date);
  if (/^\d{4}-\d{2}-\d{2}/.test(explicit)) return explicit.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(item.createdAt)) return item.createdAt.slice(0, 10);
  return todayYmd();
}

function resolveSource(item: LocalTriageItem, merged: Record<string, unknown>): Note['source'] | undefined {
  const ref = item.sourceRef.trim();
  if (!ref) return undefined;
  const label = pickStr('sourceLabel', merged) || pickStr('label', merged) || pickStr('subject', merged);
  return {
    kind: 'email',
    ref,
    ...(label ? { label } : {}),
  };
}

function resolveDecision(
  merged: Record<string, unknown>,
  fallback: Note['decision'] | undefined,
): Note['decision'] | undefined {
  const raw = merged.decision;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.status === 'proposed' || obj.status === 'decided' || obj.status === 'reversed') {
      const decidedBy = trimStr(obj.decidedBy);
      return {
        status: obj.status,
        ...(decidedBy ? { decidedBy } : {}),
      };
    }
  }
  return fallback;
}

function resolveNoteBody(
  item: LocalTriageItem,
  overrides: Record<string, unknown> | undefined,
  allowRationaleFallback: boolean,
): string {
  if (overrides && 'body' in overrides) return trimStr(overrides.body);
  if ('body' in item.payload) return trimStr(item.payload.body);
  if ('note' in item.payload) return trimStr(item.payload.note);
  if ('text' in item.payload) return trimStr(item.payload.text);
  if ('summary' in item.payload) return trimStr(item.payload.summary);
  return allowRationaleFallback ? item.rationale.trim() : '';
}

function applyNoteAction(
  db: TasksDb,
  notable: Notable[],
  item: LocalTriageItem,
  opts: ApplyTriageOptions,
  merged: Record<string, unknown>,
  defaults: { kind: NoteKind; decision?: Note['decision']; allowRationaleFallback: boolean; allowKindOverride: boolean },
): ApplyTriageResult {
  const sourceRef = item.sourceRef.trim();
  if (sourceRef && findBySourceRef(db, sourceRef)) {
    return { db, applied: false, skippedDuplicate: true };
  }

  const rawKind = trimStr(merged.kind);
  const kind: NoteKind =
    defaults.allowKindOverride && (NOTE_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as NoteKind)
      : defaults.kind;

  const source = resolveSource(item, merged);
  const decision = resolveDecision(merged, defaults.decision);
  const input: NoteInput = {
    about: resolveAbout(db, notable, item, opts.overrides),
    kind,
    date: resolveDate(merged, item),
    author: opts.authorId.trim(),
    byAgent: true,
    body: resolveNoteBody(item, opts.overrides, defaults.allowRationaleFallback),
    ...(source ? { source } : {}),
    ...(decision ? { decision } : {}),
  };

  const reason = whyNotNote(db, notable, input) || whyNotDecide(input, true) || whyNotDuplicateSource(db, input);
  if (reason) return { db, applied: false, reason };

  return { db: putNote(db, notable, input) as TasksDb, applied: true };
}

export function applyTriageItem(
  db: TasksDb,
  notable: Notable[],
  item: LocalTriageItem,
  opts: ApplyTriageOptions,
): ApplyTriageResult {
  const merged: Record<string, unknown> = { ...item.payload, ...(opts.overrides ?? {}) };

  switch (item.kind) {
    case 'log_note':
      return withOptionalStandaloneAttachments(
        applyNoteAction(db, notable, item, opts, merged, {
          kind: 'email',
          allowRationaleFallback: false,
          allowKindOverride: true,
        }),
        notable,
        item,
        opts,
      );

    case 'flag_change_order':
    case 'other':
      return withOptionalStandaloneAttachments(
        applyNoteAction(db, notable, item, opts, merged, {
          kind: 'decision',
          decision: { status: 'proposed' },
          allowRationaleFallback: true,
          allowKindOverride: false,
        }),
        notable,
        item,
        opts,
      );

    case 'create_task': {
      const name =
        opts.overrides && 'name' in opts.overrides
          ? trimStr(opts.overrides.name)
          : 'name' in merged
            ? trimStr(merged.name)
            : trimStr(merged.title);
      const task = buildTask({
        name,
        projectId: pickStr('projectId', opts.overrides, item.payload, item.target),
        jobId: pickStr('jobId', opts.overrides, item.payload, item.target),
        partyId: pickStr('partyId', opts.overrides, item.payload, item.target),
        due: trimStr(merged.due),
        type: trimStr(merged.type),
        assignees: parseStringList(merged.assignees) ?? [],
        waitingOnParty: typeof merged.waitingOnParty === 'boolean' ? merged.waitingOnParty : false,
      });
      const reason = whyNotTask(db, task);
      if (reason) return { db, applied: false, reason };
      return withOptionalStandaloneAttachments(
        { db: putTask(db, task), applied: true, createdId: task.id },
        notable,
        item,
        opts,
      );
    }

    case 'update_task': {
      const taskId = pickStr('taskId', opts.overrides, item.payload, item.target);
      if (!taskId) return { db, applied: false, reason: 'Missing taskId to update.' };
      const existing = db.tasks.find((t) => t.id === taskId);
      if (!existing) return { db, applied: false, reason: `There's no task ${taskId}.` };

      const fields: TaskFields = {
        name:
          'name' in merged
            ? trimStr(merged.name)
            : 'title' in merged
              ? trimStr(merged.title)
              : existing.name,
        ...('projectId' in merged ? { projectId: trimStr(merged.projectId) } : {}),
        ...('jobId' in merged ? { jobId: trimStr(merged.jobId) } : {}),
        ...('partyId' in merged ? { partyId: trimStr(merged.partyId) } : {}),
        ...('due' in merged ? { due: trimStr(merged.due) } : {}),
        ...('type' in merged ? { type: trimStr(merged.type) } : {}),
        ...(Array.isArray(merged.assignees) ? { assignees: parseStringList(merged.assignees) ?? [] } : {}),
        ...(typeof merged.done === 'boolean' ? { done: merged.done } : {}),
        ...(typeof merged.waitingOnParty === 'boolean' ? { waitingOnParty: merged.waitingOnParty } : {}),
      };
      const updated = buildTask(fields, existing);
      const reason = whyNotTask(db, updated);
      if (reason) return { db, applied: false, reason };
      return withOptionalStandaloneAttachments(
        { db: putTask(db, updated), applied: true },
        notable,
        item,
        opts,
      );
    }

    case 'update_waiting_on': {
      const projectId = pickStr('projectId', opts.overrides, item.payload, item.target);
      if (!projectId) return { db, applied: false, reason: 'Missing projectId to update waitingOn.' };
      const existing = db.projects.find((p) => p.id === projectId);
      if (!existing) return { db, applied: false, reason: `There's no project ${projectId}.` };

      if (merged.clear === true || merged.waitingOn === null) {
        const updated = buildProject({ name: existing.name, waitingOn: undefined }, existing);
        const reason = whyNotProject(db, updated);
        if (reason) return { db, applied: false, reason };
        return withOptionalStandaloneAttachments(
          { db: putProject(db, updated), applied: true },
          notable,
          item,
          opts,
        );
      }

      const raw =
        merged.waitingOn && typeof merged.waitingOn === 'object' && !Array.isArray(merged.waitingOn)
          ? (merged.waitingOn as Record<string, unknown>)
          : merged;

      const explicitPartyId =
        trimStr(raw.partyId) || pickStr('partyId', opts.overrides, item.payload, item.target);
      const partyName = trimStr(raw.partyName);
      const partyId = explicitPartyId || (partyName ? resolvePartyIdByName(db, partyName) : '');
      const note = trimStr(raw.note) || trimStr(raw.what);

      let side: WaitingOn['side'] | undefined;
      if (raw.side === 'us' || raw.side === 'party') {
        side = raw.side;
      } else if (partyId || partyName) {
        side = 'party';
      } else if (note) {
        side = 'us';
      }

      if (!side) {
        return {
          db,
          applied: false,
          reason: 'Missing waitingOn details (provide waitingOn or clear: true).',
        };
      }

      const rawSince = trimStr(raw.since);
      const since = /^\d{4}-\d{2}-\d{2}/.test(rawSince) ? rawSince.slice(0, 10) : resolveDate(merged, item);
      const waitingOn: WaitingOn = {
        side,
        ...(partyId ? { partyId } : {}),
        since,
        ...(note ? { note } : {}),
      };

      const updated = buildProject({ name: existing.name, waitingOn }, existing);
      const reason = whyNotProject(db, { ...updated, waitingOn });
      if (reason) return { db, applied: false, reason };
      return withOptionalStandaloneAttachments(
        { db: putProject(db, updated), applied: true },
        notable,
        item,
        opts,
      );
    }

    case 'create_bill': {
      const explicitJobId = pickStr('jobId', opts.overrides, item.payload, item.target);
      const projectId = pickStr('projectId', opts.overrides, item.payload, item.target);
      const jobId =
        explicitJobId ||
        (projectId ? db.projects.find((p) => p.id === projectId)?.jobId ?? '' : '');
      const vendorId = resolveVendorId(db, opts.overrides, item.payload, item.target);
      const vendorRef =
        pickStr('vendorRef', opts.overrides, item.payload) ||
        pickStr('invoiceNumber', opts.overrides, item.payload) ||
        pickStr('ref', opts.overrides, item.payload);
      const title =
        pickStr('title', opts.overrides, item.payload) || trimStr(item.summary);
      const date = parseOptionalYmd(merged.date);
      const due = parseOptionalYmd(merged.due);
      const amount = parseOptionalAmount(merged.amount);
      const costCodeId = pickStr('costCodeId', opts.overrides, item.payload);
      const lineDescription =
        pickStr('lineDescription', opts.overrides, item.payload) ||
        pickStr('description', opts.overrides, item.payload);
      const notes = pickStr('notes', opts.overrides, item.payload);

      return createDraftBillWithFiles(db, {
        jobId,
        vendorId,
        vendorRef,
        title,
        date,
        due,
        amount,
        costCodeId,
        lineDescription,
        notes,
        attachments: opts.uploadedFiles ?? [],
      });
    }

    case 'attach_file': {
      const files = opts.uploadedFiles ?? [];
      if (files.length === 0) {
        return { db, applied: false, reason: 'Select at least one attachment to attach.' };
      }

      const billId = pickStr('billId', opts.overrides, item.payload, item.target);
      if (billId) return attachFilesToBill(db, billId, files);

      const budgetId = pickStr('budgetId', opts.overrides, item.payload, item.target);
      if (budgetId) return attachFilesToBudgetSignedCopy(db, notable, budgetId, files);

      const bidId = pickStr('bidId', opts.overrides, item.payload, item.target);
      if (bidId) return attachFilesToBid(db, bidId, files);

      const bidPackageId = pickStr('bidPackageId', opts.overrides, item.payload, item.target);
      if (bidPackageId) return attachFilesToBidPackage(db, bidPackageId, files);

      const packageId = pickStr('packageId', opts.overrides, item.payload, item.target);
      if (packageId) return attachFilesToDraftPackage(db, packageId, files);

      const fallbackTarget = resolveStandaloneAttachmentTarget(db, notable, item, opts.overrides);
      if (fallbackTarget) return attachStandaloneFiles(db, notable, files, fallbackTarget);

      return {
        db,
        applied: false,
        reason: 'Missing target record (bill, proposal, bid, packet, job, project, or contact) for attachment.',
      };
    }

    case 'link_thread':
      return withOptionalStandaloneAttachments({ db, applied: true }, notable, item, opts);

    default:
      return { db, applied: false, reason: `Unsupported triage action: ${String(item.kind)}` };
  }
}
