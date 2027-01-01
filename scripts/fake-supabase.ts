// A small in-memory stand-in for the Supabase client, enough for the record sync (src/records.ts)
// and the agent server's database functions: reading the `records` and `record_history` tables
// (select with eq, in, is null, not null, not in, gte, lt and gt filters, order, range and limit), and rpc().
// Also the signed-in person's `companies`, and storage: upload to, download from and signed links from a bucket,
// only inside a folder named after one of their companies, as the storage rules allow
// (supabase/migrations/20261127200000_companies.sql). And `file_connections` with its three
// functions (supabase/migrations/20261129004528_file_connections.sql): members read their
// company's row, and only owners and admins (`roles`) connect, choose folders and disconnect.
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
  scopedJobs: unknown = [];
  scopedAccounts: unknown = [];
  restricted: boolean | null = false;
  rows = new Map<string, FakeRow>();
  history: FakeHistoryRow[] = [];
  calls = { select: 0, save_records: 0, upload: 0 };
  /** The companies the signed-in person is a member of, as the `companies` table shows them. */
  companies: { id: string; name: string; created_at: string }[] = [];
  /** Stored files by "<bucket>/<path>". Signed links point at `storageUrl`. */
  objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  storageUrl = 'http://storage.test';
  /** Each person's role in each company, by "<company>:<user>", for is_company_admin and the read rule. */
  roles = new Map<string, 'owner' | 'admin' | 'member'>();
  fileConnections: FakeFileConnection[] = [];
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
    if (fn === 'scoped_jobs') return Promise.resolve({ data: this.scopedJobs, error: null });
    if (fn === 'scoped_accounts') return Promise.resolve({ data: this.scopedAccounts, error: null });
    if (fn === 'business_access') return Promise.resolve({ data: { allowed: false }, error: null });
    if (fn === 'record_access_mode') return Promise.resolve({ data: this.restricted, error: null });
    if (fn === 'save_records_v2') return Promise.resolve(this.saveRecords(args as never));
    if (Object.hasOwn(FILE_FUNCTIONS, fn)) return Promise.resolve(FILE_FUNCTIONS[fn](this, (args ?? {}) as Record<string, unknown>));
    return Promise.resolve({ data: this.rpcs(fn, args), error: null });
  }

  from(table: string) {
    if (table === 'records') return new Query(this, () => [...this.rows.values()], ({ collection, id, data, sort }) => ({ collection, id, data: clone(data), sort }));
    if (table === 'record_history') return new Query(this, () => this.history, clone);
    if (table === 'companies') return new Query(this, () => this.companies, ({ id, name }) => ({ id, name }));
    if (table === 'file_connections') return new Query(this, () => this.fileConnections.filter((r) => this.roleIn(r.company_id)), clone);
    throw new Error(`fake supabase: no table ${table}`);
  }

  get storage() {
    return { from: (bucket: string) => new Bucket(this, bucket) };
  }

  /** The signed-in person's role in a company, or undefined when they aren't a member. */
  roleIn(company: string) {
    return this.by ? this.roles.get(`${company}:${this.by}`) : undefined;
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
  async download(path: string): Promise<{ data: Blob | null; error: { message: string } | null }> {
    const file = this.allowed(path) ? this.db.objects.get(`${this.bucket}/${path}`) : undefined;
    return file ? { data: new Blob([file.bytes as BlobPart], { type: file.contentType }), error: null } : { data: null, error: { message: 'Object not found' } };
  }
  async createSignedUrl(path: string, expiresIn: number, opts: { download?: string } = {}): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }> {
    if (!this.allowed(path) || !this.db.objects.has(`${this.bucket}/${path}`)) return { data: null, error: { message: 'Object not found' } };
    const q = new URLSearchParams({ token: `expires-in-${expiresIn}`, ...(opts.download ? { download: opts.download } : {}) });
    return { data: { signedUrl: `${this.db.storageUrl}/object/sign/${this.bucket}/${path}?${q}` }, error: null };
  }
}

export type FakeFileConnection = {
  company_id: string; provider: string; refresh_token: string; key_id: string; account_id: string; account_name: string;
  team_id: string | null; root_namespace: string | null; roots: Record<string, unknown>; connected_by: string | null; connected_at: string; updated_at: string;
};

const refused = (message: string): Result => ({ data: null, error: { message, code: 'P0001' } });
const isAdmin = (db: FakeSupabase, company: unknown) => ['owner', 'admin'].includes(db.roleIn(String(company)) ?? '');
let tick = 0;
/** now() in the database: always later than the last one, as a transaction's timestamp would be. */
const now = () => new Date(Date.UTC(2026, 10, 29) + ++tick).toISOString();

/** The file connection functions, as the SQL has them. */
const FILE_FUNCTIONS: Record<string, (db: FakeSupabase, a: Record<string, unknown>) => Result> = {
  is_company_admin: (db, a) => ({ data: isAdmin(db, a.company), error: null }),
  connect_files: (db, a) => {
    if (!isAdmin(db, a.company)) return refused('Only owners and admins can connect files');
    if (!a.sealed_token || !a.sealed_key || !a.account) return refused('A connection needs a token, its key id and the account');
    const old = db.fileConnections.find((r) => r.company_id === a.company && r.provider === a.kind);
    const at = now();
    const row: FakeFileConnection = {
      company_id: String(a.company), provider: String(a.kind), refresh_token: String(a.sealed_token), key_id: String(a.sealed_key),
      account_id: String(a.account), account_name: String(a.account_label ?? ''), team_id: (a.team as string | null) ?? null, root_namespace: (a.team_root as string | null) ?? null,
      roots: old && old.account_id === a.account && old.team_id === ((a.team as string | null) ?? null) ? old.roots : {},
      connected_by: db.by, connected_at: at, updated_at: at,
    };
    db.fileConnections = [...db.fileConnections.filter((r) => r !== old), row];
    return { data: null, error: null };
  },
  set_file_roots: (db, a) => {
    if (!isAdmin(db, a.company)) return refused('Only owners and admins can choose the folders');
    if (!a.new_roots || typeof a.new_roots !== 'object' || Array.isArray(a.new_roots)) return refused('Roots must be an object');
    const row = db.fileConnections.find((r) => r.company_id === a.company && r.provider === a.kind);
    if (!row) return refused('Not connected');
    Object.assign(row, { roots: clone(a.new_roots), updated_at: now() });
    return { data: null, error: null };
  },
  disconnect_files: (db, a) => {
    if (!isAdmin(db, a.company)) return refused('Only owners and admins can disconnect files');
    db.fileConnections = db.fileConnections.filter((r) => !(r.company_id === a.company && r.provider === a.kind));
    return { data: null, error: null };
  },
};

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
