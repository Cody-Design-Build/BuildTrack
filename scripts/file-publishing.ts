import { createHash } from 'node:crypto';
import type { StoredFile } from '../src/data';
import type { Budget } from '../src/core/money-in/types';
import type { DocPackage } from '../src/plugins/documents/types';
import { filedName } from '../src/plugins/documents/file-library';

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export type Source = { collection: 'packages'; data: DocPackage } | { collection: 'budgets'; data: Budget };
export type Target = { path: string; id?: string };
export type Plan = {
  key: string;
  file: StoredFile;
  name: string;
  job: string;
  kind: string;
  stage: 'Issued' | 'Signed';
};
export type Receipt = { digest: string; path: string } & (
  | { id: string; rev: string; local?: false }
  | { local: true; id?: never; rev?: never }
);
export type Publisher = (target: Target, name: string, bytes: Uint8Array) => Promise<Receipt>;

export function plans(company: string, row: Source, since: number): Plan[] {
  const result = new Map<string, Plan>();
  const { id, jobId: job } = row.data;
  function add(
    file: StoredFile | undefined,
    stage: Plan['stage'],
    label: string,
    kind: string,
    at = file?.uploaded,
  ) {
    if (!file) return;
    if (!at || !/^\d{4}-\d{2}-\d{2}T/.test(at) || !Number.isFinite(Date.parse(at)))
      throw Error('Invalid event date');
    if (Date.parse(at) < since) return;
    if (
      !job ||
      !id ||
      !kind ||
      (!/^pdf-[a-f0-9]{64}$/.test(file.fileId) && !(stage === 'Signed' && /^f[a-z0-9]{7}$/.test(file.fileId)))
    )
      throw Error('Invalid original');
    const key = hash(JSON.stringify([company, row.collection, id, stage, file.fileId]));
    result.set(key, { key, job, kind, file, stage, name: filedName(file, at, label, stage) });
  }
  if (row.collection === 'packages') {
    const p = row.data;
    if (p.status !== 'Sent' || !p.sent) return [];
    const kind = p.about?.kind ?? 'packet';
    for (const copy of p.sent.copies) add(copy.pdf, 'Issued', p.name, kind, p.sent.at);
    add(p.signedCopy, 'Signed', p.name, kind);
  } else {
    const b = row.data;
    if (b.kind !== 'Proposal' && b.kind !== 'Change Order') throw Error('Unknown budget kind');
    add(b.signedCopy, 'Signed', b.kind + ' ' + b.number, b.kind === 'Proposal' ? 'proposal' : 'change-order');
  }
  return [...result.values()];
}

export async function publish(plan: Plan, target: Target, bytes: Uint8Array, send: Publisher) {
  const digest = hash(bytes);
  if (
    !bytes.length ||
    bytes.length !== plan.file.size ||
    (plan.file.fileId.startsWith('pdf-') && plan.file.fileId !== 'pdf-' + digest)
  )
    throw Error('Original mismatch');
  const receipt = await send(target, plan.name, bytes);
  return { ...receipt, sha256: digest };
}

// Dropbox hashes concatenated binary SHA-256 digests of 4 MiB blocks.
export function contentHash(bytes: Uint8Array) {
  const digest = createHash('sha256');
  const block = 4 * 1024 * 1024;
  for (let i = 0; i < bytes.length; i += block)
    digest.update(
      createHash('sha256')
        .update(bytes.subarray(i, i + block))
        .digest(),
    );
  return digest.digest('hex');
}
const api = 'https://api.dropboxapi.com/2/';
export const scope = 'account_info.read files.metadata.read files.content.write';

export class CursorReset extends Error {}

export async function dropboxApi(token: string, account: string, root: string, request = fetch) {
  const headers = { Authorization: 'Bearer ' + token };
  async function post(method: string, body: unknown, extra: Record<string, string> = {}) {
    const r = await request(api + method, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: { ...headers, ...extra, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (
      method === 'files/list_folder/continue' &&
      r.status === 409 &&
      (await r.json()).error?.['.tag'] === 'reset'
    )
      throw new CursorReset();
    if (!r.ok) throw Error('Dropbox metadata unavailable');
    return r.json();
  }
  const profile = await post('users/get_current_account', null);
  if (profile.account_id !== account || profile.root_info.root_namespace_id !== root)
    throw Error('Wrong Dropbox account or namespace');
  const namespace = { 'Dropbox-API-Path-Root': JSON.stringify({ '.tag': 'root', root }) };
  const metadata = (path: string) => post('files/get_metadata', { path }, namespace);
  const rename = async (id: string, path: string) =>
    (await post('files/move_v2', { from_path: id, to_path: path, autorename: false }, namespace)).metadata;
  return {
    headers,
    namespace,
    metadata,
    rename,
    list: (id: string, cursor: string | null): Promise<unknown> =>
      cursor
        ? post('files/list_folder/continue', { cursor }, namespace)
        : post(
            'files/list_folder',
            { path: id, recursive: true, include_deleted: true, limit: 500 },
            namespace,
          ),
  };
}
export async function connect(
  token: string,
  account: string,
  root: string,
  request = fetch,
): Promise<Publisher> {
  const { headers, namespace, metadata } = await dropboxApi(token, account, root, request);
  return async (target, name, bytes) => {
    if (!name || /[\\/\x00-\x1f]/.test(name) || name === '.' || name === '..') throw Error('Invalid name');
    const folder = await metadata(target.path);
    if (
      !target.id ||
      folder['.tag'] !== 'folder' ||
      folder.id !== target.id ||
      folder.path_display !== target.path
    )
      throw Error('Folder mismatch');
    const path = target.path + '/' + name;
    const digest = contentHash(bytes);
    const args = JSON.stringify({
      path,
      mode: 'add',
      autorename: false,
      strict_conflict: true,
      mute: true,
      content_hash: digest,
    }).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const response = await request('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      headers: {
        ...headers,
        ...namespace,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': args,
      },
      body: Buffer.from(bytes),
    });
    if (!response.ok && response.status !== 409) throw Error('Upload failed');
    // A retry after a lost response may encounter its own successful upload.
    const saved = response.ok ? await response.json() : await metadata(path);
    if (
      !saved.id ||
      !saved.rev ||
      saved.path_display !== path ||
      saved.content_hash !== digest ||
      saved.size !== bytes.length
    )
      throw Error('Destination conflict');
    return { path, digest, id: saved.id, rev: saved.rev };
  };
}
