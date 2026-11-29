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
  | { op: 'changes'; refs: WatchedFile[] }
  | { op: 'upload'; folder: string; name: string; size: number }
  | ({ op: 'chunk'; bytes: Uint8Array } & ChunkArg)
  | { op: 'commit'; folder: string; name: string; size: number; session: string; hash: string }
  | { op: 'uploaded'; folder: string; name: string; hash: string }
  | { op: 'mkdir'; folder: string; name: string }
  | { op: 'jobFolder'; name: string; folder?: string; others?: string[]; subfolders: WantedFolder[] }
  | { op: 'check'; folders: string[] };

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

/**
 * A tagged or linked Dropbox file, as the app asks about it: its Dropbox id, the path it was last
 * seen at ('' when unknown), and `missing` when the app has it marked missing. The server compares
 * these with what it last answered, and answers again when they differ (a reply never saved).
 */
export interface WatchedFile { id: string; path: string; missing?: boolean }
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

// ---------- Uploading and new folders: any member, only into the chosen folders ----------

/**
 * Files up to UPLOAD_DIRECT_MAX go from the browser straight to a one-use Dropbox upload link the
 * server made; larger ones go through /api/files in UPLOAD_CHUNK pieces, so no request to it is
 * over Vercel's 4.5 MB. 150 MiB is Dropbox's limit for files/upload; that a temporary upload link
 * shares it is inferred (its reference says it "acts as a delayed upload()"), not measured.
 */
export const UPLOAD_DIRECT_MAX = 150 * 1024 * 1024;
export const UPLOAD_CHUNK = 4 * 1024 * 1024;
/** The header that carries a chunk's ChunkArg, as JSON; the body is the chunk's bytes. */
export const CHUNK_HEADER = 'x-buildtrack-files-arg';

/**
 * One chunk of an upload session: its bytes start at `offset` in the file; `hash` is Dropbox's
 * content hash of those bytes (files/upload_session/append_v2 refuses them when it doesn't match);
 * `close` on the last.
 */
export interface ChunkArg { session: string; offset: number; hash: string; close: boolean }

/**
 * Where an upload goes (`path`, which the server built from the folder and the name) and how:
 * `link`, a one-use Dropbox address the browser POSTs the file to, or `session`, an upload session
 * fed chunk by chunk through /api/files and then committed.
 */
export type UploadStart = { via: 'link'; url: string; path: string } | { via: 'session'; session: string; path: string };

/**
 * The file Dropbox saved, inside a chosen folder. `renamed` when a file of that name was already
 * there and Dropbox saved this one under its own numbered name (`entry.name`); `hash` is Dropbox's
 * content hash of what it holds, which equals the browser's own hash of what it sent, or null when
 * Dropbox gave none (the field is optional in its answers).
 */
export interface UploadedReply { entry: DropboxFile; renamed: boolean; hash: string | null }

/** A new folder, or the one of that name already there (`existed`): never a second one. */
export interface FolderMade { entry: Extract<DropboxEntry, { kind: 'folder' }>; existed: boolean }

// ---------- A job's folder, from the company's template: any member ----------

/** A subfolder a record's folder should hold: the template's key for it, its name, and the Dropbox id BuildTrack stored for it, if any. */
export interface WantedFolder { key: string; name: string; id?: string }
/** The most subfolders a template has, which bounds what making one folder costs in Dropbox calls. */
export const TEMPLATE_FOLDERS_MAX = 20;

/**
 * A job's folder, made or found (`made` when this request made it), and each wanted subfolder in
 * the order asked, by key: the one BuildTrack stored (by id, whatever it is called now), else the
 * one with that name, else made now. Never a second folder or a numbered copy.
 */
export interface JobFolderReply { folder: Folder; made: boolean; subfolders: { key: string; folder: Folder; made: boolean }[] }

// ---------- The company's folder check: any member, only inside the chosen folders ----------

/** The most job folders one `check` request reads. */
export const CHECK_MAX = 10;

/**
 * One job folder as the check read it: `listed`, where it is now, the chosen folder it is in and
 * what is directly in it (one page; `more` when it holds more); `outside`, in no chosen folder
 * (moved out, deleted, or not a folder: the same answer for each); `later`, not read because the
 * person's allowance had no room for it this time.
 */
export type FolderLook =
  | { id: string; state: 'listed'; folder: Folder; root: RootKind; entries: DropboxEntry[]; more: boolean }
  | { id: string; state: 'outside' }
  | { id: string; state: 'later' };
/** `retryAfter`: seconds until the folders that came back `later` can be read. */
export interface CheckReply { folders: FolderLook[]; retryAfter?: number }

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
  upload: UploadStart;
  chunk: { offset: number };
  commit: UploadedReply;
  uploaded: UploadedReply;
  mkdir: FolderMade;
  jobFolder: JobFolderReply;
  check: CheckReply;
}

export type FilesReply<O extends FilesOp> = FilesReplies[O];

/** `damaged`: with `hash_mismatch`, the name of the copy Dropbox saved with the wrong bytes. */
export interface FilesError { error: string; error_description: string; damaged?: string }
