import { domainRow } from './link-storage';
// A company's data in the `records` table (one row per record, see supabase/migrations), shared
// by the app (src/cloud.ts) and the agent server (src/agent/http.ts):
//   - loadRecords() reads a company's rows into a Db;
//   - diffRecords() works out which rows to write and delete to turn one version of a Db into
//     another;
//   - writeChanges() sends those through the database's save_records(), labelled with a change
//     id and description for history (src/core/history/).
// Plain code only (no browser, React or Vite settings), so the agent server can run it too.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChangeContext } from './core/history/types';

/** Collection for plain values such as companyName: one row each, keyed by the field name. */
export const META = '$meta';
/**
 * One row listing which kinds of records the data has. The database keeps no row for an empty
 * list, so without this an empty list and a kind of record added by a newer version of the app
 * would look the same (and the app's upgrade, e.g. adding sample records for a new feature, would
 * never run).
 */
export const SCHEMA = '$schema';

export type AnyDb = Record<string, unknown>;
type Item = { id: string };
/** A row to write. `sort` is left out for a changed record that keeps its place, so a teammate's reordering isn't overwritten. */
export type Row = { collection: string; id: string; data: unknown; sort?: number; origin?: string | null; company_id?: string };
export type Key = { collection: string; id: string };
export interface Changes { upserts: Row[]; deletes: Key[] }

// ---------- Ordering ----------
// Each row keeps a sort number so lists come back in the same order. New records get a number
// between their neighbours, so adding one never rewrites the rest. `Sorts` remembers each row's
// number (filled by loadRecords, kept up to date by diffRecords).
export type Sorts = Map<string, number>;
export const sortKey = (collection: string, id: string) => `${collection}\u0000${id}`;

function sortFor(sorts: Sorts, collection: string, list: Item[], i: number): number {
  const before = i > 0 ? sorts.get(sortKey(collection, list[i - 1].id)) : undefined;
  const after = list.slice(i + 1).map((r) => sorts.get(sortKey(collection, r.id))).find((n) => n !== undefined);
  if (before === undefined && after === undefined) return i;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

// ---------- Reading ----------
/** Every row of the company as a Db (empty when it has none), noting each row's sort number in `sorts`. */
export async function loadRecords(client: SupabaseClient, companyId: string, sorts: Sorts, collections?: string[]): Promise<AnyDb> {
  const out: AnyDb = {};
  let known: string[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const query = client
      .from('records')
      .select('collection,id,data,sort')
      .eq('company_id', companyId);
    if (collections) query.in('collection', collections);
    const { data, error } = await query
      .order('collection')
      .order('sort')
      .order('id')
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    for (const raw of data as Required<Row>[]) {
      const r = domainRow(raw) as Required<Row>;
      sorts.set(sortKey(r.collection, r.id), r.sort);
      if (r.collection === SCHEMA) known = r.data as string[];
      else if (r.collection === META) out[r.id] = r.data;
      else ((out[r.collection] ??= []) as unknown[]).push(r.data);
    }
    if (data.length < page) break;
  }
  for (const k of known) out[k] ??= [];
  return out;
}

// A missed insert can be recovered without replacing local edits or replaying deletes.
export function missingJobRows(fresh: AnyDb, sorts: Sorts, ...snapshots: AnyDb[]): Row[] {
  const rows: Row[] = [];
  for (const collection of ['people', 'accounts', 'jobs', 'jobLinks']) {
    const known = new Set(snapshots.flatMap(db => ((db[collection] ?? []) as Item[]).map(item => item.id)));
    for (const data of (fresh[collection] ?? []) as Item[]) {
      if (!known.has(data.id)) rows.push({ collection, id: data.id, data, sort: sorts.get(sortKey(collection, data.id)) });
    }
  }
  return rows;
}

// ---------- Working out what changed ----------
/**
 * Which rows to write and delete to turn `prev` into `next`. Lists are compared record by record
 * (by reference first, then content); other values are `$meta` rows, deleted when cleared.
 * `origin` marks the rows as this copy's, so its own changes can be told apart when they come back
 * over Realtime.
 */
export function diffRecords(prev: AnyDb, next: AnyDb, sorts: Sorts, origin: string): Changes {
  const upserts: Row[] = [];
  const deletes: Key[] = [];
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const a = prev[k];
    const b = next[k];
    if (a === b) continue;
    if (Array.isArray(a) || Array.isArray(b)) {
      const before = new Map(((a ?? []) as Item[]).map((r) => [r.id, r] as const));
      const list = (b ?? []) as Item[];
      // Moved within the list? Then renumber the whole list (rare: drag to reorder).
      const nextIds = new Set(list.map((r) => r.id));
      const kept = list.filter((r) => before.has(r.id)).map((r) => r.id);
      const order = ((a ?? []) as Item[]).filter((r) => nextIds.has(r.id)).map((r) => r.id);
      const reordered = kept.some((id, i) => id !== order[i]);
      list.forEach((r, i) => {
        const old = before.get(r.id);
        const changed = !old || (old !== r && JSON.stringify(old) !== JSON.stringify(r));
        if (reordered) sorts.set(sortKey(k, r.id), i);
        else if (!old) sorts.set(sortKey(k, r.id), sortFor(sorts, k, list, i));
        if (reordered || !old) upserts.push({ collection: k, id: r.id, data: r, sort: sorts.get(sortKey(k, r.id))!, origin });
        else if (changed) upserts.push({ collection: k, id: r.id, data: r, origin }); // keeps its place
        before.delete(r.id);
      });
      for (const id of before.keys()) {
        deletes.push({ collection: k, id });
        sorts.delete(sortKey(k, id));
      }
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      if (b === undefined) deletes.push({ collection: META, id: k });
      else upserts.push({ collection: META, id: k, data: b, sort: 0, origin });
    }
  }
  const lists = (db: AnyDb) => Object.keys(db).filter((k) => Array.isArray(db[k])).sort();
  if (lists(prev).join() !== lists(next).join()) {
    upserts.push({ collection: SCHEMA, id: 'collections', data: lists(next), sort: 0, origin });
  }
  return { upserts, deletes };
}

