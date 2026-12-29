// Every money figure BuildTrack shows for some data: each figure every proposal, change order,
// invoice, bill and bid package prints (as src/components/DocumentView.tsx draws them), each
// invoice's status, balance, whether it is overdue or on Home's unpaid list and whether it takes a
// payment, each job's billing (the Invoices screen), money picture (jobRollup) and job costing,
// Home's waiting lists, the Documents list, every data source a page can draw, and every number the
// read-only agent tools return. Numbers BuildTrack keeps unrounded are compared in full.
//
// Used by scripts/money.test.ts and scripts/money-data.test.ts, and by scripts/money-check.mjs,
// which bundles this file against two versions of src/ and compares them on the same data, so it
// must only use what both versions have. Reads only.
import type { Db } from '../src/data';
import { money } from '../src/model';
import { invoiceMoney, invoiceStage, jobBilling, unpaidInvoices, whyNotPayInvoice } from '../src/core/money-in/invoices';
import { jobRollup } from '../src/core/money-in/budgets';
import { dataAt, dataSources } from '../src/core/documents/data';
import { documentRefs } from '../src/core/documents/kinds';
import { budgetDocument } from '../src/core/documents/budget';
import { invoiceDocument } from '../src/core/documents/invoice';
import { billDocument } from '../src/core/documents/bill';
import { bidPackageDocument } from '../src/plugins/bids/document';
import type { BidsDb } from '../src/plugins/bids/types';
import type { DocCell, DocColumn, DocumentModel } from '../src/core/documents/model';
import { jobCosts } from '../src/plugins/costing/costing';
import { costEntries, waiting } from '../src/plugins/registry';
import type { Plugin, WaitingList } from '../src/plugins/sdk';
import { PLUGIN_TOOLS } from '../src/agent/plugins';
import { kernelTools } from '../src/agent/tools';
import { readRequestScopeFrom } from '../src/session';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';

/** One figure: where it is, and its text. */
export interface Figure {
  where: string;
  text: string;
}

const cell = (column: DocColumn, value: DocCell) =>
  column.type === 'money' ? money(Number(value), true) : column.type === 'percent' ? `${Math.round(Number(value) * 10) / 10}%` : null;

/** What a document prints for money and percentages, in page order. */
export function printedFigures(doc: DocumentModel): Figure[] {
  const out: Figure[] = [];
  const body = doc.body?.kind === 'table' ? doc.body : null;
  let heading = '';
  body?.sections.forEach((rows) => rows.forEach((r, i) => {
    if (r.kind === 'heading' || r.kind === 'subheading') heading = r.text;
    if (r.kind === 'heading' || r.kind === 'subheading') return;
    const name = r.kind === 'line' ? String(r.cells[0] ?? '—') : r.kind === 'group' ? r.name : r.kind === 'subtotal' ? `${r.of} subtotal` : r.label;
    const columns = r.kind === 'line' ? body.columns : r.kind === 'group' ? body.columns.slice(1) : body.columns.slice(body.columns.length - r.cells.length);
    r.cells.forEach((v, c) => {
      const text = cell(columns[c], v);
      if (text !== null) out.push({ where: `${heading ? `${heading} › ` : ''}${name} (row ${i + 1}) · ${columns[c].label}`, text });
    });
  }));
  for (const t of doc.totals) out.push({ where: t.label, text: `${t.payment ? '−' : ''}${money(t.amount, true)}` });
  out.push({ where: 'Closing', text: [doc.closing].flat().join('') });
  return out;
}

/**
 * Who sees a set of figures: `sent` the customer or vendor has the document (sent, signed, paid or
 * void), `draft` not yet, `internal` a screen or agent tool inside BuildTrack.
 */
export type Audience = 'sent' | 'draft' | 'internal';

export interface Figures {
  key: string; // e.g. "invoices/inv-j12-2", "jobs/j12/billing", 'tools/job_billing {"jobId":"j12"}'
  name: string; // e.g. "Invoice 12-2 (Sent)"
  audience: Audience;
  figures: Figure[];
}

const dollars = (n: number) => money(n, true);

/** An invoice's standing besides what it prints: how it's shown, what's owed, overdue, on Home, whether it takes a payment. */
function invoiceStanding(db: Db, inv: Db['invoices'][number], today: string, unpaid: Set<string>): Figure[] {
  const m = invoiceMoney(db, inv);
  const stage = invoiceStage(db, inv, undefined, today);
  return [
    { where: 'Shown as', text: stage },
    { where: 'Amount', text: dollars(m.amount) },
    { where: 'Paid', text: dollars(m.paid) },
    { where: 'Balance', text: dollars(m.balance) },
    { where: 'Balance, unrounded', text: String(m.balance) },
    { where: 'Overdue', text: stage === 'Overdue' ? 'yes' : 'no' },
    { where: "On Home's unpaid list", text: unpaid.has(inv.id) ? 'yes' : 'no' },
    ...[m.balance, 0.01].map((a) => ({ where: `Paying ${a}`, text: whyNotPayInvoice(db, inv.id, a) || 'takes it' })),
  ];
}

