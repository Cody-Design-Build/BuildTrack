// Writing an export folder: one JSON file per record, facts per job and a manifest. Everything is
// written into a hidden sibling folder first and renamed into place at the end, so a stopped export
// leaves no half-written folder (and an earlier export stays whole until the new one is complete).
// Files are byte-identical across runs on unchanged data: keys are sorted and nothing varies but
// the manifest's time.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { UsageError } from './errors';

/** What the manifest says, so a later export knows the folder is one it may replace. */
export const EXPORTED_BY = 'buildtrack-cli';

/**
 * A record id or collection name as a file name, reversibly (decodeURIComponent gives it back):
 * percent-encodes everything but letters, digits, `_`, `-` and a `.` that isn't first. `abouts`
 * ids hold a colon, which some systems refuse in file names.
 */
export const fileName = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*~]|^\./g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The same value with every object's keys in order, so equal data gives equal bytes. */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
  return v;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return code(e) === 'EPERM';
  }
};

/** Refuses (exit 2) a target that is a file, or a folder holding anything but an earlier export. */
export function checkTarget(dir: string) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (e) {
    if (code(e) === 'ENOENT') return;
    if (code(e) === 'ENOTDIR') throw new UsageError(`${dir} is a file, not a folder.`);
    throw e;
  }
  if (!entries.length) return;
  let manifest: { exportedBy?: string } | null = null;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch {
    // not an export
  }
  if (manifest?.exportedBy !== EXPORTED_BY) throw new UsageError(`${dir} already holds other files. Export into a new or empty folder, or one an earlier export made.`);
}

export interface ExportFolder {
  /** Writes a JSON file at a path inside the export, e.g. ['jobs', 'j1.json']. */
  write(path: string[], value: unknown): void;
  /** Moves the finished export into place, replacing an earlier one. */
  commit(): void;
  /** Removes what was written; the target is left as it was. */
  abort(): void;
}

/** Starts an export into `dir` (already checked with checkTarget). */
export function startExport(dir: string): ExportFolder {
  const parent = dirname(dir);
  const base = basename(dir);
  const sibling = (kind: 'export' | 'old') => join(parent, `.${base}.${kind}-${process.pid}`);
  // what an export that was killed left behind: its pid no longer runs
  const leftover = new RegExp(`^\\.${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(export|old)-(\\d+)$`);
  mkdirSync(parent, { recursive: true }); // export ~/backups/buildtrack makes ~/backups too
  for (const f of readdirSync(parent)) {
    const m = f.match(leftover);
    if (m && !alive(Number(m[2]))) rmSync(join(parent, f), { recursive: true, force: true });
  }
  const tmp = sibling('export');
  mkdirSync(tmp, { mode: 0o700 }); // company data: this user only
  const made = new Set<string>();
  let open = true; // a call still under way when the export failed writes nothing
  const stop = () => {
    rmSync(tmp, { recursive: true, force: true });
    process.exit(130);
  };
  process.once('SIGINT', stop).once('SIGTERM', stop);
  const done = () => {
    open = false;
    process.off('SIGINT', stop).off('SIGTERM', stop);
  };

  return {
    write(path, value) {
      if (!open) return;
      const folder = join(tmp, ...path.slice(0, -1));
      if (!made.has(folder)) mkdirSync(folder, { recursive: true }), made.add(folder);
      writeFileSync(join(folder, path[path.length - 1]), `${JSON.stringify(sorted(value), null, 2)}\n`);
    },
    commit() {
      done();
      let old: string | null = sibling('old');
      try {
        renameSync(dir, old);
      } catch (e) {
        if (code(e) !== 'ENOENT') throw e;
        old = null;
      }
      renameSync(tmp, dir);
      if (old) rmSync(old, { recursive: true, force: true });
    },
    abort() {
      done();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
