import { createHash } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const MIRROR_MARKER = 'buildtrack-mirror.json';
export const MIRRORED_BY = 'buildtrack-desktop';
export const PROTECTED_MIRROR_DIRS = new Set(['work']);

const MANIFEST_VERSION = 1;
const TEMP_PREFIX = '.bt-tmp-';
const TEMP_PATTERN = /^\.bt-tmp-(\d+)-\d+$/;
const READ_ONLY_MODE = 0o444;
const READ_ONLY_EXEC_MODE = 0o555;
const WRITABLE_MODE = 0o644;

function targetModeFor(relPath: string): number {
  return relPath.startsWith('_tools/') && relPath.endsWith('.mjs')
    ? READ_ONLY_EXEC_MODE
    : READ_ONLY_MODE;
}

export type MirrorSafetyErrorCode = 'NOT_A_DIRECTORY' | 'UNSAFE_TARGET' | 'INVALID_PATH';

export class MirrorSafetyError extends Error {
  readonly code: MirrorSafetyErrorCode;

  constructor(code: MirrorSafetyErrorCode, message: string) {
    super(message);
    this.name = 'MirrorSafetyError';
    this.code = code;
  }
}

export interface MirrorSyncResult {
  written: number;
  removed: number;
  unchanged: number;
  healed: number;
  healedPaths: string[];
}

interface MirrorManifest {
  files: Record<string, string>;
  mirroredBy: string;
  version: number;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code;

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errCode(e) === 'EPERM';
  }
}

function lstatOrNull(filePath: string): Stats | null {
  try {
    return lstatSync(filePath);
  } catch (err) {
    const code = errCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

function makeWritableIfExists(filePath: string): void {
  const st = lstatOrNull(filePath);
  if (!st || st.isSymbolicLink()) return;
  try {
    chmodSync(filePath, WRITABLE_MODE);
  } catch (err) {
    const code = errCode(err);
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
  }
}

function makeTreeWritable(absPath: string): void {
  const st = lstatOrNull(absPath);
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    try {
      chmodSync(absPath, 0o755);
    } catch (err) {
      const code = errCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    let entries;
    try {
      entries = readdirSync(absPath, { withFileTypes: true });
    } catch (err) {
      const code = errCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      makeTreeWritable(join(absPath, entry.name));
    }
  } else if (st.isFile()) {
    makeWritableIfExists(absPath);
  }
}

function setReadOnly(filePath: string, mode = READ_ONLY_MODE): void {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink()) {
    throw new MirrorSafetyError('UNSAFE_TARGET', `Refusing to chmod symlink inside mirror: ${filePath}`);
  }
  chmodSync(filePath, mode);
}

function assertValidRelPath(relPath: string): void {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) {
    throw new MirrorSafetyError('INVALID_PATH', `Invalid mirror relative path: "${relPath}"`);
  }
  if (relPath === MIRROR_MARKER) {
    throw new MirrorSafetyError('INVALID_PATH', `Mirror file path must not collide with ${MIRROR_MARKER}`);
  }
  const segments = relPath.split('/');
  if (PROTECTED_MIRROR_DIRS.has(segments[0].toLowerCase())) {
    throw new MirrorSafetyError(
      'INVALID_PATH',
      `Mirror path "${relPath}" targets protected writable directory "${segments[0]}"`,
    );
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith(TEMP_PREFIX)) {
      throw new MirrorSafetyError('INVALID_PATH', `Unsafe mirror path segment in "${relPath}"`);
    }
  }
}

function toFsPath(root: string, relPath: string): string {
  return join(root, ...relPath.split('/'));
}

