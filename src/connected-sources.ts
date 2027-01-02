import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { cloud, currentCompany, hasPartialRecords, signedInAccount } from './cloud';
import type { Db } from './data';
import { loadCollectionRows, loadCollections, resolveCollectionLabels } from './custom-collections';
import { bankRows, collectionRows, financialRows, procurementRows, registerPages } from './connected-projections';
import type { ConnectedWidget, ConnectedSource, ConnectedResult } from './connected';
import { todayYmd } from './model';
import { usePlugins } from './plugins/registry';
import { useStore } from './store';

const access = z.object({ access: z.enum(['owner', 'reader']) });
const links = z.record(z.string(), z.object({ job: z.string().nullable() }));
const unavailable = { error: 'Source unavailable. Check access and refresh.' };
const loading = { error: 'Loading records…' };

async function bank(company: string, signal: AbortSignal, load: boolean, allowJobs: boolean) {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session || !cloud) throw Error();
  const token = session.access_token;
  async function request(body: object) {
    const response = await fetch('/api/connections', {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, company }),
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  if (!load) {
    const { access: role } = access.parse(await request({ action: 'banking_access' }));
    return { jobLinks: allowJobs && role === 'owner' };
  }
  const data = await registerPages((cursor) => request({ action: 'banking', cursor }));
  // Draft coding is optional and owner-only. A missing RPC must not turn a
  // register into a misleading list of transactions all counted as unassigned.
  let coding: null | z.infer<typeof links> = null;
  if (allowJobs && data.role === 'owner') {
    const result = await cloud.rpc('bank_coding', { company }).abortSignal(signal);
    if (!result.error) coding = links.safeParse(result.data).data ?? null;
  }
  const result = bankRows(data.rows, coding);
  return { jobLinks: result.jobLinks, result };
}

async function custom(ids: string[], db: Pick<Db, 'jobs' | 'team'> | undefined, allowJobs: boolean) {
  const { collections, owner } = await loadCollections();
  const catalog: ConnectedSource[] = collections.map((c) => ({
    source: 'custom',
    collection: c.id,
    label: c.name,
    fields: c.fields,
    definitions: c.definitions,
    actions: [...(c.create ? ['create' as const] : []), ...(c.update ? ['edit' as const] : [])],
    links: allowJobs && c.definitions.some((field) => field.type === 'job') ? ['jobs'] : [],
  }));
  const results = new Map<string, ConnectedResult>();
  await Promise.all(
    collections
      .filter((c) => ids.includes(c.id))
      .map(async (c) => {
        try {
          if (!db) throw Error();
          const [items, display] = await Promise.all([loadCollectionRows(c.id), resolveCollectionLabels(c, db)]);
          const job = allowJobs ? c.definitions.findIndex((field) => field.type === 'job') : -1;
          const date = c.definitions.findIndex((field) => field.type === 'date');
          const rows = collectionRows(c.fields, items).map((row, index) => {
            const item = items[index];
            const jobId = item.values[job];
            return {
              ...row,
              jobIds: jobId ? [jobId] : [],
              date: item.values[date] || undefined,
              restrictedJob: item.restricted?.includes(job),
            };
          });
          results.set(c.id, {
            rows,
            jobLinks: job >= 0,
            custom: { collection: c, items: new Map(items.map((item) => [item.id, item])), display },
          });
        } catch {
          results.set(c.id, unavailable);
        }
      }),
  );
  return { catalog, results, owner };
}

// An assigned-only payment grant cannot prove all payments for the
// displayed invoices are present. Withhold balances unless dependencies are complete.
async function broadReads(company: string, signal: AbortSignal) {
  const response = await cloud!.rpc('connected_read_grants', { company }).abortSignal(signal);
  const parsed = z.array(z.string()).safeParse(response.data);
  return new Set(!response.error && parsed.success ? parsed.data : []);
}

type Snapshot = {
  key: string;
  register?: Awaited<ReturnType<typeof bank>> | null;

  grants?: Set<string> | null;
};

