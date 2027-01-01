import { removeDeletedLinks } from './relations';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Db } from './data';
import { isPreLaunch, readyDb, seed } from './seed';
import { installedPlugins, filesInUse } from './plugins/registry';
import { pruneFiles, syncFiles } from './files';
import { cloud, hasPartialRecords, useCloudSync } from './cloud';
import { localHistory, useLocalHistory } from './history-local';
import { cloudHistory } from './history-cloud';
import type { HistorySource } from './core/history/source';
import { applyDbPatch, diffDbPatch, type DbPatch } from './core/undo';
export { withTeamMember } from './contacts';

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

export interface UpdateOptions {
  label?: string;
  toast?: boolean;
}

export interface UndoToastNotice {
  id: number;
  label: string;
  kind: 'change' | 'undo' | 'redo';
}

interface Store {
  db: Db;
  update: (fn: (db: Db) => Db, options?: string | UpdateOptions) => void;
  reset: () => void;
  undo: () => void;
  redo: () => void;
  revert: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  toast: UndoToastNotice | null;
  dismissToast: () => void;
}

const Ctx = createContext<Store | null>(null);

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return true;
  return false;
}

/** `initial` is the team's shared data when connected to Supabase; otherwise this browser's copy is used. */
export function StoreProvider({ children, initial }: { children: ReactNode; initial?: Db }) {
  const [hist, setHist] = useState<{ past: DbPatch[]; now: Db; future: DbPatch[] }>(() => ({
    past: [],
    now: initial ?? loadLocal(),
    future: [],
  }));
  const [toast, setToast] = useState<UndoToastNotice | null>(null);
  const toastSeqRef = useRef(0);
  const db = hist.now;

  const pushToast = useCallback((label: string, kind: UndoToastNotice['kind']) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, label, kind });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Changes made by teammates: merged into the current data, not added to undo.
  // Because undo/redo apply record-level patches, remote edits on untouched records survive undo intact.
  const applyRemote = useCallback(
    (fn: (db: Db) => Db) =>
      setHist((h) => {
        const now = fn(h.now);
        return now === h.now ? h : { ...h, now };
      }),
    [],
  );
  useCloudSync(db, applyRemote, fromCloud);
  useLocalHistory(db);
  useEffect(() => {
    try {
      if (hasPartialRecords()) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(db));
    } catch {
      /* ignore */
    }
  }, [db]);
  // Drop this browser's copies of files nothing points at (replaced or removed signed copies),
  // then send the team any file it doesn't have yet. Only at start-up, because undo can bring
  // back a reference during the session.
  useEffect(() => {
    if (hasPartialRecords()) return; // Hidden references are not orphaned files.
    // every installed plugin (on or off) says which stored files its records still use
    const keep = new Set(filesInUse(hist.now).filter(Boolean));
    pruneFiles(keep)
      .then(() => syncFiles(keep))
      .catch((e) => console.warn('File clean-up or upload failed', e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = useCallback(
    (fn: (db: Db) => Db, options?: string | UpdateOptions) => {
      const label = typeof options === 'string' ? options : options?.label;
      const showToast = typeof options === 'object' && Boolean(options?.toast) && Boolean(label);
      let didChange = false;
      setHist((h) => {
        const next = removeDeletedLinks(h.now, fn(h.now));
        const patch = diffDbPatch(h.now, next, label);
        if (!patch) return h;
        didChange = true;
        return { past: [...h.past.slice(-49), patch], now: next, future: [] };
      });
      if (showToast && didChange && label) {
        pushToast(label, 'change');
      }
    },
    [pushToast],
  );

  const reset = useCallback(() => {
    if (!cloud) for (const plugin of installedPlugins()) plugin.resetPreview?.();
    setHist((h) => {
      const next = seed();
      const patch = diffDbPatch(h.now, next, 'Reset sample data');
      if (!patch) return h;
      return { past: [...h.past.slice(-49), patch], now: next, future: [] };
    });
  }, []);

  const undo = useCallback(() => {
    let undoneLabel: string | undefined;
    let didUndo = false;
    setHist((h) => {
      if (h.past.length === 0) return h;
      const patch = h.past[h.past.length - 1];
      didUndo = true;
      undoneLabel = patch.label;
      return {
        past: h.past.slice(0, -1),
        now: applyDbPatch(h.now, patch, 'undo'),
        future: [patch, ...h.future.slice(0, 49)],
      };
    });
    if (didUndo) {
      pushToast(undoneLabel ? `Undid: ${undoneLabel}` : 'Undid last change', 'undo');
    }
  }, [pushToast]);

  const redo = useCallback(() => {
    let redoneLabel: string | undefined;
    let didRedo = false;
    setHist((h) => {
      if (h.future.length === 0) return h;
      const patch = h.future[0];
      didRedo = true;
      redoneLabel = patch.label;
      return {
        past: [...h.past.slice(-49), patch],
        now: applyDbPatch(h.now, patch, 'redo'),
        future: h.future.slice(1),
      };
    });
    if (didRedo) {
      pushToast(redoneLabel ? `Redid: ${redoneLabel}` : 'Redid change', 'redo');
    }
  }, [pushToast]);

  const revert = useCallback(() => {
    setHist((h) => {
      if (h.past.length === 0) return h;
      let cur = h.now;
      for (let i = h.past.length - 1; i >= 0; i--) {
        cur = applyDbPatch(cur, h.past[i], 'undo');
      }
      return { past: [], now: cur, future: [] };
    });
    setToast(null);
  }, []);

  // Global Ctrl+Z / Cmd+Z (undo) and Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y (redo)
  // Skips text inputs, contenteditable fields, and open modal dialogs so native text undo works normally.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      if (isEditableKeyboardTarget(e.target) || document.querySelector('[role="dialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

  const undoLabel = hist.past.length ? (hist.past[hist.past.length - 1].label ?? null) : null;
  const redoLabel = hist.future.length ? (hist.future[0].label ?? null) : null;

  const value = useMemo(
    () => ({
      db,
      update,
      reset,
      undo,
      redo,
      revert,
      canUndo: hist.past.length > 0,
      canRedo: hist.future.length > 0,
      undoLabel,
      redoLabel,
      toast,
      dismissToast,
    }),
    [db, update, reset, undo, redo, revert, hist.past.length, hist.future.length, undoLabel, redoLabel, toast, dismissToast],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * The store as one module sees it: core's lists plus the module's own, which only it can name
 * (see Db in src/data.ts). The same store: changes keep every list the view doesn't mention.
 */
export function useStoreOf<D extends Db>() {
  return useStore() as unknown as Omit<Store, 'db' | 'update'> & {
    db: D;
    update: (fn: (db: D) => D, options?: string | UpdateOptions) => void;
  };
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider missing');
  return s;
}

/** Where history is read from: the database when connected, otherwise this browser's own (src/history-local.ts). */
export function useHistorySource(): HistorySource {
  const { team } = useStore().db;
  return useMemo(() => (cloud ? cloudHistory(team) : localHistory(team)), [team]);
}
