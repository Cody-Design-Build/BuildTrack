// A small in-memory stand-in for the Supabase client, enough for the record sync (src/records.ts)
// and the agent server's database functions: reading the `records` and `record_history` tables
// (select with eq, in, is null, not null, not in, gte, lt and gt filters, order, range and limit), and rpc().
// Also the signed-in person's `companies`, and storage: upload to and signed links from a bucket,
// only inside a folder named after one of their companies, as the storage rules allow
// (supabase/migrations/20261127200000_companies.sql).
// save_records() follows the SQL
// (supabase/migrations/20261128223744_record_history.sql): one call is all or nothing, a row
// without `sort` keeps its place, and each insert, update (of data) and delete adds a row to
// `history`, shaped like record_history, made by `by` through the agent `clientId` (null: a
// person in the app), as the database reads them from the token.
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
  calls = { select: 0, save_records: 0, upload: 0 };
  /** The companies the signed-in person is a member of, as the `companies` table shows them. */
  companies: { id: string; name: string; created_at: string }[] = [];
  /** Stored files by "<bucket>/<path>". Signed links point at `storageUrl`. */
  objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  storageUrl = 'http://storage.test';
  /** Rows the access rules refuse (e.g. an admin-only record for a member); a refused row fails its whole call. */
  refuse: (k: Key) => boolean = () => false;
  /** Who the token signs in (auth.uid()) and the OAuth client it came from. */
  by: string | null = null;
  clientId: string | null = null;
  constructor(private rpcs: (fn: string, args?: Record<string, unknown>) => unknown = () => null) {}

  get client() {
    return this as unknown as SupabaseClient;
  }

  rpc(fn: string, args?: Record<string, unknown>): Promise<Result> {
    if (fn === 'save_records') return Promise.resolve(this.saveRecords(args as never));
    return Promise.resolve({ data: this.rpcs(fn, args), error: null });
  }

  from(table: string) {
    if (table === 'records') return new Query(this, () => [...this.rows.values()], ({ collection, id, data, sort }) => ({ collection, id, data: clone(data), sort }));
    if (table === 'record_history') return new Query(this, () => this.history, clone);
    if (table === 'companies') return new Query(this, () => this.companies, ({ id, name }) => ({ id, name }));
    throw new Error(`fake supabase: no table ${table}`);
  }

  get storage() {
    return { from: (bucket: string) => new Bucket(this, bucket) };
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
        by: this.by, client_id: this.clientId, change_id: String(id), description: typeof description === 'string' ? description : null, context: Object.keys(rest).length ? rest : null,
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

/** One storage bucket: a member may write and sign links only inside their company's folder. */
class Bucket {
  constructor(private db: FakeSupabase, private bucket: string) {}
  private allowed(path: string) {
    return this.db.companies.some((c) => path.startsWith(`${c.id}/`));
  }
  async upload(path: string, body: Uint8Array, opts: { contentType?: string; upsert?: boolean } = {}): Promise<Result> {
    this.db.calls.upload++;
    if (!this.allowed(path)) return { data: null, error: { message: 'new row violates row-level security policy' } };
    const k = `${this.bucket}/${path}`;
    if (this.db.objects.has(k) && !opts.upsert) return { data: null, error: { message: 'The resource already exists' } };
    this.db.objects.set(k, { bytes: new Uint8Array(body), contentType: opts.contentType ?? 'application/octet-stream' });
    return { data: { path }, error: null };
  }
  async createSignedUrl(path: string, expiresIn: number, opts: { download?: string } = {}): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }> {
    if (!this.allowed(path) || !this.db.objects.has(`${this.bucket}/${path}`)) return { data: null, error: { message: 'Object not found' } };
    const q = new URLSearchParams({ token: `expires-in-${expiresIn}`, ...(opts.download ? { download: opts.download } : {}) });
    return { data: { signedUrl: `${this.db.storageUrl}/object/sign/${this.bucket}/${path}?${q}` }, error: null };
  }
}

const key = (company: string, collection: string, id: string) => `${company}\u0000${collection}\u0000${id}`;
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

type Rec = Record<string, unknown>;

class Query<R extends object> implements PromiseLike<Result> {
  private filters: ((r: Rec) => boolean)[] = [];
  private orders: { column: string; ascending: boolean }[] = [];
  private window: [number, number] | null = null;
  constructor(private db: FakeSupabase, private table: () => R[], private shape: (r: R) => unknown) {}

  select(_columns: string) {
    return this;
  }
  private where(test: (r: Rec) => boolean) {
    this.filters.push(test);
    return this;
  }
  eq(column: string, value: unknown) {
    return this.where((r) => r[column] === value);
  }
  in(column: string, values: unknown[]) {
    return this.where((r) => values.includes(r[column]));
  }
  is(column: string, _null: null) {
    return this.where((r) => r[column] === null);
  }
  /** `not(c, 'is', null)`, or `not(c, 'in', '(a,b)')` as PostgREST writes a list. */
  not(column: string, op: 'is' | 'in', value: null | string) {
    if (op === 'is') return this.where((r) => r[column] !== null);
    const list = String(value).slice(1, -1).split(',');
    return this.where((r) => r[column] !== null && !list.includes(r[column] as string));
  }
  gte(column: string, value: string | number) {
    return this.where((r) => (r[column] as string | number) >= value);
  }
  lt(column: string, value: string | number) {
    return this.where((r) => (r[column] as string | number) < value);
  }
  gt(column: string, value: string | number) {
    return this.where((r) => (r[column] as string | number) > value);
  }
  order(column: string, { ascending = true } = {}) {
    this.orders.push({ column, ascending });
    return this;
  }
  range(from: number, to: number) {
    this.window = [from, to];
    return this;
  }
  limit(n: number) {
    return this.range(0, n - 1);
  }

  then<A = Result, B = never>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run()).then(ok, fail);
  }

  private run(): Result {
    this.db.calls.select++;
    const cmp = (a: unknown, b: unknown) => (a === b ? 0 : (a as string | number) < (b as string | number) ? -1 : 1);
    const sorted = this.table().filter((r) => this.filters.every((f) => f(r as Rec))).sort((a, b) => {
      for (const { column, ascending } of this.orders) {
        const d = cmp((a as Rec)[column], (b as Rec)[column]);
        if (d) return ascending ? d : -d;
      }
      return 0;
    });
    const page = this.window ? sorted.slice(this.window[0], this.window[1] + 1) : sorted;
    return { data: page.map(this.shape), error: null };
  }
}
