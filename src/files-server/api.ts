// What the app and /api/files say to each other (src/files-server/http.ts serves it,
// src/plugins/files/client.ts asks it). Types only: the browser app imports this file.
//
// Every request is a POST of one `FilesRequest` with the person's Supabase token, and every answer
// is its `FilesReply` or a `FilesError`. No answer ever holds a Dropbox token, the app secret or
// the stored ciphertext.

/** The folders an owner or admin lets BuildTrack show. Jobs is required; the rest are optional. */
export const ROOT_KINDS = ['jobs', 'customers', 'vendors', 'company'] as const;
export type RootKind = (typeof ROOT_KINDS)[number];

/** A Dropbox folder: `id` is Dropbox's (`id:…`), which survives renames and moves; `path` is where it was last seen. */
export interface Folder { id: string; name: string; path: string }
export type Roots = Partial<Record<RootKind, Folder>>;

/**
 * What kind of Dropbox the connection found: a personal one, a Business team space (team folders
 * beside each member's folder, reached with the path-root header), or the older Business model
 * (team folders inside each member's folder, which the default root already sees).
 */
export type Space = { kind: 'personal' } | { kind: 'team-space'; team: string } | { kind: 'team-folders'; team: string };

export interface Connection {
  provider: 'dropbox';
  /** The Dropbox account BuildTrack acts as. */
  account: { id: string; name: string; email: string };
  space: Space;
  /** The BuildTrack person who connected it (their email), and when. */
  connectedBy: string;
  connectedAt: string;
  roots: Roots;
}

export type FilesRequest =
  | { op: 'status' }
  | { op: 'start' }
  | { op: 'finish'; code: string; state: string }
  | { op: 'test' }
  | { op: 'folders'; folder?: string }
  | { op: 'roots'; roots: Partial<Record<RootKind, string>> }
  | { op: 'disconnect' };

export type FilesOp = FilesRequest['op'];

/**
 * Why the stored connection isn't working right now, in words for people, and what helps:
 * `reconnect` when Dropbox refused the connection itself (revoked, unlinked) or no key opens it;
 * `server` when whoever runs BuildTrack must fix its settings (the app's, or the key that sealed the
 * row); `retry` for anything that passes (Dropbox down, a rate limit, a refused request).
 */
export interface Problem { message: string; fix: 'reconnect' | 'server' | 'retry' }

/** `configured`: this BuildTrack has a Dropbox app and a valid encryption key. A stored connection shows either way. */
export interface StatusReply { configured: boolean; connection: Connection | null; problem?: Problem }

/** `warning`: a grant BuildTrack no longer stores (the one disconnected, or the one a connect replaced) couldn't be revoked at Dropbox. */
export interface WarnedReply extends StatusReply { warning?: string }

export interface TestReply {
  account: string;
  roots: { kind: RootKind; name: string; path: string; ok: boolean; problem?: string }[];
  ms: number;
}

/** A folder's subfolders, for the folder picker. The top of the Dropbox is `{ id: '', name: 'Dropbox', path: '' }`. */
export interface FoldersReply { folder: Folder; folders: Folder[] }

export interface FilesReplies {
  status: StatusReply;
  start: { url: string };
  finish: WarnedReply;
  test: TestReply;
  folders: FoldersReply;
  roots: StatusReply;
  disconnect: WarnedReply;
}

export type FilesReply<O extends FilesOp> = FilesReplies[O];

export interface FilesError { error: string; error_description: string }
