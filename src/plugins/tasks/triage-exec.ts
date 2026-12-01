// Pure, idempotent reducer for applying Desktop triage proposals to BuildTrack data.
// Zero React or Electron dependencies so tests and server/tooling can execute it directly.
import {
  findBySourceRef,
  partyRef,
  putNote,
  whyNotDecide,
  whyNotDuplicateSource,
  whyNotNote,
  type NoteInput,
} from '../../core/notes/notes';
import { NOTE_KINDS, type Notable, type Note, type NoteKind, type RecordRef } from '../../core/notes/types';
import type { LocalTriageItem } from '../../desktop';
import { todayYmd } from '../../model';
import { buildProject, putProject, whyNotProject } from './projects';
import { buildTask, putTask, whyNotTask, type TaskFields } from './tasks';
import type { TasksDb, WaitingOn } from './types';

export interface ApplyTriageOptions {
  authorId: string;
  overrides?: Record<string, unknown>;
}

export interface ApplyTriageResult {
  db: TasksDb;
  applied: boolean;
  skippedDuplicate?: boolean;
  reason?: string;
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
      return applyNoteAction(db, notable, item, opts, merged, {
        kind: 'email',
        allowRationaleFallback: false,
        allowKindOverride: true,
      });

    case 'flag_change_order':
    case 'other':
      return applyNoteAction(db, notable, item, opts, merged, {
        kind: 'decision',
        decision: { status: 'proposed' },
        allowRationaleFallback: true,
        allowKindOverride: false,
      });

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
      return { db: putTask(db, task), applied: true };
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
      return { db: putTask(db, updated), applied: true };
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
        return { db: putProject(db, updated), applied: true };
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
      return { db: putProject(db, updated), applied: true };
    }

    case 'link_thread':
    case 'attach_file':
    case 'create_bill':
      return { db, applied: true };

    default:
      return { db, applied: false, reason: `Unsupported triage action: ${String(item.kind)}` };
  }
}
