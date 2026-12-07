// Browser-side helper to pull a mail attachment from BuildTrack Local Companion and upload it into BuildTrack storage.
import type { StoredFile } from '../../data';
import type { DesktopBridge } from '../../desktop';
import { fileSize, MAX_FILE_BYTES, putFile } from '../../files';
import { uid } from '../../model';

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

/**
 * Fetches bytes for a single mail attachment via Companion IPC, enforces the 25 MB limit,
 * stores the blob via `putFile()` (IndexedDB + Supabase team bucket when connected), and
 * returns the `StoredFile` descriptor ready to attach to a BuildTrack record.
 */
export async function pullAndUploadMailAttachment(
  bridge: DesktopBridge,
  messageId: string,
  attachmentIndex: number,
): Promise<StoredFile> {
  const payload = await bridge.fetchMailAttachmentBytes(messageId, attachmentIndex);
  if (payload.size > MAX_FILE_BYTES) {
    throw new Error(
      `"${payload.name}" is ${fileSize(payload.size)}, which exceeds BuildTrack's ${fileSize(MAX_FILE_BYTES)} upload limit.`,
    );
  }
  const blob = base64ToBlob(payload.base64, payload.mimeType);
  const fileId = uid('file');
  await putFile(fileId, blob);
  return {
    fileId,
    name: payload.name,
    type: payload.mimeType || 'application/octet-stream',
    size: payload.size,
    uploaded: new Date().toISOString(),
  };
}
