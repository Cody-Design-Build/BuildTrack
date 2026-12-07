// Pure helpers for identifying, collecting, and selecting PDF/image email attachments in /email.
import type { LocalMailAttachment, LocalMailMessage, LocalTriageItem } from '../../desktop';

export const MAX_MAIL_UPLOAD_BYTES = 25 * 1024 * 1024;

const PDF_OR_IMAGE_EXT_RE = /\.(?:pdf|png|jpe?g|gif|webp|bmp|heic|tiff?)$/i;

/** Returns true when a mail attachment is a PDF or image (by MIME type or filename extension). */
export function isPdfOrImageAttachment(
  att: Pick<LocalMailAttachment, 'name' | 'contentType'>,
): boolean {
  const ct = (att.contentType ?? '').trim().toLowerCase();
  if (ct === 'application/pdf' || ct.startsWith('image/')) return true;
  return PDF_OR_IMAGE_EXT_RE.test(att.name.trim());
}

/** Formats attachment byte counts concisely for chips and dialogs. */
export function formatAttachmentSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ProposalAttachmentChoice {
  key: string;
  messageId: string;
  attachmentIndex: number;
  attachment: LocalMailAttachment;
  isProposalMessage: boolean;
  tooLarge: boolean;
}

export function attachmentChoiceKey(messageId: string, attachmentIndex: number): string {
  return `${messageId}:${attachmentIndex}`;
}

/**
 * Collects PDF/image attachments from a thread's messages for a proposal card,
 * putting the proposal's own message first so the most relevant files appear first.
 */
export function collectProposalAttachments(
  messages: readonly LocalMailMessage[],
  item: Pick<LocalTriageItem, 'messageId'>,
): ProposalAttachmentChoice[] {
  const primary: ProposalAttachmentChoice[] = [];
  const secondary: ProposalAttachmentChoice[] = [];

  for (const msg of messages) {
    const isProposalMessage = msg.messageId === item.messageId;
    for (let idx = 0; idx < msg.attachments.length; idx++) {
      const att = msg.attachments[idx];
      if (!isPdfOrImageAttachment(att)) continue;
      const choice: ProposalAttachmentChoice = {
        key: attachmentChoiceKey(msg.messageId, idx),
        messageId: msg.messageId,
        attachmentIndex: idx,
        attachment: att,
        isProposalMessage,
        tooLarge: typeof att.size === 'number' && att.size > MAX_MAIL_UPLOAD_BYTES,
      };
      if (isProposalMessage) primary.push(choice);
      else secondary.push(choice);
    }
  }

  return [...primary, ...secondary];
}

function readPayloadString(payload: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = payload[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/**
 * Computes default checked attachment keys for a triage proposal:
 * - Auto-checked for `create_bill` and `attach_file` (matching explicit filename/index if provided,
 *   else all eligible PDF/image attachments on the proposal's message, falling back to thread attachments).
 * - Unchecked by default for `log_note`, `create_task`, `flag_change_order`, and other actions.
 */
export function defaultCheckedAttachmentKeys(
  item: Pick<LocalTriageItem, 'kind' | 'payload'>,
  choices: readonly ProposalAttachmentChoice[],
): Set<string> {
  if (item.kind !== 'create_bill' && item.kind !== 'attach_file') {
    return new Set();
  }

  const eligible = choices.filter((c) => !c.tooLarge);
  if (eligible.length === 0) return new Set();

  const rawIndex = item.payload.attachmentIndex;
  if (typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0) {
    const matched =
      eligible.find((c) => c.isProposalMessage && c.attachmentIndex === rawIndex) ??
      eligible.find((c) => c.attachmentIndex === rawIndex);
    if (matched) return new Set([matched.key]);
  }

  const wantedName = readPayloadString(
    item.payload,
    'attachmentName',
    'fileName',
    'filename',
  ).toLowerCase();
  if (wantedName) {
    const matched = eligible.filter(
      (c) => c.attachment.name.trim().toLowerCase() === wantedName,
    );
    if (matched.length > 0) return new Set(matched.map((c) => c.key));
  }

  const fromProposalMsg = eligible.filter((c) => c.isProposalMessage);
  const selected = fromProposalMsg.length > 0 ? fromProposalMsg : eligible;
  return new Set(selected.map((c) => c.key));
}
