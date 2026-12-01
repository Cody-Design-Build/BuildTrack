// Confined local filesystem access for BuildTrack Desktop's "On this computer -> Local Files"
// browser. Every path is resolved through realpath() and strictly restricted to the user's
// explicitly watched folders (and optional BuildTrack Mirror folder). Zero writes or deletes.
import { createHash } from 'node:crypto';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, relative, resolve, sep } from 'node:path';
import type {
  LocalDirListing,
  LocalFileBytesResult,
  LocalFileEntry,
  LocalFileKind,
  LocalFilePreview,
  LocalFileRoot,
  LocalMirrorRecordRef,
} from '../../src/desktop';

export const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;
export const MAX_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_DIR_ENTRIES = 1000;

export const LOCAL_FILE_ROOTS_KEY = 'localFileRoots';
export const LOCAL_MIRROR_HIDDEN_KEY = 'localMirrorRootHidden';

export type LocalFilesErrorCode =
  | 'INVALID_PATH'
  | 'OUTSIDE_ROOTS'
  | 'NOT_FOUND'
  | 'NOT_A_DIRECTORY'
  | 'NOT_A_FILE'
  | 'TOO_LARGE';

export class LocalFilesError extends Error {
  readonly code: LocalFilesErrorCode;

  constructor(code: LocalFilesErrorCode, message: string) {
    super(message);
    this.name = 'LocalFilesError';
    this.code = code;
  }
}

export interface StoredWatchedRoot {
  id: string;
  label: string;
  path: string;
}

const IGNORED_OS_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.localized']);

const MIME_BY_EXT: Record<string, string> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'text/plain',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.sh': 'text/x-shellscript',
  '.sql': 'text/x-sql',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
};

const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdx']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const TEXT_EXTS = new Set([
  '.txt',
  '.log',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.sh',
  '.sql',
  '.env',
  '.gitignore',
  '.ini',
  '.cfg',
  '.conf',
]);

export function classifyFileKind(fileName: string): Exclude<LocalFileKind, 'dir'> {
  const ext = extname(fileName).toLowerCase();
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (TEXT_EXTS.has(ext)) return 'text';
  return 'binary';
}

export function mimeTypeOf(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function watchedRootId(dirPath: string): string {
  const digest = createHash('sha256').update(resolve(dirPath)).digest('hex').slice(0, 12);
  return `root_${digest}`;
}

export function parseWatchedRoots(raw: string | null): StoredWatchedRoot[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: StoredWatchedRoot[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const pathVal = typeof (item as { path?: unknown }).path === 'string'
        ? (item as { path: string }).path.trim()
        : '';
      if (!pathVal || pathVal.includes('\0')) continue;
      const normalized = resolve(pathVal);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      const id =
        typeof (item as { id?: unknown }).id === 'string' && (item as { id: string }).id.trim()
          ? (item as { id: string }).id.trim()
          : watchedRootId(normalized);
      const label =
        typeof (item as { label?: unknown }).label === 'string' && (item as { label: string }).label.trim()
          ? (item as { label: string }).label.trim()
          : basename(normalized) || normalized;
      out.push({ id, label, path: normalized });
    }
    return out;
  } catch {
    return [];
  }
}

async function dirExists(targetPath: string): Promise<boolean> {
  try {
    const st = await stat(targetPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function buildLocalRoots(
  workspacePath: string | null,
  watched: readonly StoredWatchedRoot[],
  mirrorHidden = false,
): Promise<LocalFileRoot[]> {
  const roots: LocalFileRoot[] = [];
  const seen = new Set<string>();

  if (workspacePath && workspacePath.trim() && !mirrorHidden) {
    const normalized = resolve(workspacePath.trim());
    seen.add(normalized);
    roots.push({
      id: 'mirror',
      label: 'BuildTrack Mirror',
      path: normalized,
      kind: 'mirror',
      exists: await dirExists(normalized),
    });
  }

  for (const w of watched) {
    const normalized = resolve(w.path);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    roots.push({
      id: w.id,
      label: w.label || basename(normalized) || normalized,
      path: normalized,
      kind: 'watched',
      exists: await dirExists(normalized),
    });
  }

  return roots;
}

function isWithinRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix);
}

export interface ResolvedAllowedPath {
  realPath: string;
  root: LocalFileRoot;
  realRootPath: string;
  relativePath: string;
}

export async function resolveAllowedPath(
  targetPath: string,
  allowedRoots: readonly LocalFileRoot[],
): Promise<ResolvedAllowedPath> {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    throw new LocalFilesError('INVALID_PATH', 'Path must be a non-empty valid filesystem path.');
  }

  const resolvedRoots: Array<{ root: LocalFileRoot; realRootPath: string }> = [];
  for (const root of allowedRoots) {
    if (!root.exists) continue;
    try {
      const realRootPath = await realpath(root.path);
      resolvedRoots.push({ root, realRootPath });
    } catch {
      /* root disappeared between listing and lookup */
    }
  }

  let realTarget: string;
  try {
    realTarget = await realpath(resolve(targetPath.trim()));
  } catch {
    throw new LocalFilesError('NOT_FOUND', `Path does not exist: ${targetPath}`);
  }

  // Prefer the deepest matching root when one watched folder is inside another.
  const matches = resolvedRoots
    .filter(({ realRootPath }) => isWithinRoot(realTarget, realRootPath))
    .sort((a, b) => b.realRootPath.length - a.realRootPath.length);

  if (matches.length === 0) {
    throw new LocalFilesError(
      'OUTSIDE_ROOTS',
      'Access refused: path is outside your watched folders in Local Files.',
    );
  }

  const best = matches[0];
  const rel = relative(best.realRootPath, realTarget).split(sep).filter(Boolean).join('/');
  return {
    realPath: realTarget,
    root: best.root,
    realRootPath: best.realRootPath,
    relativePath: rel,
  };
}

