// Asks the Files service (/api/files, src/files-server/http.ts) as the signed-in person, for the
// open company. Only on the live app: with no Supabase (local, preview, demo) there is no service
// and no Dropbox, and the screens say so instead of calling.
import { cloud, currentCompany } from '../../cloud';
import type { FilesError, FilesOp, FilesReply, FilesRequest } from '../../files-server/api';

export const hasFilesService = !!cloud;

export async function askFiles<O extends FilesOp>(req: Extract<FilesRequest, { op: O }>): Promise<FilesReply<O>> {
  if (!cloud) throw new Error('Connect Dropbox on the live app.');
  const { data } = await cloud.auth.getSession();
  const res = await fetch('/api/files', {
    method: 'POST',
    headers: { authorization: `Bearer ${data.session?.access_token ?? ''}`, 'content-type': 'application/json', 'x-buildtrack-company': currentCompany() ?? '' },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => null)) as FilesReply<O> | FilesError | null;
  if (!res.ok || !body) throw new Error((body as FilesError | null)?.error_description || `The Files service answered ${res.status}.`);
  return body as FilesReply<O>;
}
