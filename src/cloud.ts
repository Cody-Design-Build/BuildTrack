import { browserSnapshot } from './record-access';
import { domainKey, domainRow, storageChanges } from './link-storage';
// Shared data in Supabase.
//
// The app still works on one in-memory Db object, exactly as before. This module
// mirrors it to the `records` table (one row per record, see
// supabase/migrations) and back, with the reading, diffing and writing in
// src/records.ts (shared with the agent server):
//   - loadDb() reads every row into a Db when the app starts;
//   - useCloudSync() watches the Db, works out which records changed since the
//     last save, and writes only those (debounced);
//   - live changes from other people arrive over Supabase Realtime and are
//     merged into the Db without being written back.
// With no VITE_SUPABASE_* settings the app runs on this browser's storage only.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import type { Db, Job } from './data';
import { setSignedInAccount } from './session';
import { AdminOnlyRefused, DatabaseNeedsUpdate, RecordAccessDenied, writePartialChanges, diffRecords, loadRecords, missingJobRows, META, SCHEMA, sortKey as sk, writeChanges, type AnyDb, type Changes, type Key, type Row, type Sorts } from './records';
import { companyProvider } from './companyLogin';
import { describeChange } from './core/history/describe';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const SSO_PROVIDER = companyProvider(import.meta.env.VITE_SSO_PROVIDER);
export const cloud = url && key ? createClient(url, key, SSO_PROVIDER ? { auth: { flowType: 'pkce' } } : undefined) : null;

/**
 * The company's Google Workspace domain, if set: Google then offers only that
 * domain's accounts at sign-in. Only a convenience: who gets in is decided by the
 * database, which lets in only people with an invite or a company membership
 * (supabase/migrations/20261127210000_invites.sql).
 */
export const TEAM_DOMAIN = (import.meta.env.VITE_TEAM_DOMAIN as string | undefined)?.trim() || undefined;

const ORIGIN = crypto.randomUUID(); // this open copy of the app: its own changes come back over Realtime and are ignored
const SAVE_DELAY = 400;

type Item = { id: string };

// ---------- Connection status, for the status corner ----------
/** `outdated`: the database is missing an update this version needs (DatabaseNeedsUpdate), so nothing saves. */
export type CloudStatus = 'local' | 'connecting' | 'online' | 'saving' | 'offline' | 'error' | 'outdated';
let status: CloudStatus = cloud ? 'connecting' : 'local';
let lastError = '';
const statusListeners = new Set<() => void>();
function setStatus(next: CloudStatus, error = '') {
  if (next === status && error === lastError) return;
  status = next;
  lastError = error;
  statusListeners.forEach((l) => l());
}
export function useCloudStatus() {
  const s = useSyncExternalStore(
    (l) => {
      statusListeners.add(l);
      return () => statusListeners.delete(l);
    },
    () => status,
  );
  return { status: s, error: lastError };
}

// ---------- Ordering ----------
// Each row's sort number, so lists keep their order (see src/records.ts).
const sortOf: Sorts = new Map();

// ---------- The company ----------
// Every row belongs to a company (supabase/migrations/…_companies.sql). A person
// usually has one; with several, the last one they picked is remembered on this device.
export interface Company { id: string; name: string }
const COMPANY_KEY = 'bt-company';
let companyId: string | null = null;
let companies: Company[] = [];

export { signedInAccount } from './session';

/** The signed-in person's companies (more than one only when they've been invited to several). */
export const myCompanies = () => companies;

/** The company whose data is open, or null when not connected. */
export const currentCompany = () => companyId;

let surfaceUser: string | null = null;
export const surfaceAccount = () => surfaceUser;

/** The signed-in person's companies; opens the remembered one (or the first). */
export async function openCompany(): Promise<Company[]> {
  surfaceUser = null;
  const { data: who } = await cloud!.auth.getUser();
  const email = who.user?.email?.toLowerCase() ?? '';
  const meta = who.user?.user_metadata ?? {};
  setSignedInAccount(email ? { email, name: String(meta.full_name || meta.name || email.split('@')[0]) } : null);
  const { data, error } = await cloud!.from('companies').select('id,name').order('created_at');
  if (error) throw error;
  const list = (data ?? []) as Company[];
  companies = list;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(COMPANY_KEY);
  } catch {
    /* private window */
  }
  companyId = (list.find((c) => c.id === saved) ?? list[0])?.id ?? null;
  if (companyId && who.user?.app_metadata?.surface_company === companyId) {
    surfaceUser = companyId + ':' + who.user.id;
  }
  return list;
}

