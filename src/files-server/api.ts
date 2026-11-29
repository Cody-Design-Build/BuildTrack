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
  | { op: 'disconnect' }
  | { op: 'list'; folder: string }
  | { op: 'search'; query: string }
  | { op: 'file'; id: string }
  | { op: 'thumbnails'; ids: string[]; size: ThumbnailSize }
  | { op: 'link'; id: string }
  | { op: 'changes'; refs: WatchedFile[] };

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

// ---------- Browsing: any member, only inside the chosen folders ----------

/**
 * A file or folder inside one of the chosen folders. `id` is Dropbox's (`id:…`), `path` where it
 * is now, `root` the chosen folder it is in. A file's `modified` is Dropbox's server time (ISO);
 * `thumbnail` says Dropbox can make one (an image type it converts, under 20 MB).
 */
export type DropboxEntry =
  | { kind: 'folder'; id: string; name: string; path: string; root: RootKind }
  | { kind: 'file'; id: string; name: string; path: string; root: RootKind; size: number; modified: string; thumbnail: boolean };
export type DropboxFile = Extract<DropboxEntry, { kind: 'file' }>;

/** A chosen folder as Dropbox finds it now: its current name and path, or the stored ones when the connected account can no longer reach it. */
export interface RootPlace { kind: RootKind; folder: Folder; reachable: boolean }

/**
 * `folder` '': the chosen folders (`roots`), each reachable or not, and no entries. Otherwise that
 * folder (by id, inside a chosen one) and everything in it, every page: folders first, by name.
 */
export interface ListReply { folder: Folder | null; root?: RootKind; roots: RootPlace[]; entries: DropboxEntry[] }

/** Matches inside the chosen folders, at most SEARCH_MAX; `more` when Dropbox had more. */
export interface SearchReply { entries: DropboxEntry[]; more: boolean }
export const SEARCH_MAX = 200;

/** Thumbnails Dropbox makes: `small` for lists, `large` for the side panel. At most THUMBNAILS_MAX per request. */
export type ThumbnailSize = 'small' | 'large';
export const THUMBNAILS_MAX = 25;
/** Base64 JPEG by file id; a file Dropbox couldn't convert is left out. */
export interface ThumbnailsReply { thumbnails: { id: string; jpeg: string }[] }

/** A link to the file's bytes at Dropbox, for about 4 hours, made only for a file inside a chosen folder. */
export interface LinkReply { url: string; entry: DropboxFile }

// ---------- Fresh names: what changed in Dropbox, for the files BuildTrack keeps facts about ----------

/** A tagged or linked Dropbox file, as the app asks about it: its Dropbox id and the path it was last seen at ('' when unknown). */
export interface WatchedFile { id: string; path: string }
/** The most files one `changes` request asks about. */
export const WATCHED_MAX = 5000;

/**
 * What Dropbox says now about one watched file. `seen`: it is inside a chosen folder, with its
 * current facts. `gone`: a lookup by its id found it in no chosen folder (deleted, or moved out:
 * the two look the same, and nothing is said about where it went). `since` is when the server
 * found that out; `candidate` is a different file inside a chosen folder at the path it was last
 * seen at (so with its name, in its folder), which may be the same file saved anew.
 */
export type FileChange =
  | { kind: 'seen'; file: DropboxFile }
  | { kind: 'gone'; id: string; since: string; candidate?: DropboxFile };

/** `more`: Dropbox had more changes, or files were left unchecked; they come with a later request. */
export interface ChangesReply { changes: FileChange[]; more: boolean }

export interface FilesReplies {
  status: StatusReply;
  start: { url: string };
  finish: WarnedReply;
  test: TestReply;
  folders: FoldersReply;
  roots: StatusReply;
  disconnect: WarnedReply;
  list: ListReply;
  search: SearchReply;
  file: { entry: DropboxEntry };
  thumbnails: ThumbnailsReply;
  link: LinkReply;
  changes: ChangesReply;
}

export type FilesReply<O extends FilesOp> = FilesReplies[O];

export interface FilesError { error: string; error_description: string }
