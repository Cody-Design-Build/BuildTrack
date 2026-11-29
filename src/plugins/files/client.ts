// Asks the Files service (/api/files, src/files-server/http.ts) as the signed-in person, for the
// open company. Only on the live app: with no Supabase (local, preview, demo) there is no service
// and no Dropbox, and the screens say so instead of calling.
//
// `npm run dev:dropbox` is the exception, for development only: the browser keeps its sample data,
// and /api/files is the real service on a fake Dropbox and a fake database (scripts/dev-dropbox.ts,
// served by vite.config.ts). The switch also needs Vite's dev server (import.meta.env.DEV), so no
// build has it, even `vite build --mode dropbox`.
import { useEffect, useRef, useState } from 'react';
import { cloud, currentCompany } from '../../cloud';
import { useIsAdmin } from '../../lib/useIsAdmin';
import type { FilesError, FilesOp, FilesReply, FilesRequest, ListReply, SearchReply } from '../../files-server/api';

/** Development against the fake Dropbox (`vite --mode dropbox`), only in the dev server. */
export const DEV_DROPBOX = import.meta.env.DEV && import.meta.env.MODE === 'dropbox';

export const hasFilesService = !!cloud || DEV_DROPBOX;

/**
 * A refusal from the Files service: its sentence, and its code (`outside`, `not_connected`,
 * `dropbox_auth`…). `status` is the HTTP status (0 when no answer came); `retryAfter` the seconds
 * a rate limit asked to wait, Dropbox's or BuildTrack's own.
 */
export class FilesFailure extends Error {
  /** `damaged`: with `hash_mismatch`, the copy Dropbox saved with the wrong bytes. */
  constructor(public code: string, message: string, public status = 0, public retryAfter?: number, public damaged?: string) {
    super(message);
  }
}

async function token(): Promise<string> {
  if (!cloud) return 'dev'; // DEV_DROPBOX: the harness signs the request in as the person it's set to
  const { data } = await cloud.auth.getSession();
  return data.session?.access_token ?? '';
}

/** The headers every request to /api/files carries: who is asking, for which company. */
export const filesHeaders = async () => ({ authorization: `Bearer ${await token()}`, 'x-buildtrack-company': currentCompany() ?? '' });

/** The Files service's answer to one request: its reply, or the FilesFailure it stands for. */
export function filesAnswer<T>(status: number, text: string, retryAfter: string | null): T {
  let body: T | FilesError | null = null;
  try {
    body = JSON.parse(text) as T | FilesError;
  } catch {
    // not JSON: a proxy's or the platform's page
  }
  if (status >= 200 && status < 300 && body) return body as T;
  const err = body as FilesError | null;
  const wait = Number(retryAfter);
  throw new FilesFailure(err?.error ?? (status === 429 ? 'rate_limited' : 'unavailable'), err?.error_description || `The Files service answered ${status}.`, status, Number.isFinite(wait) && wait > 0 ? wait : undefined, err?.damaged);
}

export async function askFiles<O extends FilesOp>(req: Extract<FilesRequest, { op: O }>): Promise<FilesReply<O>> {
  if (!hasFilesService) throw new FilesFailure('not_configured', 'Connect Dropbox on the live app.');
  if (!READS.has(req.op)) listed.clear(); // uploading, making folders, choosing folders: listings may have changed
  const res = await fetch('/api/files', { method: 'POST', headers: { ...(await filesHeaders()), 'content-type': 'application/json' }, body: JSON.stringify(req) });
  return filesAnswer<FilesReply<O>>(res.status, await res.text(), res.headers.get('retry-after'));
}

/** Requests that change nothing in Dropbox or BuildTrack: any other one forgets the remembered listings. */
const READS = new Set<FilesOp>(['status', 'list', 'folders', 'search', 'file', 'link', 'thumbnails', 'changes'] as FilesOp[]);

/**
 * How long a folder's listing is reused: going back, a breadcrumb, or opening a folder the pointer
 * rested on shows at once instead of asking Dropbox again. Short, because others change folders too.
 */
const LISTED_FOR = 30_000;
type Listed = 'list' | 'folders';
const listed = new Map<string, { at: number; answer: Promise<unknown>; value?: unknown }>();
const listedKey = (req: { op: string; folder: string }) => `${currentCompany() ?? ''}:${req.op}:${req.folder}`;