export async function listLocalDirectory(
  dirPath: string,
  allowedRoots: readonly LocalFileRoot[],
  options?: { showHidden?: boolean },
): Promise<LocalDirListing> {
  const showHidden = options?.showHidden === true;
  const resolved = await resolveAllowedPath(dirPath, allowedRoots);
  const dirStat = await stat(resolved.realPath);
  if (!dirStat.isDirectory()) {
    throw new LocalFilesError('NOT_A_DIRECTORY', 'Selected path is not a folder.');
  }

  const dirents = await readdir(resolved.realPath, { withFileTypes: true });
  const entries: LocalFileEntry[] = [];

  for (const dirent of dirents) {
    const name = dirent.name;
    if (IGNORED_OS_FILES.has(name)) continue;
    if (!showHidden && name.startsWith('.')) continue;

    const fullPath = resolve(resolved.realPath, name);
    let realChild: string;
    let childStat;
    try {
      realChild = await realpath(fullPath);
      if (!isWithinRoot(realChild, resolved.realRootPath)) continue;
      childStat = await stat(realChild);
    } catch {
      continue;
    }

    const isDir = childStat.isDirectory();
    if (!isDir && !childStat.isFile()) continue;

    const rel = relative(resolved.realRootPath, realChild).split(sep).filter(Boolean).join('/');
    entries.push({
      name,
      path: realChild,
      relativePath: rel,
      isDir,
      size: isDir ? 0 : childStat.size,
      modifiedAt: childStat.mtime.toISOString(),
      ext: isDir ? '' : extname(name).toLowerCase(),
      kind: isDir ? 'dir' : classifyFileKind(name),
    });

    if (entries.length >= MAX_DIR_ENTRIES) break;
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    rootPath: resolved.realRootPath,
    dirPath: resolved.realPath,
    relativePath: resolved.relativePath,
    entries,
  };
}

export function detectMirrorRecordRef(
  relativePath: string,
  markdownText?: string,
): LocalMirrorRecordRef | null {
  const segments = relativePath.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const top = segments[0];
  if (top !== 'jobs' && top !== 'projects') return null;

  if (markdownText) {
    const fm = markdownText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm) {
      const idMatch = fm[1].match(/^id:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
      if (idMatch?.[1]?.trim()) {
        return { collection: top, id: idMatch[1].trim() };
      }
    }
  }

  return null;
}

async function readHeadUtf8(filePath: string, maxBytes: number): Promise<string> {
  const fh = await open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

export async function readLocalFilePreview(
  filePath: string,
  allowedRoots: readonly LocalFileRoot[],
): Promise<LocalFilePreview> {
  const resolved = await resolveAllowedPath(filePath, allowedRoots);
  const fileStat = await stat(resolved.realPath);
  if (!fileStat.isFile()) {
    throw new LocalFilesError('NOT_A_FILE', 'Selected path is not a file.');
  }

  const name = basename(resolved.realPath);
  const kind = classifyFileKind(name);
  const mimeType = mimeTypeOf(name);
  const base: LocalFilePreview = {
    kind,
    name,
    path: resolved.realPath,
    size: fileStat.size,
    modifiedAt: fileStat.mtime.toISOString(),
    mimeType,
    mirrorRecord: null,
  };

  if (kind === 'markdown' || kind === 'text') {
    const truncated = fileStat.size > MAX_TEXT_PREVIEW_BYTES;
    const text = truncated
      ? await readHeadUtf8(resolved.realPath, MAX_TEXT_PREVIEW_BYTES)
      : await readFile(resolved.realPath, 'utf8');
    const mirrorRecord =
      resolved.root.kind === 'mirror' && kind === 'markdown'
        ? detectMirrorRecordRef(resolved.relativePath, text)
        : null;
    return { ...base, text, truncated, mirrorRecord };
  }

  if (kind === 'image') {
    if (fileStat.size > MAX_IMAGE_PREVIEW_BYTES) {
      return { ...base, truncated: true };
    }
    const bytes = await readFile(resolved.realPath);
    return {
      ...base,
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
      truncated: false,
    };
  }

  return base;
}

export async function readLocalFileBytes(
  filePath: string,
  allowedRoots: readonly LocalFileRoot[],
  maxBytes = MAX_UPLOAD_FILE_BYTES,
): Promise<LocalFileBytesResult> {
  const resolved = await resolveAllowedPath(filePath, allowedRoots);
  const fileStat = await stat(resolved.realPath);
  if (!fileStat.isFile()) {
    throw new LocalFilesError('NOT_A_FILE', 'Selected path is not a file.');
  }
  if (fileStat.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new LocalFilesError(
      'TOO_LARGE',
      `File exceeds the ${mb} MB upload limit (${Math.ceil(fileStat.size / (1024 * 1024))} MB).`,
    );
  }
  const bytes = await readFile(resolved.realPath);
  const name = basename(resolved.realPath);
  return {
    name,
    mimeType: mimeTypeOf(name),
    size: bytes.length,
    base64: bytes.toString('base64'),
  };
}
