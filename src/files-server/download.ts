// Confined download of a Dropbox file's bytes, for the PDF function when a package includes a
// linked Dropbox file (src/documents/server/http.ts). Confines the id to the company's chosen
// folders before downloading (so a file outside them is never fetched) and checks the metadata
// Dropbox returned against the chosen folders looked up again afterwards (so a file moved out
// between the two calls is still refused and its bytes are discarded).
import type { Roots } from './api';
import { confined, inside, Outside, resolveRoots, type Meta } from './confine';
import { download, DropboxError, type Session } from './dropbox';

/** The largest file downloaded from Dropbox into a package PDF: 50 MiB. */
export const DOWNLOAD_MAX = 50 * 1024 * 1024;
const ITEM_ID = /^id:[\w-]+$/;

/** Downloads a file inside a chosen folder by its Dropbox id (`id:…`), or throws Outside / DropboxError. */
export async function downloadFile(s: Session, roots: Roots, id: string, maxBytes = DOWNLOAD_MAX): Promise<{ bytes: Uint8Array; meta: Meta }> {
  if (!ITEM_ID.test(id)) throw new Outside();
  const { meta } = await confined(s, roots, id);
  if (meta['.tag'] !== 'file') throw new Outside();
  if (typeof meta.size === 'number' && meta.size > maxBytes) {
    throw new DropboxError('refused', `${meta.name} is too large to include in a package (limit ${Math.round(maxBytes / 1024 / 1024)} MB).`);
  }
  let got: { bytes: Uint8Array; meta: Meta };
  try {
    got = await download<Meta>(s, id);
  } catch (e) {
    if (e instanceof DropboxError && e.kind === 'not_found') throw new Outside();
    throw e;
  }
  if (got.bytes.length > maxBytes) {
    throw new DropboxError('refused', `${got.meta.name} is too large to include in a package (limit ${Math.round(maxBytes / 1024 / 1024)} MB).`);
  }
  // the file may have moved out between the two calls, or a chosen folder been swapped for a look-alike
  const root = got.meta.id === id ? inside(await resolveRoots(s, roots), got.meta.path_lower) : undefined;
  if (!root) throw new Outside();
  return got;
}