/** A folder's listing, remembered for LISTED_FOR; `fresh` asks Dropbox again whatever is remembered. */
export function askListed<O extends Listed>(req: { op: O; folder: string }, fresh = false): Promise<FilesReply<O>> {
  const key = listedKey(req);
  const held = listed.get(key);
  if (!fresh && held && Date.now() - held.at < LISTED_FOR) return held.answer as Promise<FilesReply<O>>;
  const entry: { at: number; answer: Promise<unknown>; value?: unknown } = { at: Date.now(), answer: Promise.resolve() };
  entry.answer = askFiles(req as Extract<FilesRequest, { op: Listed }>).then(
    (v) => {
      entry.value = v;
      return v;
    },
    (e: unknown) => {
      if (listed.get(key) === entry) listed.delete(key);
      throw e;
    },
  );
  listed.set(key, entry);
  return entry.answer as Promise<FilesReply<O>>;
}

/** The remembered listing, if it has arrived and is still fresh: drawn straight away, with no Loading in between. */
export function rememberedListing<O extends Listed>(req: { op: O; folder: string }): FilesReply<O> | undefined {
  const held = listed.get(listedKey(req));
  return held && Date.now() - held.at < LISTED_FOR ? (held.value as FilesReply<O> | undefined) : undefined;
}

let warming: ReturnType<typeof setTimeout> | undefined;
/**
 * Starts reading the folder the pointer rests on (after a moment, one at a time), so opening it is
 * instant. Sweeping the pointer down a list starts nothing, so it stays well inside the Files
 * service's allowance per person (src/files-server/throttle.ts).
 */
export function warmListing(req: { op: Listed; folder: string }) {
  clearTimeout(warming);
  if (!hasFilesService || rememberedListing(req)) return;
  warming = setTimeout(() => void askListed(req).catch(() => undefined), 150);
}
export const stopWarming = () => clearTimeout(warming);

/** How long one answer to "is Dropbox connected?" serves Link from Files and attachments. */
const STATUS_FOR = 60_000;
let usable: { at: number; answer: Promise<boolean> } | undefined;

/** Whether Dropbox is connected and the connection works (or only had passing trouble): asked once a minute at most. */
export function dropboxUsable(): Promise<boolean> {
  if (!usable || Date.now() - usable.at > STATUS_FOR) {
    const answer = askFiles({ op: 'status' }).then((s) => s.configured && !!s.connection && (!s.problem || s.problem.fix === 'retry'), () => false);
    usable = { at: Date.now(), answer };
  }
  return usable.answer;
}

const asFailure = (e: unknown) => (e instanceof FilesFailure ? e : new FilesFailure('unavailable', e instanceof Error ? e.message : String(e)));

/** A folder's listing (`folder` '': the chosen folders; null: none), asked for again when the folder or `tries` changes; no reply yet while it's on its way. */
export function useListing(folder: string | null, tries = 0): { folder: string; reply?: ListReply; failure?: FilesFailure } | undefined {
  const [listing, setListing] = useState<{ folder: string; reply?: ListReply; failure?: FilesFailure }>();
  const asked = useRef(tries);
  useEffect(() => {
    if (folder === null) return setListing(undefined);
    let live = true;
    const fresh = asked.current !== tries; // Try again, or something changed here: ask Dropbox, not the memory
    asked.current = tries;
    setListing({ folder, reply: fresh ? undefined : rememberedListing({ op: 'list', folder }) });
    askListed({ op: 'list', folder }, fresh).then((reply) => live && setListing({ folder, reply }), (e) => live && setListing({ folder, failure: asFailure(e) }));
    return () => {
      live = false;
    };
  }, [folder, tries]);
  return listing;
}

/** Search waits this long after typing stops. */
const SEARCH_DELAY = 350;

/** Matches for `query` in the chosen folders, a moment after typing stops; undefined under 2 characters. */
export function useSearch(query: string): { q: string; reply?: SearchReply; failure?: FilesFailure } | undefined {
  const [found, setFound] = useState<{ q: string; reply?: SearchReply; failure?: FilesFailure }>();
  useEffect(() => {
    if (query.length < 2) return setFound(undefined);
    let live = true;
    const wait = setTimeout(() => {
      setFound({ q: query });
      askFiles({ op: 'search', query }).then((reply) => live && setFound({ q: query, reply }), (e) => live && setFound({ q: query, failure: asFailure(e) }));
    }, SEARCH_DELAY);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [query]);
  return query.length < 2 ? undefined : found;
}

/**
 * Whether the person may connect, choose folders and disconnect: an owner or admin. Under
 * `dev:dropbox` the harness says who it signs requests in as (owner unless set to member).
 */
export function useFilesAdmin(): boolean {
  const admin = useIsAdmin();
  const [dev, setDev] = useState<boolean>();
  useEffect(() => {
    if (!DEV_DROPBOX) return;
    fetch('/__dev/dropbox').then((r) => r.json()).then((s: { as: string }) => setDev(s.as !== 'member')).catch(() => setDev(false));
  }, []);
  return DEV_DROPBOX ? !!dev : admin;
}
