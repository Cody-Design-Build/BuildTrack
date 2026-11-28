// A small in-memory stand-in for the Supabase client, enough for the record sync (src/records.ts)
// and the agent server's database functions: the `records` table (select with eq filters, order
// and range; upsert with onConflict; delete with eq and in filters) and rpc(). It follows
// PostgREST where the sync depends on it: a batch upsert sends the same columns for every row
// (missing ones become null, and `sort` may not be null), and on conflict only the sent columns
// are updated.
import type { SupabaseClient } from '@supabase/supabase-js';

export type FakeRow = { company_id: string; collection: string; id: string; data: unknown; sort: number; origin: string | null };
type Result = { data: unknown; error: { message: string } | null };

export class FakeSupabase {
  rows = new Map<string, FakeRow>();
  calls = { select: 0, upsert: 0, delete: 0 };
  constructor(private rpcs: (fn: string, args?: Record<string, unknown>) => unknown = () => null) {}

  get client() {
    return this as unknown as SupabaseClient;
  }

  rpc(fn: string, args?: Record<string, unknown>) {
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
}

const key = (company: string, collection: string, id: string) => `${company}\u0000${collection}\u0000${id}`;
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

class Query implements PromiseLike<Result> {
  private op: 'select' | 'upsert' | 'delete' = 'select';
  private filters: ((r: FakeRow) => boolean)[] = [];
  private orders: string[] = [];
  private window: [number, number] | null = null;
  private values: Record<string, unknown>[] = [];
  constructor(private db: FakeSupabase) {}

  select(_columns: string) {
    this.op = 'select';
    return this;
  }
  upsert(values: Record<string, unknown> | Record<string, unknown>[], o: { onConflict?: string } = {}) {
    if (o.onConflict !== 'company_id,collection,id') throw new Error(`fake supabase: unexpected onConflict ${o.onConflict}`);
    this.op = 'upsert';
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }
  delete() {
    this.op = 'delete';
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((r) => (r as Record<string, unknown>)[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((r) => values.includes((r as Record<string, unknown>)[column]));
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
    const db = this.db;
    db.calls[this.op]++;
    const matching = () => [...db.rows.values()].filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'select') {
      const cmp = (a: unknown, b: unknown) => (a === b ? 0 : (a as string | number) < (b as string | number) ? -1 : 1);
      const sorted = matching().sort((a, b) => {
        for (const c of this.orders) {
          const d = cmp((a as Record<string, unknown>)[c], (b as Record<string, unknown>)[c]);
          if (d) return d;
        }
        return 0;
      });
      const page = this.window ? sorted.slice(this.window[0], this.window[1] + 1) : sorted;
      return { data: page.map(({ collection, id, data, sort }) => ({ collection, id, data: clone(data), sort })), error: null };
    }
    if (this.op === 'delete') {
      if (!this.filters.length) return { data: null, error: { message: 'DELETE requires a WHERE clause' } };
      for (const r of matching()) db.rows.delete(key(r.company_id, r.collection, r.id));
      return { data: null, error: null };
    }
    // upsert: like PostgREST, every row in the batch has the union of the batch's columns
    const columns = [...new Set(this.values.flatMap((v) => Object.keys(v)))];
    const sent = this.values.map((v) => Object.fromEntries(columns.map((c) => [c, v[c] === undefined ? null : clone(v[c])])));
    if (sent.some((v) => v.sort === null)) return { data: null, error: { message: 'null value in column "sort" violates not-null constraint' } };
    for (const v of sent) {
      const k = key(String(v.company_id), String(v.collection), String(v.id));
      const old = db.rows.get(k);
      db.rows.set(k, { ...(old ?? { sort: 0, origin: null }), ...v } as FakeRow);
    }
    return { data: null, error: null };
  }
}