/** Switch to another of the person's companies (the app reloads to open its data). */
export function switchCompany(id: string) {
  try {
    localStorage.setItem(COMPANY_KEY, id);
  } catch {
    /* private window */
  }
  window.location.reload();
}

const rpc = async <T,>(fn: string, args?: Record<string, unknown>): Promise<T> => {
  const { data, error } = await cloud!.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
};

/** Uses every valid invite for this person's email: joins those companies (or starts the one a new-company invite is for). Returns how many. */
export const acceptInvites = () => rpc<number>('accept_invites');

export type Role = 'owner' | 'admin' | 'member';
export interface TeamEntry { user_id: string | null; email: string; role: Role; since: string; pending: boolean; expires_at: string | null }
/** Members of the open company, then pending invites. */
export const companyTeam = () => rpc<TeamEntry[]>('company_team', { company: mine() });
export type WorkspaceEntry = TeamEntry & { workspace_enabled: boolean };
export const workspaceTeam = () => rpc<WorkspaceEntry[]>('workspace_team', { company: mine() });
export const inviteMember = (email: string, role: 'admin' | 'member', enabled: boolean) =>
  rpc<string>('invite_with_workspace', { company: mine(), invite_email: email, invite_role: role, enabled });
export const setWorkspaceAccess = (member: string, enabled: boolean) =>
  rpc<void>('set_workspace_access', { company: mine(), member, enabled });
export const cancelInvite = (email: string) => rpc<void>('cancel_invite', { company: mine(), invite_email: email });
/** Change a member's role, or remove them with null. */
export const setMemberRole = (userId: string, role: Role | null) => rpc<void>('set_member_role', { company: mine(), member: userId, new_role: role });
export const renameCompany = (name: string) => rpc<void>('rename_company', { company: mine(), new_name: name });

const mine = () => {
  if (!companyId) throw new Error('No company is open');
  return companyId;
};

// ---------- Reading and writing ----------
/** False until someone has been made a member (a new install: `npm run invite:owner`). */
export async function teamIsSetUp(): Promise<boolean> {
  const { data, error } = await cloud!.rpc('team_is_set_up');
  if (error) throw error;
  return data === true;
}

export async function isTeamMember(): Promise<boolean> {
  const { data, error } = await cloud!.rpc('is_team_member');
  if (error) throw error;
  return data === true;
}

let financials: 'hidden' | 'read' | 'edit' = 'hidden';
export const jobFinancialAccess = () => hasPartialRecords() ? financials : 'edit';
let partialCompany: string | undefined;
export const hasPartialRecords = () => !!companyId && partialCompany === companyId;

export async function loadDb() {
  const company = mine();
  const snapshot = await browserSnapshot(cloud!, company, sortOf);
  if (company !== companyId) throw new Error('Company changed while loading records.');
  if (snapshot.kind === 'partial') financials = snapshot.financials;
  partialCompany = snapshot.kind === 'partial' ? company : undefined;
  return snapshot;
}

const diff = (prev: AnyDb, next: AnyDb) => diffRecords(prev, next, sortOf, ORIGIN);

/**
 * Saves one change: a new change id, and a description worked out from what it changes (unless
 * given), so history says what happened.
 */
async function write(prev: AnyDb, next: AnyDb, changes: Changes, description = describeChange(prev, next, changes)) {
  // Changes only admins may make (adminOnly in src/records.ts, is_admin_record in the database)
  // go last, on their own: if refused (someone who isn't an admin), everything else still saves.
  // The app doesn't offer these changes to non-admins anyway.
  try {
    const save = hasPartialRecords() ? writePartialChanges : writeChanges;
    const payload = storageChanges(changes,next);
    if (jobFinancialAccess() !== 'edit') {
      payload.upserts = payload.upserts.map(row => {
        if (row.collection !== 'jobs' || !row.data || typeof row.data !== 'object') return row;
        const { total, projectedCost, ...data } = row.data as Job;
        return { ...row, data };
      });
    }
    await save(cloud!, mine(), payload, { id: crypto.randomUUID(), description });
  } catch (e) {
    if (e instanceof AdminOnlyRefused) console.warn(e.message);
    else throw e;
  }
}

/** Saves the difference between two versions of the data. */
export async function saveChanges(prev: Db, next: Db) {
  const [a, b] = [prev as unknown as AnyDb, next as unknown as AnyDb];
  await write(a, b, diff(a, b));
}

