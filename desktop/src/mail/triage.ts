import { randomUUID } from 'node:crypto';
import { findBySourceRef } from '../../../src/core/notes/notes';
import type { Db } from '../../../src/data';
import type { LocalTriageItem, TriageActionKind, TriageBucket } from '../../../src/desktop';
import type { LocalDb } from '../db';

export const MAX_NOTE_SUMMARY_CHARS = 1500;
export const MAX_TRIAGE_SUMMARY_CHARS = 400;

export const TRIAGE_ACTION_KINDS: readonly TriageActionKind[] = [
  'create_task',
  'update_task',
  'update_waiting_on',
  'link_thread',
  'log_note',
  'create_bill',
  'flag_change_order',
  'attach_file',
  'other',
];

export const TRIAGE_BUCKETS: readonly TriageBucket[] = [
  'decision',
  'action',
  'fyi',
  'unmatched',
];

export interface TriageProposalCheckInput {
  messageId: string;
  kind: TriageActionKind;
  target?: Record<string, unknown>;
  payload: Record<string, unknown>;
  bucket?: TriageBucket;
  summary?: string;
}

export interface ProposeTriageInput extends TriageProposalCheckInput {
  proposedBy: string;
  rationale: string;
}

/**
 * Pure validation rule for local triage proposals (`''` when allowed, otherwise an actionable
 * refusal). Enforces grounded local message existence, cloud `source.ref` deduplication for
 * `log_note` (preventing CC-teammate duplicates), concise summary limits (no raw email dumps),
 * required payload/target fields, bucket/summary bounds, and no duplicate pending
 * `(messageId, kind)` proposals.
 */
export function whyNotTriageProposal(
  localDb: LocalDb,
  cloudDb: Db,
  input: TriageProposalCheckInput,
): string {
  const messageId = input.messageId.trim();
  if (!messageId) {
    return 'A triage proposal requires a non-empty local messageId.';
  }
  const msg = localDb.getMessage(messageId);
  if (!msg) {
    return `No local mail message with id "${messageId}". Read messages with mail_unfiled, mail_thread, or mail_search first.`;
  }

  if (!TRIAGE_ACTION_KINDS.includes(input.kind)) {
    return `Invalid triage action kind "${String(input.kind)}". Expected one of: ${TRIAGE_ACTION_KINDS.join(', ')}.`;
  }

  if (input.bucket !== undefined && !TRIAGE_BUCKETS.includes(input.bucket)) {
    return `Invalid triage bucket "${String(input.bucket)}". Expected one of: ${TRIAGE_BUCKETS.join(', ')}.`;
  }

  if (input.summary !== undefined) {
    if (typeof input.summary !== 'string') {
      return 'Triage proposal summary must be a string.';
    }
    if (input.summary.trim().length > MAX_TRIAGE_SUMMARY_CHARS) {
      return `Triage proposal summary is ${input.summary.trim().length} characters (max ${MAX_TRIAGE_SUMMARY_CHARS}).`;
    }
  }

  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    return 'Triage proposal payload must be a JSON object.';
  }

  if (input.kind === 'log_note') {
    const existingNote = findBySourceRef(cloudDb, msg.sourceRef);
    if (existingNote) {
      return `Email "${msg.sourceRef}" was already logged to BuildTrack as note ${existingNote.id} (${existingNote.date}). Skip duplicate logging.`;
    }
    const body = input.payload.body;
    if (typeof body !== 'string' || body.trim().length === 0) {
      return 'A log_note triage proposal requires a non-empty summary string in payload.body.';
    }
    if (body.length > MAX_NOTE_SUMMARY_CHARS) {
      return `payload.body is ${body.length} characters (max ${MAX_NOTE_SUMMARY_CHARS}). Summarize the key facts instead of pasting raw email bodies.`;
    }
  }

  if (input.kind === 'create_task') {
    const name = input.payload.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      return 'A create_task triage proposal requires a non-empty string in payload.name.';
    }
  }

  if (input.kind === 'update_waiting_on') {
    const projectId =
      typeof input.target?.projectId === 'string' ? input.target.projectId.trim() : '';
    if (!projectId) {
      return 'An update_waiting_on triage proposal requires a non-empty target.projectId.';
    }
  }

  const pending = localDb.listTriageItems({ status: 'pending', limit: 100_000 });
  const duplicate = pending.find(
    (item) => item.messageId === msg.messageId && item.kind === input.kind,
  );
  if (duplicate) {
    return `A pending "${input.kind}" triage proposal (${duplicate.id}) already exists for message "${msg.messageId}".`;
  }

  return '';
}

/**
 * Validates and inserts a grounded pending triage proposal into private `local.db`.
 * Never writes to Supabase `cloudDb`.
 */
export function proposeTriageItem(
  localDb: LocalDb,
  cloudDb: Db,
  input: ProposeTriageInput,
): LocalTriageItem {
  const proposedBy = input.proposedBy.trim();
  if (!proposedBy) {
    throw new Error('A triage proposal requires a non-empty proposedBy.');
  }
  const rationale = input.rationale.trim();
  if (!rationale) {
    throw new Error('A triage proposal requires a non-empty rationale.');
  }

  const problem = whyNotTriageProposal(localDb, cloudDb, input);
  if (problem) {
    throw new Error(problem);
  }

  const msg = localDb.getMessage(input.messageId.trim())!;
  return localDb.insertTriageItem({
    id: `tri_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    proposedBy,
    messageId: msg.messageId,
    sourceRef: msg.sourceRef,
    kind: input.kind,
    target: input.target ?? {},
    payload: input.payload,
    rationale,
    bucket: input.bucket ?? 'action',
    summary: input.summary?.trim() ?? '',
  });
}
