// History in browser-only mode (local, previews, the demo, the verify-buildtrack tool): with no
// database to keep it, this browser keeps the last 500 changes in IndexedDB. Each settled edit is
// worked out and described the way a save to the database is (src/records.ts,
// src/core/history/describe.ts), made by the person using the app. Never used when connected.
import { useEffect, useRef } from 'react';
import type { Db, TeamMember } from './data';
import { cloud } from './cloud';
import { diffRecords, type AnyDb } from './records';
import { describeChange, recordChanges } from './core/history/describe';
import { isHistoryEntryVisible, startsWithin, type HistorySource, type ResolvedEntry } from './core/history/source';
import { meOf } from './model';

const DB_NAME = 'buildtrack-history';
const STORE = 'entries';
const KEEP = 500; // changes
const SETTLE = 400; // ms, as the save to the database waits

/** An entry as kept here: `change` numbers the changes in order, so the oldest can be dropped. */
type Stored = ResolvedEntry & { change: number };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'seq', autoIncrement: true }).createIndex('change', 'change');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Runs `fn` in one transaction and resolves with what it returned once the transaction is done. */
async function inStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => T): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const cursorOf = <C extends IDBCursor>(ev: Event) => (ev.target as IDBRequest<C | null>).result;

type Row = Omit<ResolvedEntry, 'seq'>;

/** Adds one change's entries (unless it's already the newest), then drops the changes beyond the last KEEP. */
const append = (rows: Row[]) =>
  inStore('readwrite', (s) => {
    s.openCursor(null, 'prev').onsuccess = (ev) => {
      const newest = cursorOf<IDBCursorWithValue>(ev)?.value as Stored | undefined;
      if (newest?.changeId === rows[0].changeId) return;
      const change = (newest?.change ?? 0) + 1;
      for (const r of rows) s.add({ ...r, change });
      s.index('change').openKeyCursor(IDBKeyRange.upperBound(change - KEEP), 'prev').onsuccess = (e) => {
        const old = cursorOf<IDBCursor>(e);
        if (old) s.delete(IDBKeyRange.upperBound(old.primaryKey));
      };
    };
  });

// Changes are worked out and queued in localStorage at once, which survives the page closing
// (reload, a closed tab), then moved into IndexedDB, which may not finish before it closes.
const QUEUE = 'buildtrack-history-queue';
const QUEUE_MAX = 20; // changes; only reached when IndexedDB can't be used, so the queue never crowds out the data
function queued(): Row[][] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE) ?? '[]');
  } catch {
    return [];
  }
}
function setQueue(q: Row[][]) {
  try {
    if (q.length) localStorage.setItem(QUEUE, JSON.stringify(q.slice(-QUEUE_MAX)));
    else localStorage.removeItem(QUEUE);
  } catch {
    /* private window */
  }
}

/** Moves the queued changes into IndexedDB, oldest first. */
async function drain() {
  for (let q = queued(); q.length; q = queued()) {
    await append(q[0]);
    setQueue(queued().slice(1)); // read again: a change may have been queued meanwhile
  }
}

/** The change from `prev` to `next` as history entries by the person using the app; empty when nothing a person would call a change. */
function entriesOf(prev: Db, next: Db): Row[] {
  const [a, b] = [prev as unknown as AnyDb, next as unknown as AnyDb];
  const changes = diffRecords(a, b, new Map(), 'local');
  // as the database does, an update that leaves the record as it was (a list reordered) isn't history
  const rows = recordChanges(a, changes).filter((e) => e.op !== 'update' || JSON.stringify(e.before) !== JSON.stringify(e.after));
  if (!rows.length) return [];
  const me = meOf(next);
  const shared = {
    at: new Date().toISOString(),
    by: null,
    clientId: null,
    changeId: crypto.randomUUID(),
    description: describeChange(a, b, changes),
    context: null,
    who: me ? { memberId: me.id, name: me.name } : { name: 'Someone' },
    via: { kind: 'person' as const },
  };
  return rows.map((r) => ({ ...r, ...shared }));
}

let flush: () => Promise<void> = async () => {};

/** Called by the store: keeps each settled edit (undo, redo and resetting the sample data too) when there's no database. */
export function useLocalHistory(db: Db) {
  const recorded = useRef(db);
  const latest = useRef(db);
  latest.current = db;
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (cloud) return;
    const keep = () => drain().catch((e) => console.warn("Couldn't keep a change in history", e));
    let writing = keep(); // anything queued when the page last closed
    flush = () => {
      window.clearTimeout(timer.current);
      const [prev, next] = [recorded.current, latest.current];
      recorded.current = next;
      const rows = prev === next ? [] : entriesOf(prev, next);
      if (rows.length) setQueue([...queued(), rows]);
      return (writing = writing.then(keep));
    };
    const flushNow = () => void flush();
    window.addEventListener('pagehide', flushNow);
    return () => window.removeEventListener('pagehide', flushNow);
  }, []);
  useEffect(() => {
    if (cloud) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SETTLE);
  }, [db]);
}

export function localHistory(team: TeamMember[]): HistorySource {
  return {
    async list({ record, idsStarting, changeId, by, via, clientId, collection, since, before, after, limit }) {
      await flush(); // so a change made a moment ago is listed
      const meId = meOf({ team })?.id;
      return inStore('readonly', (s) => {
        const out: ResolvedEntry[] = [];
        const range = after !== undefined && before !== undefined ? IDBKeyRange.bound(after, before, true, true)
          : after !== undefined ? IDBKeyRange.lowerBound(after, true) : before !== undefined ? IDBKeyRange.upperBound(before, true) : null;
        // newest first, or oldest first when reading forward from `after`
        s.openCursor(range, after === undefined ? 'prev' : 'next').onsuccess = (ev) => {
          const c = cursorOf<IDBCursorWithValue>(ev);
          if (!c) return;
          const { change: _, ...e } = c.value as Stored;
          if (since && e.at < since) return void (after !== undefined && c.continue());
          const hit = isHistoryEntryVisible(e, meId)
            && (!record || (e.collection === record.collection && e.recordId === record.id))
            && (!idsStarting || startsWithin(e, idsStarting))
            && (!changeId || e.changeId === changeId)
            && (!collection || e.collection === collection)
            && (!by || e.who.memberId === by)
            && (!via || e.via.kind === via)
            && (!clientId || e.clientId === clientId);
          if (hit) out.push(e);
          if (out.length < limit) c.continue();
        };
        return out;
      });
    },
  };
}