function writeAtomic(targetPath: string, content: string, seq: number, mode = READ_ONLY_MODE): void {
  const tmpPath = join(dirname(targetPath), `${TEMP_PREFIX}${process.pid}-${seq}`);
  try {
    writeFileSync(tmpPath, content, 'utf8');
    setReadOnly(tmpPath, mode);
    const existing = lstatOrNull(targetPath);
    if (existing?.isSymbolicLink()) {
      unlinkSync(targetPath);
    } else {
      makeWritableIfExists(targetPath);
    }
    renameSync(tmpPath, targetPath);
    setReadOnly(targetPath, mode);
  } catch (err) {
    makeWritableIfExists(tmpPath);
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

interface DiskScan {
  files: Set<string>;
  dirs: Set<string>;
  symlinks: Set<string>;
}

function scanMirrorTree(root: string): DiskScan {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const symlinks = new Set<string>();

  const walk = (absDir: string, relPrefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      const absPath = join(absDir, name);
      const tempMatch = name.match(TEMP_PATTERN);
      if (tempMatch) {
        if (!isPidAlive(Number(tempMatch[1]))) {
          if (entry.isSymbolicLink()) {
            unlinkSync(absPath);
          } else {
            makeWritableIfExists(absPath);
            rmSync(absPath, { force: true });
          }
        }
        continue;
      }
      if (!relPrefix && (name === MIRROR_MARKER || PROTECTED_MIRROR_DIRS.has(name.toLowerCase()))) {
        continue;
      }

      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (entry.isSymbolicLink()) {
        symlinks.add(relPath);
      } else if (entry.isDirectory()) {
        dirs.add(relPath);
        walk(absPath, relPath);
      } else if (entry.isFile()) {
        files.add(relPath);
      }
    }
  };

  walk(root, '');
  return { files, dirs, symlinks };
}

function parsePreviousManifest(root: string): Record<string, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(root, MIRROR_MARKER), 'utf8'));
  } catch {
    throw new MirrorSafetyError(
      'UNSAFE_TARGET',
      `${root} already holds other files. Choose a new or empty folder, or one created by BuildTrack mirror.`,
    );
  }
  if (!raw || typeof raw !== 'object' || (raw as Partial<MirrorManifest>).mirroredBy !== MIRRORED_BY) {
    throw new MirrorSafetyError(
      'UNSAFE_TARGET',
      `${root} already holds other files. Choose a new or empty folder, or one created by BuildTrack mirror.`,
    );
  }
  const prevFiles: Record<string, string> = {};
  const rawFiles = (raw as Partial<MirrorManifest>).files;
  if (rawFiles && typeof rawFiles === 'object' && !Array.isArray(rawFiles)) {
    for (const [k, v] of Object.entries(rawFiles)) {
      if (typeof v === 'string') prevFiles[k] = v;
    }
  }
  return prevFiles;
}

/**
 * Synchronizes a rendered Markdown mirror map into `dir`.
 * Refuses non-directory targets and non-empty directories missing a valid `buildtrack-mirror.json`.
 */