/** First sign-in on an empty database: upload this browser's data (or the sample data). */
export async function uploadDb(db: Db) {
  const all = db as unknown as AnyDb;
  await write({}, all, diff({}, all), "Uploaded the company's data");
}

// ---------- Live changes from other people ----------
function applyRow(db: AnyDb, change: { type: 'upsert'; row: Row } | { type: 'delete'; key: Key }): AnyDb {
  if ((change.type === 'upsert' ? change.row.collection : change.key.collection) === SCHEMA) return db;
  if (change.type === 'delete') {
    const { collection, id } = change.key;
    if (collection === META) {
      const { [id]: _, ...rest } = db;
      return rest;
    }
    const list = db[collection] as Item[] | undefined;
    return list?.some((r) => r.id === id) ? { ...db, [collection]: list.filter((r) => r.id !== id) } : db;
  }
  const { collection, id, data } = change.row;
  const sort = change.row.sort ?? 0;
  if (collection === META) return { ...db, [id]: data };
  const list = ((db[collection] ?? []) as Item[]).filter((r) => r.id !== id);
  let at = list.findIndex((r) => (sortOf.get(sk(collection, r.id)) ?? Infinity) > sort);
  if (at < 0) at = list.length;
  return { ...db, [collection]: [...list.slice(0, at), data as Item, ...list.slice(at)] };
}

let flushPending: () => Promise<void> = async () => {};
/** Saves any change still waiting to be sent (e.g. before signing out). */
export const savePending = () => flushPending();

/**
 * Saves what's waiting and resolves once no save is on its way: with '' when the database holds
 * everything this browser changed, otherwise with why not. For asking the server about the data
 * (a PDF of a document), which reads the database, not this browser.
 */
export async function savedOrWhyNot(): Promise<string> {
  const settled = (async () => {
    for (;;) {
      await flushPending();
      if (!saving) break; // an earlier save was still on its way: wait for it, then save what came since
      await saving;
    }
    return status === 'error' || status === 'outdated' ? lastError || "The latest changes couldn't be saved." : '';
  })();
  const slow = new Promise<string>((say) => setTimeout(() => say('Saving is taking too long. Check your connection and try again.'), 20_000));
  return Promise.race([settled, slow]);
}

/** The save on its way to the database, if one is. */
let saving: Promise<void> | undefined;

/**
 * Keeps the database in step with the app's Db. `apply` merges a change from
 * elsewhere into the app's state (without adding it to undo); `prepare` turns data
 * loaded from the database into the app's (upgrades, missing lists), as on first load.
 */
