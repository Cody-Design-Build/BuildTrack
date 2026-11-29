// Sends one file into a Dropbox folder through the Files service (src/files-server/upload.ts),
// without the browser ever holding a Dropbox token:
//
// - up to UPLOAD_DIRECT_MAX (the server decides), the server makes a one-use Dropbox upload link for the path it fixed,
//   and the file goes from here straight to Dropbox; the server then finds the saved file;
// - above it, the file goes to /api/files in UPLOAD_CHUNK pieces, each relayed into an upload
//   session, and the server commits the session into the folder.
//
// Each file is hashed as Dropbox hashes it (SHA-256 of each 4 MiB block's SHA-256): every chunk
// carries its own hash, which Dropbox checks, and the saved file's hash must equal the file's.
// A step that fails is tried once more, then the upload stops with Dropbox's or the service's
// sentence; a rate limit is waited out (Retry-After) without counting as a failure. An unfinished
// upload session is left as it is: it was never written into any folder, and Dropbox lets it go
// after 7 days.
import { CHUNK_HEADER, UPLOAD_CHUNK, type UploadedReply } from '../../files-server/api';
import { askFiles, filesAnswer, FilesFailure, filesHeaders } from './client';

/** Where one upload is, for its row: hashing the file, sending (bytes so far), waiting out a rate limit, or Dropbox saving it. */
export type Progress = { step: 'hashing' } | { step: 'sending'; sent: number } | { step: 'waiting'; seconds: number } | { step: 'saving' };

/** Rate limits waited out per step before giving up, and the longest wait taken. */
const WAITS = 5;
const WAIT_MAX = 60;

const sha256 = async (data: BufferSource) => new Uint8Array(await crypto.subtle.digest('SHA-256', data)) as Uint8Array<ArrayBuffer>;
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const joined = (parts: Uint8Array<ArrayBuffer>[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
};

/** The SHA-256 of each 4 MiB block of `file`, read a block at a time. */
async function blockDigests(file: Blob, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>[]> {
  const out: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; at < file.size; at += UPLOAD_CHUNK) {
    signal.throwIfAborted();
    out.push(await sha256(await file.slice(at, at + UPLOAD_CHUNK).arrayBuffer()));
  }
  return out;
}

/** Answers that trying the same step again won't change: a refusal, or bytes Dropbox saved wrong. */
const FINAL = new Set(['hash_mismatch', 'dropbox_refused', 'dropbox_auth']);
/** Whether trying the same step again could help: no answer, or a server or Dropbox outage. */
const passing = (e: unknown) => (e instanceof FilesFailure ? e.status === 0 || (e.status >= 500 && !FINAL.has(e.code)) : e instanceof TypeError);
const limited = (e: unknown): e is FilesFailure => e instanceof FilesFailure && (e.status === 429 || e.code === 'dropbox_busy');

/**
 * Runs `step`, waiting out rate limits and trying once more after a passing failure; `again` runs
 * before that second try (a fresh link, say). Cancelling stops it at once.
 */
async function attempt<T>(step: () => Promise<T>, signal: AbortSignal, onWait: (seconds: number) => void, again?: () => Promise<void>): Promise<T> {
  let retried = false;
  for (let waits = 0; ; ) {
    signal.throwIfAborted();
    try {
      return await step();
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      if (limited(e) && waits++ < WAITS) {
        const seconds = Math.min(WAIT_MAX, Math.max(1, e.retryAfter ?? 5));
        onWait(seconds);
        await new Promise<void>((done, fail) => {
          const t = setTimeout(done, seconds * 1000);
          signal.addEventListener('abort', () => (clearTimeout(t), fail(signal.reason)), { once: true });
        });
        continue;
      }
      if (retried || !passing(e)) throw e;
      retried = true;
      await again?.();
    }
  }
}

/** POSTs `body` with upload progress (fetch reports none), answering the status, the text and Retry-After. */
function post(url: string, headers: Record<string, string>, body: Blob, signal: AbortSignal, onSent: (n: number) => void) {
  return new Promise<{ status: number; text: string; retryAfter: string | null }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onSent(e.loaded);
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText, retryAfter: xhr.getResponseHeader('retry-after') });
    xhr.onerror = () => reject(new FilesFailure('unavailable', 'The upload was cut off. Check the connection and try again.'));
    const abort = () => xhr.abort();
    signal.addEventListener('abort', abort, { once: true });
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.send(body);
  });
}

/** Sends `file` into the Dropbox folder `folder` (its id) as `name`, and returns the file Dropbox saved. */
export async function sendFile(file: File, folder: string, name: string, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<UploadedReply> {
  const onWait = (seconds: number) => onProgress({ step: 'waiting', seconds });
  onProgress({ step: 'hashing' });
  const digests = await blockDigests(file, signal);
  const hash = hex(await sha256(joined(digests)));
  const begin = () => attempt(() => askFiles({ op: 'upload', folder, name, size: file.size }), signal, onWait);
  let start = await begin();

  if (start.via === 'link') {
    // one link, one POST: a second try needs a fresh link, and sending identical bytes again writes nothing new
    await attempt(async () => {
      if (start.via !== 'link') throw new Error('unreachable');
      onProgress({ step: 'sending', sent: 0 });
      const res = await post(start.url, { 'content-type': 'application/octet-stream' }, file, signal, (sent) => onProgress({ step: 'sending', sent }));
      // 409: the link failed or the commit did; 410: used or expired. Either way a fresh link may work
      if (res.status !== 200) throw new FilesFailure('dropbox_link', res.status === 409 ? 'Dropbox didn\'t take the file.' : `Dropbox answered ${res.status} to the upload.`, res.status === 400 ? 400 : 503);
      let got = '';
      try {
        got = (JSON.parse(res.text) as { 'content-hash'?: string })['content-hash'] ?? '';
      } catch {
        // checked below
      }
      if (got !== hash) throw new FilesFailure('hash_mismatch', 'What Dropbox received isn\'t what was sent. Try again.', 502);
    }, signal, onWait, async () => {
      start = await begin();
    });
    onProgress({ step: 'saving' });
    return attempt(() => askFiles({ op: 'uploaded', folder, name, hash }), signal, onWait);
  }

  const session = start.session;
  for (let offset = 0, n = 0; offset < file.size; n++) {
    const part = file.slice(offset, offset + UPLOAD_CHUNK);
    const close = offset + part.size >= file.size;
    const arg = { session, offset, hash: hex(await sha256(digests[n])), close };
    const at = offset;
    const sent = await attempt(async () => {
      const res = await post('/api/files', { ...(await filesHeaders()), 'content-type': 'application/octet-stream', [CHUNK_HEADER]: JSON.stringify(arg) }, part, signal, (k) => onProgress({ step: 'sending', sent: at + k }));
      return filesAnswer<{ offset: number }>(res.status, res.text, res.retryAfter);
    }, signal, onWait);
    offset = sent.offset;
  }
  onProgress({ step: 'saving' });
  // a commit whose answer was lost has saved the file: find it before committing again
  const commit = () => askFiles({ op: 'commit', folder, name, size: file.size, session, hash });
  try {
    return await attempt(commit, signal, onWait);
  } catch (e) {
    if (!passing(e)) throw e;
    return askFiles({ op: 'uploaded', folder, name, hash });
  }
}
