// Packs and unpacks a kit's zip. Text is stored as UTF-8; files that are compressed already
// (fonts, images) are stored as they are.
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

export type KitFiles = Record<string, string | Uint8Array>;

const PACKED = /\.(woff2?|png|jpe?g|gif|webp)$/i;

export function packZip(files: KitFiles): Uint8Array {
  const entries: Zippable = {};
  for (const [path, content] of Object.entries(files)) entries[path] = [typeof content === 'string' ? strToU8(content) : content, { level: PACKED.test(path) ? 0 : 6 }];
  return zipSync(entries);
}

/** Every file in a zip, by path. Folders are not entries of their own. */
export function unpackZip(bytes: Uint8Array): Record<string, Uint8Array> {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).filter(([path]) => !path.endsWith('/')));
}
