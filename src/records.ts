// A company's data in the `records` table (one row per record, see supabase/migrations), shared
// by the app (src/cloud.ts) and the agent server (src/agent/http.ts):
//   - loadRecords() reads a company's rows into a Db;
//   - diffRecords() works out which rows to write and delete to turn one version of a Db into
//     another;
//   - writeChanges() sends those, in batches.
// Plain code only (no browser, React or Vite settings), so the agent server can run it too.
import type { SupabaseClient } from '@supabase/supabase-js';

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
export async function loadRecords(client: SupabaseClient, companyId: string, sorts: Sorts): Promise<AnyDb> {
  const out: AnyDb = {};
  let known: string[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await client
      .from('records')
      .select('collection,id,data,sort')
      .eq('company_id', companyId)
      .order('collection')
      .order('sort')
      .order('id')
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    for (const r of data as Required<Row>[]) {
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
 * Records only owners and admins may change. Keep in step with is_admin_record() in
 * supabase/migrations/20261128090000_plugin_admins.sql, which enforces it.
 */
export const adminOnly = (k: Key) => k.collection === 'installedPlugins' || (k.collection === META && k.id === 'plugins');

/** The database refused a change only owners and admins may make (everything else was saved). */
export class AdminOnlyRefused extends Error {
  constructor(cause: unknown) {
    super(`Only owners and admins can change plugins; that change was not saved. (${cause instanceof Error ? cause.message : String(cause)})`);
    this.name = 'AdminOnlyRefused';
  }
}

/**
 * Writes the changes for the company. Changes only admins may make (adminOnly) are sent last, on
 * their own: if the database refuses them, everything else is still saved, and AdminOnlyRefused
 * is thrown.
 */
export async function writeChanges(client: SupabaseClient, companyId: string, { upserts, deletes }: Changes) {
  await writeRows(client, companyId, upserts.filter((r) => !adminOnly(r)), deletes.filter((d) => !adminOnly(d)));
  const admin = { upserts: upserts.filter(adminOnly), deletes: deletes.filter(adminOnly) };
  if (!admin.upserts.length && !admin.deletes.length) return;
  try {
    await writeRows(client, companyId, admin.upserts, admin.deletes);
  } catch (e) {
    throw new AdminOnlyRefused(e);
  }
}

async function writeRows(client: SupabaseClient, companyId: string, upserts: Row[], deletes: Key[]) {
  // A batch sends the same columns for every row, so rows that keep their sort go separately
  // (a missing column would otherwise be written as null).
  const withSort = upserts.filter((r) => r.sort !== undefined);
  const keepSort = upserts.filter((r) => r.sort === undefined).map(({ sort: _, ...r }) => r);
  for (const group of [withSort, keepSort]) {
    for (let i = 0; i < group.length; i += 500) {
      const rows = group.slice(i, i + 500).map((r) => ({ ...r, company_id: companyId }));
      const { error } = await client.from('records').upsert(rows, { onConflict: 'company_id,collection,id' });
      if (error) throw new Error(error.message);
    }
  }
  const byCollection = new Map<string, string[]>();
  for (const d of deletes) byCollection.set(d.collection, [...(byCollection.get(d.collection) ?? []), d.id]);
  for (const [collection, ids] of byCollection) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await client.from('records').delete().eq('company_id', companyId).eq('collection', collection).in('id', ids.slice(i, i + 200));
      if (error) throw new Error(error.message);
    }
  }
}