export function useCloudSync(db: Db, apply: (fn: (db: Db) => Db) => void, prepare: (loaded: Db) => Db) {
  const synced = useRef<AnyDb>(db as unknown as AnyDb); // what the database holds, as far as we know
  const latest = useRef(db);
  latest.current = db;
  const timer = useRef<number | undefined>(undefined);
  const flushRef = useRef<() => Promise<void>>(async () => {});

  // Save local edits.
  flushRef.current = async () => {
    window.clearTimeout(timer.current);
    const next = latest.current as unknown as AnyDb;
    const changes = diff(synced.current, next);
    if (!changes.upserts.length && !changes.deletes.length) return;
    const before = synced.current;
    synced.current = next;
    setStatus('saving');
    try {
      const sent = write(before, next, changes);
      const mine = (saving = sent.then(() => {}, () => {}).finally(() => {
        if (saving === mine) saving = undefined;
      }));
      await sent;
      setStatus(navigator.onLine ? 'online' : 'offline');
    } catch (e) {
      // try again with the next save: a new change, described from the data as it is then
      synced.current = before;
      setStatus(e instanceof DatabaseNeedsUpdate ? 'outdated' : 'error', e instanceof Error ? e.message : String(e));
      if (!(e instanceof RecordAccessDenied)) timer.current = window.setTimeout(() => flushRef.current(), 5000);
    }
  };
  flushPending = () => flushRef.current();
  useEffect(() => {
    if (!cloud) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flushRef.current(), SAVE_DELAY);
  }, [db]);

  // Receive everyone else's edits.
  useEffect(() => {
    if (!cloud) return;
    const merge = (change: Parameters<typeof applyRow>[1]) => {
      if (change.type === 'upsert') sortOf.set(sk(change.row.collection, change.row.id), change.row.sort ?? 0);
      synced.current = applyRow(synced.current, change);
      apply((d) => applyRow(d as unknown as AnyDb, change) as unknown as Db);
      if (change.type === 'delete') sortOf.delete(sk(change.key.collection, change.key.id));
    };
    let dropped = false;
    const channel: RealtimeChannel = cloud
      .channel('records')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: `company_id=eq.${mine()}` }, (p) => {
        if (p.eventType === 'DELETE') {
          // Deletes skip filters and access rules, so they arrive from every company:
          // only act on our own (the key always includes the company). The agent server's
          // realtimeBus (src/agent/http.ts) does the same.
          const old = p.old as Partial<Row>;
          if (old.company_id === companyId && old.collection && old.id) merge({ type: 'delete', key: domainKey({ collection: old.collection, id: old.id }) });
          return;
        }
        const row = p.new as Row;
        if (row.company_id === companyId && row.origin !== ORIGIN) merge({ type: "upsert", row: domainRow(row) });
      });
    let closed = false;
    const onStatus = async (s: string) => {
      if (s === 'SUBSCRIBED') {
        if (dropped) {
          // Back after a dropout: save what's pending, then catch up on what we missed.
          dropped = false;
          await flushRef.current();
          try {
            const wasPartial = hasPartialRecords();
            const snapshot = await loadDb();
            if (closed) return;
            if (wasPartial !== hasPartialRecords()) {
              window.location.reload();
              return;
            }
            const fresh = snapshot.db;
            if (fresh) {
              // what the database holds; the upgrades prepare() adds are saved by the next save
              synced.current = fresh as unknown as AnyDb;
              const ready = snapshot.kind === 'partial' ? fresh : prepare(fresh);
              apply(() => ready);
            }
          } catch {
            /* stay on what we have; the next change will retry */
          }
        }
        setStatus('online');
      } else if (!closed && (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED')) {
        dropped = true;
        setStatus('offline');
      }
    };
    // Give the live connection the signed-in user's token first, or the database's
    // access rules hide every change from it.
    cloud.auth.getSession().then(({ data }) => {
      if (closed) return;
      if (data.session) cloud!.realtime.setAuth(data.session.access_token);
      channel.subscribe((s) => void onStatus(s));
    });
    // Redacted rows do not produce raw Realtime events. Refresh the authorized
    // snapshot on focus, without replacing pending or concurrent edits.
    const refreshProjection = async () => {
      if (!hasPartialRecords() || saving) return;
      const before = latest.current;
      const syncedBefore = synced.current;
      const pending = diff(syncedBefore, before as unknown as AnyDb);
      if (pending.upserts.length || pending.deletes.length) return;
      const company = mine();
      const sorts: Sorts = new Map();
      try {
        const fresh = await browserSnapshot(cloud!, company, sorts);
        if (closed || company !== companyId || latest.current !== before || synced.current !== syncedBefore) return;
        if (fresh.kind !== 'partial' || fresh.financials !== financials) {
          window.location.reload();
          return;
        }
        sortOf.clear();
        sorts.forEach((value, key) => sortOf.set(key, value));
        synced.current = fresh.db as unknown as AnyDb;
        apply(() => fresh.db);
      } catch {
        if (!closed) setStatus('error', 'Unable to refresh permissions. Reload to reconnect.');
      }
    };
    const catchUpJobs = async () => {
      if (hasPartialRecords()) return refreshProjection();
      const before = synced.current;
      const sorts: Sorts = new Map();
      try {
        const fresh = await loadRecords(cloud!, mine(), sorts, ['jobs', 'people', 'accounts', 'links']);
        if (closed) return;
        for (const row of missingJobRows(fresh, sorts, before, synced.current, latest.current as unknown as AnyDb))
          merge({ type: 'upsert', row });
      } catch {
        // Keep the current view and realtime subscription if the fallback read fails.
      }
    };
    window.addEventListener('focus', refreshProjection);
    window.addEventListener('buildtrack:jobs-created', catchUpJobs);
    const offline = () => setStatus('offline');
    const flushNow = () => flushRef.current();
    window.addEventListener('offline', offline);
    window.addEventListener('pagehide', flushNow);
    return () => {
      window.removeEventListener('focus', refreshProjection);
      window.removeEventListener('buildtrack:jobs-created', catchUpJobs);
      window.removeEventListener('offline', offline);
      window.removeEventListener('pagehide', flushNow);
      closed = true;
      cloud.removeChannel(channel);
    };
    // apply is stable (a useCallback in the store)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
