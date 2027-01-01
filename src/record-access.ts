import type { SupabaseClient } from '@supabase/supabase-js';
import { type Db, withEveryList } from './data';
import { loadRecords, type Sorts } from './records';
import { ALL_LISTS } from './seed';

export async function restrictedRecords(client: SupabaseClient, company: string): Promise<boolean> {
  const { data, error } = await client.rpc('record_access_mode', { company });
  if (error) throw new Error(error.message);
  if (typeof data !== 'boolean') throw new Error('Could not verify record access.');
  return data;
}

type Snapshot = { kind: 'partial'; db: Db } | { kind: 'full'; db: Db | null };

/** An empty projection is never a new workspace. Pad lists only in memory so the
 * diff starts with the same keys as the editor, without seeding or schema writes. */
export async function browserSnapshot(client: SupabaseClient, company: string, sorts: Sorts): Promise<Snapshot> {
  const restricted = await restrictedRecords(client, company);
  const rows = await loadRecords(client, company, sorts);
  const db = rows as unknown as Db;
  if (restricted) {
    return { kind: 'partial', db: withEveryList({ companyName: '', ...rows } as unknown as Db, ALL_LISTS) };
  }
  return { kind: 'full', db: Object.keys(rows).length ? db : null };
}
