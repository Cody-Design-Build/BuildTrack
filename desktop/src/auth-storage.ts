// Atomic, fsync'd, mode-0600 file store for Supabase auth session persistence on BuildTrack Desktop.
// Stored directly inside Electron's userData directory (alongside local.db) so rotated refresh tokens
// survive app updates, installer restarts, and abrupt OS shutdowns without waiting for Chromium's
// buffered LevelDB flush or breaking across unsigned macOS .dmg updates.
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

const MAX_KEY_LENGTH = 256;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_ENTRIES = 32;

export interface DesktopAuthSessionStore {
  readonly path: string;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function validateKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH || key.includes('\0')) {
    throw new Error('Auth storage key must be a non-empty string (up to 256 chars) without NUL bytes.');
  }
  return key;
}

function validateValue(value: string): string {
  if (typeof value !== 'string') {
    throw new Error('Auth storage value must be a string.');
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) {
    throw new Error(`Auth storage value exceeds maximum size of ${MAX_VALUE_BYTES} bytes.`);
  }
  return value;
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && dirPath !== resolve(tmpdir()) && dirPath !== '/') {
    chmodSync(dirPath, 0o700);
  }
}

function atomicWritePrivateFile(filePath: string, content: string): void {
  const parentDir = dirname(filePath);
  ensurePrivateDir(parentDir);
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, 'w', 0o600);
    writeSync(fd, content, 0, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    if (process.platform !== 'win32') chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, filePath);
    if (process.platform !== 'win32') chmodSync(filePath, 0o600);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore close error */
      }
    }
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function readEntriesFromDisk(filePath: string): Map<string, string> {
  const entries = new Map<string, string>();
  if (!existsSync(filePath)) return entries;
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (!raw) return entries;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return entries;
    const record = parsed as Record<string, unknown>;
    const source =
      record.v === 1 && record.entries && typeof record.entries === 'object' && !Array.isArray(record.entries)
        ? (record.entries as Record<string, unknown>)
        : record;
    for (const [k, v] of Object.entries(source)) {
      if (typeof v === 'string' && k.length > 0 && k.length <= MAX_KEY_LENGTH && !k.includes('\0')) {
        entries.set(k, v);
      }
    }
  } catch {
    // Corrupt or truncated file: start empty rather than crashing Desktop start-up.
  }
  return entries;
}

/**
 * Creates an atomic disk-backed key/value store for Supabase auth tokens on BuildTrack Desktop.
 * Every write fsyncs a mode-0600 temp file and atomically renames it into place.
 */
export function createAuthSessionStore(filePath: string): DesktopAuthSessionStore {
  const resolved = resolve(filePath);
  let cache: Map<string, string> | null = null;

  const ensureLoaded = (): Map<string, string> => {
    if (!cache) {
      cache = readEntriesFromDisk(resolved);
    }
    return cache;
  };

  const flush = (map: Map<string, string>): void => {
    if (map.size === 0) {
      rmSync(resolved, { force: true });
      return;
    }
    const obj: Record<string, string> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    atomicWritePrivateFile(resolved, `${JSON.stringify({ v: 1, entries: obj })}\n`);
  };

  return {
    path: resolved,

    getItem(key: string): string | null {
      const validKey = validateKey(key);
      return ensureLoaded().get(validKey) ?? null;
    },

    setItem(key: string, value: string): void {
      const validKey = validateKey(key);
      const validValue = validateValue(value);
      const map = ensureLoaded();
      if (!map.has(validKey) && map.size >= MAX_ENTRIES) {
        // Evict the oldest key so unbounded PKCE verifier keys can never fill the store.
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(validKey, validValue);
      flush(map);
    },

    removeItem(key: string): void {
      const validKey = validateKey(key);
      const map = ensureLoaded();
      if (!map.delete(validKey)) return;
      flush(map);
    },
  };
}