// ---------- Writing ----------
/**
 * Records only owners and admins may change: installed plugins, which plugins are on, and which
 * version of the document templates documents draw with. Keep in step with is_admin_record() in
 * supabase/migrations/ (20261128090000_plugin_admins.sql, then 20261129170000_document_bundle_admins.sql),
 * which enforces it.
 */
export const adminOnly = (k: Key) => k.collection === 'installedPlugins' || (k.collection === META && (k.id === 'plugins' || k.id === 'documentBundle' || k.id === 'workspaceBrand'));

/** The database refused a change only owners and admins may make (everything else was saved). */
export class AdminOnlyRefused extends Error {
  constructor(cause: unknown) {
    super(`Only owners and admins can change plugins or which document templates are used; that change was not saved. (${cause instanceof Error ? cause.message : String(cause)})`);
    this.name = 'AdminOnlyRefused';
  }
}

/** The database has no save_records(): it is missing a migration this version needs. Nothing was saved. */
export class DatabaseNeedsUpdate extends Error {
  constructor() {
    super('The database is missing an update this version of BuildTrack needs, so changes can\'t be saved. Run the migrations (npm run db:push).');
    this.name = 'DatabaseNeedsUpdate';
  }
}

/** Rows per save_records() call. A larger change goes in several calls that share its id. */
const CHUNK = 500;

export class RecordAccessDenied extends Error {}

/** Never split a restricted edit across transactions or retry a denied portion. */
export async function writePartialChanges(client: SupabaseClient, companyId: string, changes: Changes, context: ChangeContext) {
  if (changes.upserts.length + changes.deletes.length > CHUNK) {
    throw new RecordAccessDenied('Too many changes for one restricted save. Reload and make smaller edits.');
  }
  await saveRows(client, companyId, context, changes.upserts, changes.deletes);
}

/**
 * Writes the changes for the company through save_records(), labelled with `context` (its id and
 * description reach every history row). Changes only admins may make (adminOnly) are sent last, on
 * their own: if the database refuses them, everything else is still saved, and AdminOnlyRefused
 * is thrown.
 */
export async function writeChanges(client: SupabaseClient, companyId: string, { upserts, deletes }: Changes, context: ChangeContext) {
  await saveRows(client, companyId, context, upserts.filter((r) => !adminOnly(r)), deletes.filter((d) => !adminOnly(d)));
  const admin = { upserts: upserts.filter(adminOnly), deletes: deletes.filter(adminOnly) };
  if (!admin.upserts.length && !admin.deletes.length) return;
  try {
    await saveRows(client, companyId, context, admin.upserts, admin.deletes);
  } catch (e) {
    throw e instanceof DatabaseNeedsUpdate ? e : new AdminOnlyRefused(e);
  }
}

/** Each call is one transaction: a refused row fails the whole call. A row without `sort` keeps its place. */
async function saveRows(client: SupabaseClient, companyId: string, change: ChangeContext, upserts: Row[], deletes: Key[]) {
  const rows = [...upserts.filter(r=>r.collection!=="links"), ...upserts.filter(r=>r.collection==="links"), ...deletes.map((d) => ({ ...d, delete: true as const }))];
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const { error } = await client.rpc('save_records_v2', {
      company: companyId,
      change,
      upserts: chunk.filter((r): r is Row => !('delete' in r)).map(({ company_id: _, ...r }) => r),
      deletes: chunk.filter((r) => 'delete' in r).map(({ collection, id }) => ({ collection, id })),
    });
    if (error?.code === '42501') throw new RecordAccessDenied('Permission denied. Changes were not saved. Reload to discard them.');
    if (error) throw error.code === 'PGRST202' ? new DatabaseNeedsUpdate() : new Error(error.message);
  }
}
