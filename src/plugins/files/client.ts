// Asks the Files service (/api/files, src/files-server/http.ts) as the signed-in person, for the
// open company. Only on the live app: with no Supabase (local, preview, demo) there is no service
// and no Dropbox, and the screens say so instead of calling.
//
// `npm run dev:dropbox` is the exception, for development only: the browser keeps its sample data,
// and /api/files is the real service on a fake Dropbox and a fake database (scripts/dev-dropbox.ts,
// served by vite.config.ts). Its mode is fixed when Vite builds, so a production build drops it.
import { useEffect, useState } from 'react';
import { cloud, currentCompany } from '../../cloud';
import { useIsAdmin } from '../../lib/useIsAdmin';
import type { FilesError, FilesOp, FilesReply, FilesRequest } from '../../files-server/api';

/** Development against the fake Dropbox (`vite --mode dropbox`). */
export const DEV_DROPBOX = import.meta.env.MODE === 'dropbox';

export const hasFilesService = !!cloud || DEV_DROPBOX;

/** A refusal from the Files service: its sentence, and its code (`outside`, `not_connected`, `dropbox_auth`…). */
export class FilesFailure extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** The connection itself is refused (revoked, or this server can't open it): only connecting again helps. */
export const needsReconnect = (e: unknown) => e instanceof FilesFailure && (e.code === 'dropbox_auth' || e.code === 'key_problem');

async function token(): Promise<string> {
  if (!cloud) return 'dev'; // DEV_DROPBOX: the harness signs the request in as the person it's set to
  const { data } = await cloud.auth.getSession();
  return data.session?.access_token ?? '';
}

export async function askFiles<O extends FilesOp>(req: Extract<FilesRequest, { op: O }>): Promise<FilesReply<O>> {
  if (!hasFilesService) throw new FilesFailure('not_configured', 'Connect Dropbox on the live app.');
  const res = await fetch('/api/files', {
    method: 'POST',
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json', 'x-buildtrack-company': currentCompany() ?? '' },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => null)) as FilesReply<O> | FilesError | null;
  if (!res.ok || !body) {
    const err = body as FilesError | null;
    throw new FilesFailure(err?.error ?? 'unavailable', err?.error_description || `The Files service answered ${res.status}.`);
  }
  return body as FilesReply<O>;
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