export function syncMirror(dir: string, files: Map<string, string>): MirrorSyncResult {
  if (typeof dir !== 'string' || !dir.trim() || dir.includes('\0')) {
    throw new MirrorSafetyError('INVALID_PATH', 'Mirror target directory must be a non-empty path without NUL bytes.');
  }
  const root = resolve(dir);

  const sortedPaths = [...files.keys()].sort(cmp);
  for (const relPath of sortedPaths) assertValidRelPath(relPath);

  let dirExists = true;
  let rootEntries: string[] = [];
  try {
    rootEntries = readdirSync(root);
  } catch (err) {
    if (errCode(err) === 'ENOENT') {
      dirExists = false;
    } else if (errCode(err) === 'ENOTDIR') {
      throw new MirrorSafetyError('NOT_A_DIRECTORY', `${root} is a file, not a folder.`);
    } else {
      throw err;
    }
  }

  let hasValidMarker = false;
  let prevFiles: Record<string, string> = {};
  if (dirExists && rootEntries.length > 0) {
    prevFiles = parsePreviousManifest(root);
    hasValidMarker = true;
  }

  if (!dirExists) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  for (const protectedDir of PROTECTED_MIRROR_DIRS) {
    mkdirSync(join(root, protectedDir), { recursive: true });
  }

  const scan: DiskScan =
    dirExists && rootEntries.length > 0
      ? scanMirrorTree(root)
      : { files: new Set(), dirs: new Set(), symlinks: new Set() };
  const nextManifestFiles: Record<string, string> = {};
  let written = 0;
  let removed = 0;
  let unchanged = 0;
  let healed = 0;
  const healedPaths: string[] = [];
  let seq = 0;

  const ensureParentDirs = (relPath: string): void => {
    const slash = relPath.lastIndexOf('/');
    if (slash === -1) return;
    const parentRel = relPath.slice(0, slash);
    if (scan.dirs.has(parentRel)) return;

    const parts = parentRel.split('/');
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (scan.dirs.has(cur)) continue;
      const curAbs = toFsPath(root, cur);
      if (scan.symlinks.has(cur)) {
        unlinkSync(curAbs);
        scan.symlinks.delete(cur);
      } else if (scan.files.has(cur)) {
        makeWritableIfExists(curAbs);
        rmSync(curAbs, { force: true });
        scan.files.delete(cur);
      } else {
        const st = lstatOrNull(curAbs);
        if (st?.isSymbolicLink()) {
          unlinkSync(curAbs);
        } else if (st && !st.isDirectory()) {
          makeWritableIfExists(curAbs);
          rmSync(curAbs, { force: true });
        }
      }
      mkdirSync(curAbs, { recursive: true });
      scan.dirs.add(cur);
    }
  };

  for (const relPath of sortedPaths) {
    const content = files.get(relPath)!;
    const hash = sha256Hex(content);
    const mode = targetModeFor(relPath);
    nextManifestFiles[relPath] = hash;

    if (prevFiles[relPath] === hash && scan.files.has(relPath)) {
      const absPath = toFsPath(root, relPath);
      const st = lstatOrNull(absPath);
      if (st && !st.isSymbolicLink() && st.isFile()) {
        const diskHash = sha256Hex(readFileSync(absPath));
        if (diskHash !== hash) {
          writeAtomic(absPath, content, ++seq, mode);
          healed++;
          healedPaths.push(relPath);
        } else {
          const currentMode = st.mode;
          if (process.platform === 'win32') {
            if ((currentMode & 0o222) !== 0) setReadOnly(absPath, mode);
          } else if ((currentMode & 0o777) !== mode) {
            setReadOnly(absPath, mode);
          }
          unchanged++;
        }
        continue;
      }
    }

    ensureParentDirs(relPath);
    const absPath = toFsPath(root, relPath);
    if (scan.symlinks.has(relPath)) {
      unlinkSync(absPath);
      scan.symlinks.delete(relPath);
    } else if (scan.dirs.has(relPath)) {
      makeTreeWritable(absPath);
      rmSync(absPath, { recursive: true, force: true });
      const prefix = `${relPath}/`;
      scan.dirs.delete(relPath);
      for (const d of [...scan.dirs]) {
        if (d.startsWith(prefix)) scan.dirs.delete(d);
      }
      for (const f of [...scan.files]) {
        if (f.startsWith(prefix)) scan.files.delete(f);
      }
      for (const s of [...scan.symlinks]) {
        if (s.startsWith(prefix)) scan.symlinks.delete(s);
      }
    }
    writeAtomic(absPath, content, ++seq, mode);
    scan.files.add(relPath);
    written++;
  }

  const stalePaths = new Set<string>();
  for (const relPath of Object.keys(prevFiles)) {
    if (!files.has(relPath)) {
      try {
        assertValidRelPath(relPath);
        stalePaths.add(relPath);
      } catch {
        // ignore invalid legacy manifest entries
      }
    }
  }
  for (const relPath of scan.files) {
    if ((relPath.endsWith('.md') || relPath.startsWith('_tools/')) && !files.has(relPath)) {
      stalePaths.add(relPath);
    }
  }
  for (const relPath of scan.symlinks) {
    if ((relPath.endsWith('.md') || relPath.startsWith('_tools/')) && !files.has(relPath)) {
      stalePaths.add(relPath);
    }
  }

  for (const relPath of stalePaths) {
    const absPath = toFsPath(root, relPath);
    if (scan.symlinks.has(relPath)) {
      unlinkSync(absPath);
      scan.symlinks.delete(relPath);
      removed++;
    } else if (scan.files.has(relPath)) {
      makeWritableIfExists(absPath);
      rmSync(absPath, { force: true });
      scan.files.delete(relPath);
      removed++;
    }
  }

  if (scan.dirs.size > 0) {
    const neededDirs = new Set<string>();
    for (const relPath of scan.files) {
      let slash = relPath.lastIndexOf('/');
      while (slash !== -1) {
        const parent = relPath.slice(0, slash);
        if (neededDirs.has(parent)) break;
        neededDirs.add(parent);
        slash = parent.lastIndexOf('/');
      }
    }
    const candidates = [...scan.dirs]
      .filter((d) => !neededDirs.has(d))
      .sort((a, b) => b.split('/').length - a.split('/').length || cmp(b, a));
    for (const dirRel of candidates) {
      try {
        rmdirSync(toFsPath(root, dirRel));
        scan.dirs.delete(dirRel);
      } catch (err) {
        const code = errCode(err);
        if (code !== 'ENOTEMPTY' && code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      }
    }
  }

  const manifestChanged =
    !hasValidMarker ||
    written > 0 ||
    removed > 0 ||
    Object.keys(prevFiles).length !== sortedPaths.length;

  if (manifestChanged) {
    const manifest: MirrorManifest = {
      files: nextManifestFiles,
      mirroredBy: MIRRORED_BY,
      version: MANIFEST_VERSION,
    };
    writeAtomic(join(root, MIRROR_MARKER), `${JSON.stringify(manifest, null, 2)}\n`, ++seq);
  }

  return { written, removed, unchanged, healed, healedPaths };
}
