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
import { buildTask, putTask, whyNotTask, type TaskFields } from './tasks';
import type { TasksDb } from './types';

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
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
}

function resolveAbout(db: TasksDb, item: LocalTriageItem, overrides?: Record<string, unknown>): RecordRef[] {
  const refs: RecordRef[] = [];
  const add = (ref: RecordRef) => {
    if (!refs.some((r) => r.collection === ref.collection && r.id === ref.id)) {
      refs.push(ref);
    }
  };

  const projectId = pickStr('projectId', overrides, item.payload, item.target);
  const jobId = pickStr('jobId', overrides, item.payload, item.target);
  const partyId = pickStr('partyId', overrides, item.payload, item.target);

  if (projectId) add({ collection: 'projects', id: projectId });
  if (jobId) add({ collection: 'jobs', id: jobId });
  if (partyId) {
    for (const ref of partyRef(db, partyId)) add(ref);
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
    about: resolveAbout(db, item, opts.overrides),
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

    case 'link_thread':
    case 'attach_file':
    case 'create_bill':
      return { db, applied: true };

    default:
      return { db, applied: false, reason: `Unsupported triage action: ${String(item.kind)}` };
  }
}
