// How a company's document templates name their versions and stored files (./bundle.ts). Its own
// module, so the sample data needs no more of the bundle rules than this.
import { sha256 } from './sha256';

/**
 * A version's id: the SHA-256 of its files map (path → file id, paths sorted). Every file id is the
 * hash of that file's content, so the id names exactly what the version draws: nobody can change
 * an active version's files, a file's text or a stored file's bytes without the drawing noticing
 * (compile in ./bundle.ts, and storedDataUrl in src/documents/inline.ts where the bytes are read),
 * however the records are written.
 * Choosing the active version is admin-only; this makes that choice mean these exact files.
 */
export const bundleVersionId = (files: Record<string, string>) => sha256(JSON.stringify(Object.keys(files).sort().map((p) => [p, files[p]])));

/** The id a stored bundle file has in the `files` bucket. */
export const storedFileId = (id: string) => `bundle-${id}`;
