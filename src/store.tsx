import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Db, TeamMember } from './data';
import { isPreLaunch, readyDb, seed } from './seed';
import { filesInUse } from './plugins/registry';
import { pruneFiles, syncFiles } from './files';
import { cloud, useCloudSync } from './cloud';
import { localHistory, useLocalHistory } from './history-local';
import { cloudHistory } from './history-cloud';
import type { HistorySource } from './core/history/source';
import { uid, initials, colorFor } from './model';

export const KEY = 'buildtrack-db-v6';

/** Reads this browser's saved data (see readyDb in seed.ts; a backup file goes through readBackup). */
function parseDb(raw: string): Db {
  const saved = JSON.parse(raw);
  // Data from the days before go-live can't be converted any more: this browser starts over
  // with the sample data (loadLocal), and such a backup isn't restored.
  if (saved && typeof saved === 'object' && isPreLaunch(saved)) throw new Error('saved before BuildTrack went live');
  return readyDb(saved);
}

/** Data loaded from the database, made ready for the app in the same way as browser data. */
export const fromCloud = (loaded: Db): Db => readyDb(loaded);

/** This browser's saved copy of the data, or the sample data. */
export function loadLocal(): Db {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return parseDb(raw);
  } catch {
    /* ignore */
  }
  return seed();
}

interface Store {
  db: Db;
  update: (fn: (db: Db) => Db) => void;
  reset: () => void;
  undo: () => void;
  redo: () => void;
  revert: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

const Ctx = createContext<Store | null>(null);

/** `initial` is the team's shared data when connected to Supabase; otherwise this browser's copy is used. */
export function StoreProvider({ children, initial }: { children: ReactNode; initial?: Db }) {
  const [hist, setHist] = useState<{ past: Db[]; now: Db; future: Db[] }>(() => ({ past: [], now: initial ?? loadLocal(), future: [] }));
  const db = hist.now;
  // Changes made by teammates: merged into the current data, not added to undo.
  const applyRemote = useCallback((fn: (db: Db) => Db) => setHist((h) => {
    const now = fn(h.now);
    return now === h.now ? h : { ...h, now };
  }), []);
  useCloudSync(db, applyRemote, fromCloud);
  useLocalHistory(db);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
    } catch {
      /* ignore */
    }
  }, [db]);
  // Drop this browser's copies of files nothing points at (replaced or removed signed copies),
  // then send the team any file it doesn't have yet. Only at start-up, because undo can bring
  // back a reference during the session.
  useEffect(() => {
    // every installed plugin (on or off) says which stored files its records still use
    const keep = new Set(filesInUse(hist.now).filter(Boolean));
    pruneFiles(keep)
      .then(() => syncFiles(keep))
      .catch((e) => console.warn('File clean-up or upload failed', e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const update = useCallback(
    (fn: (db: Db) => Db) => setHist((h) => ({ past: [...h.past.slice(-49), h.now], now: fn(h.now), future: [] })),
    [],
  );
  const reset = useCallback(() => setHist((h) => ({ past: [...h.past, h.now], now: seed(), future: [] })), []);
  const undo = useCallback(() => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h)), []);
  const redo = useCallback(() => setHist((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h)), []);
  const revert = useCallback(() => setHist((h) => (h.past.length ? { past: [], now: h.past[0], future: [] } : h)), []);
  const value = useMemo(
    () => ({ db, update, reset, undo, redo, revert, canUndo: hist.past.length > 0, canRedo: hist.future.length > 0 }),
    [db, update, reset, undo, redo, revert, hist.past.length, hist.future.length],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * The store as one module sees it: core's lists plus the module's own, which only it can name
 * (see Db in src/data.ts). The same store: changes keep every list the view doesn't mention.
 */
export function useStoreOf<D extends Db>() {
  return useStore() as unknown as Omit<Store, 'db' | 'update'> & { db: D; update: (fn: (db: D) => D) => void };
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider missing');
  return s;
}

/** Where history is read from: the database when connected, otherwise this browser's own (src/history-local.ts). */
export function useHistorySource(): HistorySource {
  const { team } = useStore().db;
  return useMemo(() => (cloud ? cloudHistory(team) : localHistory), [team]);
}

/** A team member for an account signing in for the first time, if the team doesn't have one. */
export function withTeamMember(db: Db, account: { email: string; name: string } | null): Db {
  if (!account || db.team.some((t) => t.email?.toLowerCase() === account.email)) return db;
  const member: TeamMember = { id: uid('t'), name: account.name, initials: initials(account.name), color: colorFor(account.name), email: account.email };
  return { ...db, team: [...db.team, member] };
}
