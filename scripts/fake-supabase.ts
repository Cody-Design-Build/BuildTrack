// A small in-memory stand-in for the Supabase client, enough for the record sync (src/records.ts)
// and the agent server's database functions: reading the `records` table (select with eq
// filters, order and range), and rpc(). save_records() follows the SQL
// (supabase/migrations/20261128223744_record_history.sql): one call is all or nothing, a row
// without `sort` keeps its place, and each insert, update (of data) and delete adds a row to
// `history`, shaped like record_history.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Key, Row } from '../src/records';

export type FakeRow = { company_id: string; collection: string; id: string; data: unknown; sort: number; origin: string | null };
export type FakeHistoryRow = {
  seq: number; company_id: string; collection: string; record_id: string; op: 'insert' | 'update' | 'delete';
  before: unknown; after: unknown; at: string; by: string | null; client_id: string | null;
  change_id: string; description: string | null; context: Record<string, unknown> | null;
};
type Result = { data: unknown; error: { message: string; code?: string } | null };

export class FakeSupabase {
  rows = new Map<string, FakeRow>();
  history: FakeHistoryRow[] = [];
  calls = { select: 0, save_records: 0 };
  /** Rows the access rules refuse (e.g. an admin-only record for a member); a refused row fails its whole call. */
  refuse: (k: Key) => boolean = () => false;
  constructor(private rpcs: (fn: string, args?: Record<string, unknown>) => unknown = () => null) {}

  get client() {
    return this as unknown as SupabaseClient;
  }

  rpc(fn: string, args?: Record<string, unknown>): Promise<Result> {
    if (fn === 'save_records') return Promise.resolve(this.saveRecords(args as never));
    return Promise.resolve({ data: this.rpcs(fn, args), error: null });
  }

  from(table: string) {
    if (table !== 'records') throw new Error(`fake supabase: no table ${table}`);
    return new Query(this);
  }

  /** One company's rows, as plain objects. */
  of(companyId: string) {
    return [...this.rows.values()].filter((r) => r.company_id === companyId);
  }
  row(companyId: string, collection: string, id: string) {
    return this.rows.get(key(companyId, collection, id));
  }

  private saveRecords(a: { company: string; change: unknown; upserts?: Row[]; deletes?: Key[] }): Result {
    this.calls.save_records++;
    const change = a.change as Record<string, unknown> | null;
    if (!change || typeof change !== 'object' || Array.isArray(change)) return { data: null, error: { message: 'change must be an object like {"id": "...", "description": "..."}' } };
    const upserts = clone(a.upserts ?? []);
    const deletes = a.deletes ?? [];
    if ([...upserts, ...deletes].some((k) => this.refuse(k))) return { data: null, error: { message: 'new row violates row-level security policy for table "records"' } };
    const { id, description, ...rest } = change;
    const at = new Date().toISOString();
    const log = (k: Key, op: FakeHistoryRow['op'], before: unknown, after: unknown) =>
      this.history.push({
        seq: this.history.length + 1, company_id: a.company, collection: k.collection, record_id: k.id, op, before: before ?? null, after: after ?? null, at,
        by: null, client_id: null, change_id: String(id), description: typeof description === 'string' ? description : null, context: Object.keys(rest).length ? rest : null,
      });
    for (const r of upserts) {
      const k = key(a.company, r.collection, r.id);
      const old = this.rows.get(k);
      this.rows.set(k, { company_id: a.company, collection: r.collection, id: r.id, data: r.data, sort: r.sort ?? old?.sort ?? 0, origin: r.origin ?? null });
      if (!old) log(r, 'insert', null, r.data);
      else if (JSON.stringify(old.data) !== JSON.stringify(r.data)) log(r, 'update', old.data, r.data);
    }
    for (const d of deletes) {
      const k = key(a.company, d.collection, d.id);
      const old = this.rows.get(k);
      if (!old) continue;
      this.rows.delete(k);
      log(d, 'delete', old.data, null);
    }
    return { data: null, error: null };
  }
}

const key = (company: string, collection: string, id: string) => `${company}\u0000${collection}\u0000${id}`;
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

class Query implements PromiseLike<Result> {
  private filters: ((r: FakeRow) => boolean)[] = [];
  private orders: string[] = [];
  private window: [number, number] | null = null;
  constructor(private db: FakeSupabase) {}

  select(_columns: string) {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((r) => (r as Record<string, unknown>)[column] === value);
    return this;
  }
  order(column: string) {
    this.orders.push(column);
    return this;
  }
  range(from: number, to: number) {
    this.window = [from, to];
    return this;
  }

  then<A = Result, B = never>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run()).then(ok, fail);
  }

  private run(): Result {
    this.db.calls.select++;
    const cmp = (a: unknown, b: unknown) => (a === b ? 0 : (a as string | number) < (b as string | number) ? -1 : 1);
    const sorted = [...this.db.rows.values()].filter((r) => this.filters.every((f) => f(r))).sort((a, b) => {
      for (const c of this.orders) {
        const d = cmp((a as Record<string, unknown>)[c], (b as Record<string, unknown>)[c]);
        if (d) return d;
      }
      return 0;
    });
    const page = this.window ? sorted.slice(this.window[0], this.window[1] + 1) : sorted;
    return { data: page.map(({ collection, id, data, sort }) => ({ collection, id, data: clone(data), sort })), error: null };
  }
}