export function useConnectedSources(widgets: readonly ConnectedWidget[]) {
  const { db } = useStore();
  const plugins = usePlugins();
  const routes = new Set(plugins.flatMap((p) => p.routes?.map((r) => r.path) ?? []));
  const company = currentCompany();
  const partial = hasPartialRecords();
  const allowJobs = routes.has('/jobs');
  const account = signedInAccount()?.email;
  const banking = routes.has('/banking') && widgets.some((w) => w.source === 'banking');
  const discover = !widgets.length;
  const customIds = [
    ...new Set(widgets.flatMap((w) => (w.source === 'custom' && w.collection ? [w.collection] : []))),
  ]
    .sort()
    .join(',');
  const checkBank = banking || (discover && routes.has('/banking'));
  const key = JSON.stringify([company, account, allowJobs, partial, banking, checkBank, discover, customIds]);
  const [snapshot, set] = useState<Snapshot>();
  const state = snapshot?.key === key ? snapshot : undefined;
  useEffect(() => {
    if (!company || !cloud) return;
    let controller: AbortController | undefined;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      function update(patch: Partial<Snapshot>) {
        if (!signal.aborted && currentCompany() === company && signedInAccount()?.email === account)
          set((old) => ({ ...(old?.key === key ? old : { key }), ...patch }));
      }
      if (checkBank)
        void bank(company!, signal, banking, allowJobs).then(
          (register) => update({ register }),
          () => update({ register: null }),
        );
      if (partial)
        void broadReads(company!, signal).then(
          (grants) => update({ grants }),
          () => update({ grants: null }),
        );
    }
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [key, company, account, allowJobs, checkBank, banking, discover, customIds, partial]);

  // Refresh collection data after a reviewed change without reloading unrelated banking pages.
  const [loaded, setLoaded] = useState<{ key: string; data: Awaited<ReturnType<typeof custom>> | null }>();
  const customData = loaded?.key === key ? loaded.data : undefined;
  const model = useMemo(
    () => (customIds ? { jobs: db.jobs, team: db.team } : undefined),
    [customIds, db.jobs, db.team],
  );
  useEffect(() => {
    if (!company || !cloud || (!discover && !customIds)) return;
    let generation = 0;
    async function read() {
      const request = ++generation;
      const data = await custom(customIds ? customIds.split(',') : [], model, allowJobs).catch(() => null);
      if (request === generation && company === currentCompany() && account === signedInAccount()?.email)
        setLoaded({ key, data });
    }
    void read();
    const timer = window.setInterval(read, 60000);
    window.addEventListener('focus', read);
    window.addEventListener('buildtrack:collections-changed', read);
    return () => {
      generation++;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('buildtrack:collections-changed', read);
    };
  }, [company, account, key, customIds, allowJobs, model, discover]);

  const broad = (...resources: string[]) => !partial || resources.every((name) => state?.grants?.has(name));
  const canCost = broad('budgets', 'budgetLines', 'expenses', 'bills', 'jobs.financials');
  const catalog: ConnectedSource[] = [];
  const jobField = allowJobs ? ['job'] : [];
  const jobs = allowJobs ? ['jobs'] : [];
  const selections = useMemo(
    () => plugins.find((p) => p.id === 'buildtrack.procurement')?.explorerRows?.(db).selections,
    [db, plugins],
  );
  if (routes.has('/procurement') && (broad('selections') || selections?.length))
    catalog.push({
      source: 'procurement',
      label: 'Procurement selections',
      fields: ['title', 'orderStatus', 'neededOnSite', 'supplierName', ...jobField],
      links: jobs,
    });
  if (routes.has('/expenses') && (broad('expenses') || db.expenses.length))
    catalog.push({
      source: 'expenses',
      label: 'Recorded expenses',
      fields: ['description', 'amount', 'date', 'vendor', ...jobField],
      links: jobs,
    });
  if (routes.has('/bills') && broad('payments') && (broad('bills') || db.bills.length))
    catalog.push({
      source: 'bills',
      label: 'Unpaid open bills',
      fields: ['number', 'balance', 'status', 'date', 'vendor', ...jobField],
      links: jobs,
    });
  if (
    routes.has('/invoices') &&
    broad('payments', 'budgets', 'budgetLines') &&
    (broad('invoices') || db.invoices.length)
  )
    catalog.push({
      source: 'invoices',
      label: 'Unpaid sent invoices',
      fields: ['number', 'balance', 'status', 'date', ...jobField],
      links: jobs,
    });
  if (state?.register)
    catalog.push({
      source: 'banking',
      label: 'Bank transactions',
      fields: [
        'description',
        'amount',
        'currency',
        'date',
        'status',
        'merchant',
        ...(state.register.jobLinks ? ['job'] : []),
      ],
      links: state.register.jobLinks ? jobs : [],
    });
  if (customData) catalog.push(...customData.catalog);

  function result(w: ConnectedWidget): ConnectedResult {
    if (w.source === 'custom') {
      if (cloud && company && customData === undefined) return loading;
      return customData?.results.get(w.collection ?? '') ?? unavailable;
    }
    if (w.source === 'banking') {
      if (cloud && company && banking && state?.register === undefined) return loading;
      return state?.register?.result ?? unavailable;
    }
    if (!catalog.some((c) => c.source === w.source))
      return partial && state?.grants === undefined ? loading : unavailable;
    try {
      const rows =
        w.source === 'procurement'
          ? procurementRows(selections)
          : w.source === 'expenses' || w.source === 'invoices' || w.source === 'bills'
            ? financialRows(w.source, db, todayYmd())
            : undefined;
      if (!rows) return unavailable;
      return { rows: allowJobs ? rows : rows.map((row) => ({ ...row, jobIds: [] })), jobLinks: allowJobs };
    } catch {
      return unavailable;
    }
  }
  return { catalog, canCost, result, canDesignCollections: customData?.owner === true };
}