const user = { email: 'money-check@example.com', name: 'Money check' };

/** Runs `fn` with the company's plugins on, as the agent server does, so contracts (costs/v1, waiting/v1) answer. */
async function withCompanyPlugins<T>(db: Db, fn: (plugins: Plugin[]) => T | Promise<T>): Promise<T> {
  const plugins = activeOf(PLUGIN_BASES, normalizeChoices(db.plugins)) as Plugin[];
  readRequestScopeFrom(() => ({ account: user, plugins }));
  try {
    return await fn(plugins);
  } finally {
    readRequestScopeFrom(() => undefined);
  }
}

/** Every text in a data source's output, by where it is. */
function textsIn(value: unknown, at: string, out: Figure[]) {
  if (typeof value === 'string') out.push({ where: at, text: value });
  else if (Array.isArray(value)) value.forEach((v, i) => textsIn(v, `${at}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) textsIn(v, `${at}.${k}`, out);
}

/** Every document, invoice standing, job billing, job money, job costing, Home list, Documents list and data source figure for `db` on `today` (yyyy-mm-dd). */
export const everyDocument = (db: Db, today: string): Promise<Figures[]> => withCompanyPlugins(db, (plugins) => figuresOf(db, today, plugins));

function figuresOf(db: Db, today: string, plugins: Plugin[]): Figures[] {
  const doc = (key: string, d: DocumentModel, status: string, extra: Figure[] = []): Figures =>
    ({ key, name: `${d.name} (${status})`, audience: status === 'Draft' ? 'draft' : 'sent', figures: [...printedFigures(d), ...extra] });
  const bids = db as BidsDb;
  const unpaid = new Set(unpaidInvoices(db).map((w) => w.id));
  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const refs = documentRefs(db, kinds);
  // agreement_price was added after the fixture's base: it repeats figures the proposal's or change
  // order's own document prints (pinned through that document here; scripts/documents.test.ts checks
  // they are equal), so it is left out rather than making every budget's fingerprint new.
  const all = dataSources(plugins).filter((s) => s.id !== 'agreement_price');
  const sources = (at: ReturnType<typeof dataAt>): Figure[] => all.flatMap((src) => {
    const out: Figure[] = [];
    textsIn(src.build(db, at), src.id, out);
    return out;
  });
  const rollup = (jobId: string): Figure[] => {
    const r = jobRollup(db, jobId);
    return [
      ...(['contract', 'pending'] as const).flatMap((k) => (['cost', 'price'] as const).map((f) => ({ where: `${k} ${f}`, text: String(r[k][f]) }))),
      ...(['pendingCount', 'draftCount', 'approvedCount', 'spent'] as const).map((k) => ({ where: k, text: String(r[k]) })),
    ];
  };
  const costing = (jobId: string): Figure[] => {
    const c = jobCosts(costEntries(db, jobId), db.costCodes);
    return [
      ...c.rows.flatMap((r) => (['budget', 'price', 'committed', 'actual', 'paid', 'projected', 'variance'] as const)
        .map((k) => ({ where: `${r.code ? `${r.code.number} ${r.code.name}` : 'Not coded'} · ${k}`, text: dollars(r[k]) }))),
      ...(['budget', 'price', 'committed', 'actual', 'paid', 'projected', 'variance', 'profit'] as const).map((k) => ({ where: `Total · ${k}`, text: dollars(c[k]) })),
    ];
  };
  return [
    ...db.budgets.map((b) => doc(`budgets/${b.id}`, budgetDocument(db, b), b.status)),
    ...db.invoices.map((i) => doc(`invoices/${i.id}`, invoiceDocument(db, i), i.status, invoiceStanding(db, i, today, unpaid))),
    ...db.bills.map((b) => doc(`bills/${b.id}`, billDocument(db, b), b.status)),
    ...(bids.bidPackages ?? []).map((p) => doc(`bidPackages/${p.id}`, bidPackageDocument(bids, p), p.status)),
    ...db.jobs.flatMap((j): Figures[] => {
      const b = jobBilling(db, j.id, today);
      return [
        { key: `jobs/${j.id}/billing`, name: `${j.name}: billing (Invoices screen)`, audience: 'internal', figures: (['contract', 'billed', 'received', 'outstanding', 'overdue', 'drafts', 'left'] as const).map((k) => ({ where: k, text: dollars(b[k]) })) },
        { key: `jobs/${j.id}/costing`, name: `${j.name}: job costing (Costs tab)`, audience: 'internal', figures: costing(j.id) },
        { key: `jobs/${j.id}/rollup`, name: `${j.name}: money picture (Budgets tab, job_budgets, brief)`, audience: 'internal', figures: rollup(j.id) },
        { key: `jobs/${j.id}/data`, name: `${j.name}: data sources for its pages`, audience: 'internal', figures: sources(dataAt(db, kinds, j.id)) },
      ];
    }),
    ...refs.map((r): Figures => ({ key: `${r.collection}/${r.id}/data`, name: `${r.name}: data sources for its pages`, audience: r.status === 'Draft' ? 'draft' : 'sent', figures: sources(dataAt(db, kinds, r.jobId, r)) })),
    { key: 'home/waiting', name: "Home's waiting lists", audience: 'internal', figures: LISTS.flatMap((l) => (waiting(db, l) ?? []).map((w) => ({ where: `${l} ${w.id} ${w.label}`, text: String(w.amount) }))) },
    { key: 'documents', name: 'The Documents list', audience: 'internal', figures: refs.map((r) => ({ where: `${r.kind} ${r.id} ${r.status}`, text: String(r.amount) })) },
  ];
}

const LISTS: WaitingList[] = ['unpaidInvoices', 'unsignedOrders', 'draftBills'];

/** Every number in a tool's result, by where it is (array items named by their id where they have one). */
function numbersIn(value: unknown, at: string, out: Figure[]) {
  if (typeof value === 'number') out.push({ where: at || '(result)', text: String(value) });
  else if (Array.isArray(value)) value.forEach((v, i) => {
    const o = (v ?? {}) as Record<string, unknown>;
    const name = [o.id, o.lineId, o.costCodeId, o.label, o.name].find((x) => typeof x === 'string' && x) ?? String(i);
    numbersIn(v, `${at}[${name}]`, out);
  });
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) numbersIn(v, at ? `${at}.${k}` : k, out);
}

/** The ids a tool's input takes, by the field's name. */
const ID_FIELDS: Record<string, (db: Db) => string[]> = {
  jobId: (db) => db.jobs.map((j) => j.id),
  invoiceId: (db) => db.invoices.map((i) => i.id),
  budgetId: (db) => db.budgets.map((b) => b.id),
  billId: (db) => db.bills.map((b) => b.id),
  packageId: (db) => ((db as BidsDb).bidPackages ?? []).map((p) => p.id),
};

/**
 * Every number the read-only agent tools return (BuildTrack's own and those of the plugins that are
 * on), run on `db` once for each job, invoice, budget, bill or bid package they take. Tools that
 * need anything else (history, the team, a search) are skipped.
 */
export const everyToolResult = (db: Db): Promise<Figures[]> => withCompanyPlugins(db, (plugins) => toolResults(db, plugins));

async function toolResults(db: Db, plugins: Plugin[]): Promise<Figures[]> {
  const refuse = () => { throw new Error('not available'); };
  const ctx = { db, plugins, company: { id: 'money-check', name: db.companyName }, user, save: refuse, rpc: refuse, history: refuse };
  const on = new Set(plugins.map((p) => p.id));
  const out: Figures[] = [];
  for (const tool of [...kernelTools(ctx as never), ...PLUGIN_TOOLS.filter((p) => on.has(p.plugin)).flatMap((p) => p.tools)].filter((t) => !t.writes)) {
    // list_packages / list_selections / list_orders / operations_pulse / list_expenses / get_budget were added after the fixture's base (and reuse the pinned money rules)
    if (tool.name === 'list_packages' || tool.name === 'list_selections' || tool.name === 'list_orders' || tool.name === 'operations_pulse' || tool.name === 'list_expenses' || tool.name === 'get_budget') continue;
    const shape = (tool.input as unknown as { shape: Record<string, { isOptional(): boolean }> }).shape;
    const required = Object.keys(shape).filter((k) => !shape[k].isOptional());
    if (required.length > 1 || required.some((k) => !ID_FIELDS[k])) continue;
    const calls = required.length ? ID_FIELDS[required[0]](db).map((id) => ({ [required[0]]: id })) : [{}];
    for (const args of calls) {
      let result: unknown;
      try {
        result = await tool.run(ctx as never, args as never);
      } catch {
        continue;
      }
      const figures: Figure[] = [];
      // how many records of each kind company_overview counts: not money, and new whenever a plugin adds a list
      numbersIn(tool.name === 'company_overview' ? { ...(result as object), records: undefined } : result, '', figures);
      if (figures.length) out.push({ key: `tools/${tool.name} ${JSON.stringify(args)}`, name: `Agent tool ${tool.name} ${JSON.stringify(args)}`, audience: 'internal', figures });
    }
  }
  return out;
}
