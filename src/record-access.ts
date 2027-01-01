import type { SupabaseClient } from '@supabase/supabase-js';
import { type Db, withEveryList } from './data';
import { z } from 'zod';
import { loadRecords, sortKey, type Sorts } from './records';
import { ALL_LISTS } from './seed';

export async function restrictedRecords(client: SupabaseClient, company: string): Promise<boolean> {
  const { data, error } = await client.rpc('record_access_mode', { company });
  if (error) throw new Error(error.message);
  if (typeof data !== 'boolean') throw new Error('Could not verify record access.');
  return data;
}

const projection = z.array(z.object({
  id: z.string(), sort: z.number(), data: z.looseObject({ id: z.string() }),
}).refine(row => row.id === row.data.id));

async function scopedRows(client: SupabaseClient, company: string, collection: 'jobs' | 'accounts', sorts: Sorts) {
  const { data, error } = await client.rpc('scoped_' + collection, { company });
  if (error) throw new Error(error.message);
  return projection.parse(data).map(row => {
    sorts.set(sortKey(collection, row.id), row.sort);
    return row.data;
  });
}

async function financialGrant(client: SupabaseClient, company: string, action: 'read' | 'update') {
  const { data, error } = await client.rpc('business_access', { company, resource: 'jobs.financials', action });
  if (error) throw new Error(error.message);
  return z.object({ allowed: z.boolean() }).parse(data).allowed;
}

type Snapshot = { kind: 'partial'; db: Db; financials: 'hidden' | 'read' | 'edit' } | { kind: 'full'; db: Db | null };

/** An empty projection is never a new workspace. Pad lists only in memory so the
 * diff starts with the same keys as the editor, without seeding or schema writes. */
export async function browserSnapshot(client: SupabaseClient, company: string, sorts: Sorts): Promise<Snapshot> {
  const restricted = await restrictedRecords(client, company);
  const rows = await loadRecords(client, company, sorts);
  const db = rows as unknown as Db;
  if (restricted) {
    // The server projections replace any raw rows; no fallback on a failed or invalid projection.
    const [jobs, accounts, read, update] = await Promise.all([
      scopedRows(client, company, 'jobs', sorts), scopedRows(client, company, 'accounts', sorts),
      financialGrant(client, company, 'read'), financialGrant(client, company, 'update'),
    ]);
    rows.jobs = jobs;
    rows.accounts = accounts;
    return { kind: 'partial', financials: !read ? 'hidden' : update ? 'edit' : 'read', db: withEveryList({ companyName: '', ...rows } as unknown as Db, ALL_LISTS) };
  }
  return { kind: 'full', db: Object.keys(rows).length ? db : null };
}
