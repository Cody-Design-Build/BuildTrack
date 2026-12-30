import { documentTitle } from "../src/core/documents/title";
// Every document says what core's rules say: for each sample record, the totals its document
// builder (src/core/documents/) puts on the page equal the rule's own figures.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { readdirSync, readFileSync } from 'node:fs';
import { readyDb, seed } from '../src/seed';
import { billAmount, billMoney, billPayments, billStage } from '../src/core/money-out/bills';
import { invoiceMoney, invoicePayments, invoiceStage, invoiceTotals } from '../src/core/money-in/invoices';
import { approvedBefore, BUDGET_STATUS_COLOR } from '../src/core/money-in/budgets';
import { moneyRule } from '../src/core/money-in/rules';
import { billDocument } from '../src/core/documents/bill';
import { invoiceDocument } from '../src/core/documents/invoice';
import { budgetDocument } from '../src/core/documents/budget';
import { bidPackageDocument } from '../src/plugins/bids/document';
import type { BidsDb } from '../src/plugins/bids/types';
import type { DocumentModel } from '../src/core/documents/model';
import { documentOf, documentRefs, findDocument, pdfChoices } from '../src/core/documents/kinds';
import { latestDraftFor, layoutsFor } from '../src/core/documents/package';
import { documentKinds } from '../src/plugins/registry';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { dataAt, dataSources, type DataAt, type FieldSchema } from '../src/core/documents/data';
import { MERGE_FIELDS, mergeFields } from '../src/core/documents/merge';
import { jobBilling } from '../src/core/money-in/invoices';
import { approveBudget, createBudget, editBudget, jobRollup, setBudgetStatus, setPaymentSchedule } from '../src/core/money-in/budgets';
import type { BudgetDisplay, BudgetLine } from '../src/core/money-in/types';
import { buildJob, putJob, putJobLink } from '../src/jobs';
import { money } from '../src/model';
import type { Db } from '../src/data';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
const row = (doc: DocumentModel, label: string) => doc.totals.find((t) => t.label === label);
const grand = (doc: DocumentModel) => doc.totals.find((t) => t.grand);
const paidOn = (doc: DocumentModel) => doc.totals.filter((t) => t.payment).reduce((s, t) => s + t.amount, 0);
/** The sum of one column over a document's lines and whole-group lines (not headings or subtotals). */
const column = (doc: DocumentModel, i: number) =>
  doc.body.kind === 'table'
    ? doc.body.sections.flat().reduce((s, r) => s + (r.kind === 'line' ? Number(r.cells[i]) : r.kind === 'group' ? Number(r.cells[i - 1]) : 0), 0)
    : 0;

{
  const about = { kind: 'proposal', id: 'sample' };
  const latest = { about, status: 'Draft', updated: '2026-04-02' };
  const unrelated = [
    { ...latest, status: 'Sent', updated: '2026-04-03' },
    { ...latest, about: { ...about, id: 'other' }, updated: '2026-04-04' },
    { ...latest, about: { ...about, kind: 'invoice' }, updated: '2026-04-05' },
  ];
  check('a document alone ignores sent packets and drafts for other documents', !latestDraftFor(unrelated, about));
  const drafts = [{ ...latest, updated: '2026-04-01' }, latest, ...unrelated];
  check('the Document tab and agent choose the most recently updated matching draft', latestDraftFor(drafts, about) === latest);
}

const db = seed();
{
  const job = db.jobs[0];
  const customer = db.accounts[0];
  const sample = { ...db, jobs: [{ ...job, name: "Oak / Hill" }], accounts: [{ ...customer, name: "Smith" }], jobLinks: [{ id: "sample", jobId: job.id, partyId: customer.id, role: "Customer" as const }] };
  check("PDF name keeps job, customer, type and option number", documentTitle(sample, job.id, "Proposal", "42-2") === "Oak - Hill - Smith - Proposal - 42-2");
}

check('the sample data has bills', db.bills.length > 0);
for (const bill of db.bills) {
  const doc = billDocument(db, bill);
  const m = billMoney(db, bill);
  const paid = paidOn(doc);
  const owed = billPayments(db, bill.id).length || bill.status === 'Paid' ? Math.abs(m.balance) : billAmount(bill);
  const lines = column(doc, 2);
  const problems = [
    !near(row(doc, 'Bill total')?.amount ?? NaN, billAmount(bill)) && `total ${row(doc, 'Bill total')?.amount} ≠ billAmount ${billAmount(bill)}`,
    !near(lines, billAmount(bill)) && `lines add to ${lines}`,
    !near(paid, m.paid) && `payments ${paid} ≠ paid ${m.paid}`,
    !near(grand(doc)?.amount ?? NaN, owed) && `bottom line ${grand(doc)?.amount} ≠ ${owed}`,
  ].filter(Boolean);
  check(`${doc.name}: document totals match the bill's rules`, !problems.length, problems.join('; '));
}

check('the sample data has invoices', db.invoices.length > 0);
for (const inv of db.invoices) {
  const doc = invoiceDocument(db, inv);
  const t = invoiceTotals(db, inv);
  const m = invoiceMoney(db, inv);
  const owed = m.paid > 0 || inv.status === 'Paid' ? Math.abs(m.balance) : t.amount;
  const expect: [string, number][] = [['Contract total', t.value], ['Previously billed', t.previous], ['Billed to date', t.toDate], ['Balance to finish', t.remaining], ['This invoice', t.amount]];
  const problems = [
    ...expect.filter(([label, n]) => !near(row(doc, label)?.amount ?? NaN, n)).map(([label, n]) => `${label} ${row(doc, label)?.amount} ≠ ${n}`),
    !near(column(doc, 1), t.value) && `contract column adds to ${column(doc, 1)}`,
    !near(column(doc, 4), t.amount) && `this-invoice column adds to ${column(doc, 4)}`,
    !near(paidOn(doc), m.paid) && `payments ${paidOn(doc)} ≠ paid ${m.paid}`,
    invoicePayments(db, inv.id).length !== doc.totals.filter((x) => x.payment).length && 'payment count differs',
    !near(grand(doc)?.amount ?? NaN, owed) && `bottom line ${grand(doc)?.amount} ≠ ${owed}`,
  ].filter(Boolean);
  check(`${doc.name}: document totals match the invoice's rules`, !problems.length, problems.join('; '));
}

check('the sample data has proposals and change orders', db.budgets.some((b) => b.kind === 'Proposal') && db.budgets.some((b) => b.kind === 'Change Order'));
for (const budget of db.budgets) {
  const lines = db.budgetLines.filter((l) => l.budgetId === budget.id);
  const price = moneyRule(budget).totals(lines).price;
  // every way the customer can be shown it: each line priced (with or without quantities), group totals, one total
  for (const display of [budget.display, { detail: 'lines', quantities: false }, { detail: 'groups', quantities: true }, { detail: 'total', quantities: true }] as const) {
    const doc = budgetDocument(db, { ...budget, display });
    const amounts = doc.body.kind === 'table' ? doc.body.columns.length - 1 : -1;
    const problems = [
      budget.kind === 'Change Order'
        ? [
            !near(row(doc, 'Previously approved')?.amount ?? NaN, approvedBefore(db, budget)) && `previously approved ${row(doc, 'Previously approved')?.amount} ≠ ${approvedBefore(db, budget)}`,
            !near(row(doc, 'This change order')?.amount ?? NaN, price) && `this change order ${row(doc, 'This change order')?.amount} ≠ ${price}`,
            !near(grand(doc)?.amount ?? NaN, approvedBefore(db, budget) + price) && `new approved total ${grand(doc)?.amount}`,
          ]
        : [!near(grand(doc)?.amount ?? NaN, price) && `total ${grand(doc)?.amount} ≠ ${price}`],
      doc.body.kind === 'table' && !near(column(doc, amounts), price) && `lines add to ${column(doc, amounts)}, not ${price}`,
    ].flat().filter(Boolean);
    check(`${doc.name} (${display?.detail ?? 'default'}${display?.quantities === false ? ', no quantities' : ''}): document totals match the budget's rules`, !problems.length, problems.join('; '));
  }
}

// A bid request asks subs for prices: it lists every item to price and shows none of ours.
const bidsDb = db as BidsDb;
check('the sample data has bid packages with items', bidsDb.bidPackages.some((p) => p.items.length));
for (const pkg of bidsDb.bidPackages) {
  const doc = bidPackageDocument(bidsDb, pkg);
  const lines = doc.body?.kind === 'table' ? doc.body.sections.flat().filter((r) => r.kind === 'line') : [];
  const problems = [
    lines.length !== pkg.items.length && `${lines.length} lines for ${pkg.items.length} items`,
    lines.some((r, i) => r.cells[0] !== pkg.items[i].description) && 'an item is missing or out of order',
    (doc.totals.length || (doc.body?.kind === 'table' && doc.body.columns.some((c) => c.type === 'money'))) && 'shows amounts',
    doc.files?.length !== pkg.attachments.length && 'files differ',
  ].filter(Boolean);
  check(`${doc.name}: document lists every item to price and no amounts`, !problems.length, problems.join('; '));
}
{
  const withItems = bidsDb.bidPackages.find((p) => p.items.length > 0)!;
  const cases: [string, { quantities: boolean; unit: boolean } | undefined, string[]][] = [
    ['default', undefined, ['Item', 'Qty', 'Unit', 'Your price']],
    ['hide qty', { quantities: false, unit: true }, ['Item', 'Unit', 'Your price']],
    ['hide unit', { quantities: true, unit: false }, ['Item', 'Qty', 'Your price']],
    ['hide qty & unit', { quantities: false, unit: false }, ['Item', 'Your price']],
  ];
  for (const [label, display, expectedCols] of cases) {
    const d = bidPackageDocument(bidsDb, { ...withItems, display });
    const tbl = d.body?.kind === 'table' ? d.body : undefined;
    const cols = tbl?.columns.map((c) => c.label) ?? [];
    const lines = tbl?.sections.flat().filter((r) => r.kind === 'line') ?? [];
    const ok =
      JSON.stringify(cols) === JSON.stringify(expectedCols) &&
      lines.length === withItems.items.length &&
      lines.every((r) => r.cells.length === expectedCols.length && r.cells[0] !== undefined && r.cells[r.cells.length - 1] === null);
    check(`bid package document (${label}): columns [${expectedCols.join(', ')}] and matching cell counts`, ok, `got [${cols.join(', ')}]`);
  }
}

// Every kind of document is registered (documents/v1), and the lists show each document once,
// with the status and amount its own rules give.
const kinds = documentKinds(PLUGIN_BASES);
check('the kinds are proposal, change order, invoice, bill and bid package', JSON.stringify(kinds.map((k) => k.id).sort()) === JSON.stringify(['bid-package', 'bill', 'change-order', 'invoice', 'proposal']));
const refs = documentRefs(db, kinds);
/** Each record of a kind is listed once, with the status and amount its rules give. */
function listedOnce<R extends { id: string }>(kind: string, records: R[], rules: (r: R) => { status: string; amount?: number }) {
  const mine = refs.filter((r) => r.kind === kind);
  const problems = [
    mine.length !== records.length && `${mine.length} refs for ${records.length} records`,
    ...records.map((rec) => {
      const found = mine.filter((r) => r.id === rec.id);
      if (found.length !== 1) return `${rec.id} listed ${found.length} times`;
      const [got, want] = [found[0], rules(rec)];
      if (got.status !== want.status) return `${got.name} status ${got.status} ≠ ${want.status}`;
      if (want.amount === undefined ? got.amount !== undefined : !near(got.amount ?? NaN, want.amount)) return `${got.name} amount ${got.amount} ≠ ${want.amount}`;
      return '';
    }),
  ].filter(Boolean);
  check(`every ${kind} appears once in documentRefs, with the status and amount its rules give (${records.length})`, records.length > 0 && !problems.length, problems.join('; '));
}
const budgetRules = (b: (typeof db.budgets)[number]) => ({ status: b.status, amount: moneyRule(b).totals(db.budgetLines.filter((l) => l.budgetId === b.id)).price });
listedOnce('proposal', db.budgets.filter((b) => b.kind === 'Proposal'), budgetRules);
listedOnce('change-order', db.budgets.filter((b) => b.kind === 'Change Order'), budgetRules);
listedOnce('invoice', db.invoices, (i) => ({ status: invoiceStage(db, i), amount: invoiceTotals(db, i).amount }));
listedOnce('bill', db.bills, (b) => ({ status: billStage(db, b), amount: billAmount(b) }));
listedOnce('bid-package', bidsDb.bidPackages, (p) => ({ status: p.status }));
check('a proposal\'s status colour is the one its own screens use', refs.filter((r) => r.kind === 'proposal').every((r) => r.color === BUDGET_STATUS_COLOR[r.status as keyof typeof BUDGET_STATUS_COLOR]));
check('documentRefs lists newest first', refs.every((r, i) => i === 0 || refs[i - 1].date >= r.date));
const job = db.invoices[0].jobId;
check('documentRefs filters by kind and job', documentRefs(db, kinds, { kind: 'invoice', jobId: job }).length === db.invoices.filter((i) => i.jobId === job).length);
const vendor = db.bills[0].vendorId;
check('documentRefs filters by party', documentRefs(db, kinds, { partyId: vendor }).every((r) => r.partyId === vendor) && documentRefs(db, kinds, { partyId: vendor }).some((r) => r.kind === 'bill'));
const misbuilt = kinds.flatMap((k) => refs.filter((r) => r.kind === k.id).map((r) => findDocument(db, kinds, k.id, r.id)!).filter((f) => f.kind.build(db, f.record).kind !== k.id).map((f) => `${f.kind.id} ${f.record.id}`));
check('each kind\'s builder sets its kind id on the document', !misbuilt.length, misbuilt.join(', '));

const bidsOff = documentKinds(PLUGIN_BASES.filter(p => p.id !== 'buildtrack.bids'));
check('with Bids off, no ref has kind bid-package', !documentRefs(db, bidsOff).some((r) => r.kind === 'bid-package') && !bidsOff.some((k) => k.id === 'bid-package'));

const proposal = db.budgets.find((b) => b.kind === 'Proposal')!;
check('findDocument finds a proposal by number', findDocument(db, kinds, 'proposal', proposal.number)?.record === proposal);
check('findDocument finds a proposal by id', findDocument(db, kinds, 'proposal', proposal.id)?.record === proposal);
const co = db.budgets.find((b) => b.kind === 'Change Order')!;
check('findDocument keeps to its kind: a change order is not a proposal', !findDocument(db, kinds, 'proposal', co.id) && findDocument(db, kinds, 'change-order', co.id)?.record === co);

// Download PDF (src/plugins/documents/DownloadPdf.tsx) finds a page's document by its list and id.
const unmatched = refs.filter((r) => documentOf(db, kinds, r.collection, r.id)?.kind.id !== r.kind).map((r) => `${r.kind} ${r.id}`);
check('documentOf finds every document from its list and id, as its own kind', !unmatched.length, unmatched.join(', '));
check('documentOf finds nothing for a record that is no document, or whose plugin is off', !documentOf(db, kinds, 'jobs', db.jobs[0].id) && !documentOf(db, kinds, 'invoices', 'no-such') && !documentOf(db, bidsOff, 'bidPackages', refs.find((r) => r.kind === 'bid-package')!.id));
const menus = kinds.map((k) => `${k.id}: ${pdfChoices(k).map((c) => c.label).join(', ')}`);
check(`Download PDF's menu offers "<Kind> only" for each registered kind (${menus.join('; ')})`, kinds.length === 5 && kinds.every((k) => pdfChoices(k).some((c) => c.label === `${k.label} only`)));
{
  const withLayouts = kinds.map((k) => `${k.id}: ${pdfChoices(k, layoutsFor(undefined, k.id)).map((c) => c.label).join(', ')}`);
  const proposal = kinds.find((k) => k.id === 'proposal')!;
  const choices = pdfChoices(proposal, layoutsFor(undefined, 'proposal'));
  check(`and under it one entry per layout for the kind, Standard's when no templates are active (${withLayouts.join('; ')})`, choices[0].label === 'Proposal only' && !choices[0].layout && choices[1]?.label === 'Proposal + contract' && choices[1].layout === 'proposal-contract' && pdfChoices(kinds.find((k) => k.id === 'invoice')!, layoutsFor(undefined, 'invoice')).length === 1);
}

// ── Data sources and merge fields (sources/v1, src/core/documents/data.ts and merge.ts) ─────────
/** Where `value` doesn't hold exactly the fields `schema` describes, each one a string, list or group. */
function unlike(schema: FieldSchema, value: unknown, at = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${at || 'the output'} is not a group of fields`];
  const v = value as Record<string, unknown>;
  return [
    ...Object.keys(v).filter((k) => !(k in schema)).map((k) => `${at}${k} is not in its fields`),
    ...Object.entries(schema).flatMap(([k, f]) => {
      const x = v[k];
      if (f.type === 'text') return typeof x === 'string' ? [] : [`${at}${k} is ${typeof x}, not text`];
      if (f.type === 'group') return unlike(f.fields, x, `${at}${k}.`);
      return Array.isArray(x) ? x.flatMap((row, i) => unlike(f.fields, row, `${at}${k}[${i}].`)) : [`${at}${k} is not a list`];
    }),
  ];
}

const sources = dataSources(PLUGIN_BASES);
const source = (id: string) => sources.find((s) => s.id === id)!;
check('the sources are signatures, scope by area, allowances, payment schedule, agreement price, contract and billing summaries, job summary and schedule milestones', JSON.stringify(sources.map((s) => s.id).sort()) === JSON.stringify(['agreement_price', 'allowances', 'billing_summary', 'contract_summary', 'job_summary', 'payment_schedule', 'schedule_milestones', 'scope_by_area', 'signatures']));
{
  // agreement_price: what signing a proposal or change order agrees to, the figures its own document prints
  const wrong: string[] = [];
  let changeOrders = 0;
  for (const b of db.budgets) {
    const ref = documentRefs(db, kinds, { jobId: b.jobId }).find((r) => r.collection === 'budgets' && r.id === b.id)!;
    const out = source('agreement_price').build(db, dataAt(db, kinds, b.jobId, ref)) as { amount: string; previously_approved: string; total: string; earlier: unknown[] } | undefined;
    const totals = budgetDocument(db, b).totals;
    const grand = money(totals.find((t) => t.grand)!.amount, true);
    if (b.kind === 'Change Order') changeOrders++;
    const before = totals.find((t) => t.label === 'Previously approved');
    if (!out || out.total !== grand || (before ? out.previously_approved !== money(before.amount, true) : out.previously_approved !== '' || out.earlier.length)) wrong.push(`${b.id}: ${JSON.stringify(out)} against ${grand}`);
  }
  check(`agreement_price equals what each proposal and change order prints as its total and previously approved (${db.budgets.length} budgets, ${changeOrders} change orders), approved or not`, changeOrders > 0 && !wrong.length, wrong.slice(0, 3).join(' | '));
  check('agreement_price needs a proposal or change order', source('agreement_price').build(db, dataAt(db, kinds, db.jobs[0].id)) === undefined);
}
check('source ids are unique, lowercase words joined by underscores', new Set(sources.map((s) => s.id)).size === sources.length && sources.every((s) => /^[a-z]+(_[a-z]+)*$/.test(s.id)));

/** Every place a page can be drawn on the sample data: each job alone, and with each of its documents. */
const places: DataAt[] = db.jobs.flatMap((j) => [dataAt(db, kinds, j.id), ...documentRefs(db, kinds, { jobId: j.id }).map((r) => dataAt(db, kinds, j.id, r))]);
const misshapen = places.flatMap((at) => [
  ...sources.flatMap((s) => {
    const out = s.build(db, at);
    return out === undefined ? [] : unlike(s.fields, out).map((p) => `${s.id} on ${at.jobId} ${at.document?.ref.name ?? ''}: ${p}`);
  }),
  ...unlike(MERGE_FIELDS, mergeFields(db, at)).map((p) => `merge fields on ${at.jobId}: ${p}`),
]);
check(`every source's output and the merge fields match their own fields (${places.length} places)`, !misshapen.length, misshapen.slice(0, 5).join('; '));

const wrongContract = db.jobs.filter((j) => source('contract_summary').build(db, dataAt(db, kinds, j.id))?.total !== money(jobBilling(db, j.id).contract, true)).map((j) => j.name);
check(`contract_summary's total is the contract invoices bill against (jobBilling) on every sample job (${db.jobs.length})`, !wrongContract.length, wrongContract.join(', '));
const approvedCounts = db.jobs.every((j) => {
  const out = source('contract_summary').build(db, dataAt(db, kinds, j.id))!;
  return out.proposals.length + out.change_orders.length === jobRollup(db, j.id).approvedCount;
});
check('contract_summary lists each approved proposal and change order once', approvedCounts);

const wrongBilling = db.jobs.flatMap((j) => {
  const b = jobBilling(db, j.id);
  const out = source('billing_summary').build(db, dataAt(db, kinds, j.id))!;
  const want = { contract: b.contract, billed: b.billed, paid: b.received, owed: b.outstanding, overdue: b.overdue, left_to_bill: b.left };
  return Object.entries(want).filter(([k, n]) => out[k as keyof typeof out] !== money(n, true)).map(([k]) => `${j.name} ${k} ${out[k as keyof typeof out]} ≠ ${money(want[k as keyof typeof want], true)}`);
});
check(`billing_summary equals jobBilling on every sample job (${db.jobs.length})`, !wrongBilling.length, wrongBilling.join('; '));

const scopeProblems = db.budgets.flatMap((b) => {
  const ref = documentRefs(db, kinds, { jobId: b.jobId }).find((r) => r.id === b.id)!;
  const out = source('scope_by_area').build(db, dataAt(db, kinds, b.jobId, ref));
  if (!out) return [`${b.number}: nothing`];
  const lines = db.budgetLines.filter((l) => l.budgetId === b.id);
  const items = out.areas.reduce((n, a) => n + a.items.length, 0);
  return [
    JSON.stringify(out).includes('$') && `${b.number}: shows an amount`,
    unlike(source('scope_by_area').fields, out).length > 0 && `${b.number}: has fields beyond its own (which hold no money)`,
    items !== lines.length && `${b.number}: ${items} items for ${lines.length} lines`,
  ].filter(Boolean);
});
check(`scope_by_area contains no cost, markup or price, and every line (${db.budgets.length} budgets)`, !scopeProblems.length, scopeProblems.join('; '));
const anInvoice = documentRefs(db, kinds, { kind: 'invoice' })[0];
check('scope_by_area has nothing for an invoice, or without a document', !source('scope_by_area').build(db, dataAt(db, kinds, anInvoice.jobId, anInvoice)) && !source('scope_by_area').build(db, dataAt(db, kinds, anInvoice.jobId)));

// Allowances: each allowance line with the price its document prints, never our cost, markup,
// vendor or cost code, and a total that is the sum of the printed prices.
const cents = (s: string) => Math.round(Number(s.replace(/[$,]/g, '')) * 100);
/** What the allowances source says about each budget's allowances that it shouldn't, on `d`. */
function allowanceProblems(d: Db) {
  return d.budgets.flatMap((b) => {
    const ref = documentRefs(d, kinds, { jobId: b.jobId }).find((r) => r.id === b.id)!;
    const out = source('allowances').build(d, dataAt(d, kinds, b.jobId, ref));
    if (!out) return [`${b.number}: nothing`];
    const lines = d.budgetLines.filter((l) => l.budgetId === b.id);
    const marked = lines.filter((l) => l.allowance);
    // the price each line has on the customer's document, every line priced
    const doc = budgetDocument(d, { ...b, display: { detail: 'lines', quantities: false } });
    const printed = new Map(doc.body.kind === 'table' ? doc.body.sections.flat().flatMap((r) => (r.kind === 'line' ? [[r.cells[0], money(Number(r.cells[1]), true)] as const] : [])) : []);
    const text = JSON.stringify(out);
    const hidden = marked.flatMap((l) => {
      const code = d.costCodes.find((c) => c.id === l.costCodeId);
      return [
        l.markup !== 0 && money(moneyRule(b).lineCost(l), true),
        l.markup !== 0 && money(l.unitCost, true),
        l.markup !== 0 && `${l.markup}%`,
        d.accounts.find((a) => a.id === l.vendorId)?.name,
        l.costCodeId,
        code && `${code.number} ${code.name}`,
      ].filter((v): v is string => !!v && text.includes(v));
    });
    return [
      out.items.length !== marked.length && `${b.number}: ${out.items.length} items for ${marked.length} allowance lines`,
      out.items.some((item) => !marked.some((l) => l.name === item.name && l.group === item.area)) && `${b.number}: lists a line that is not an allowance`,
      out.items.some((item) => item.amount !== printed.get(item.name)) && `${b.number}: an amount differs from its document (${out.items.map((i) => `${i.amount} vs ${printed.get(i.name)}`).join(', ')})`,
      cents(out.total) !== out.items.reduce((n, i) => n + cents(i.amount), 0) && `${b.number}: total ${out.total} is not the sum of its items`,
      hidden.length > 0 && `${b.number}: shows ${hidden.join(', ')}`,
    ].filter(Boolean);
  });
}
const sampleAllowances = db.budgetLines.filter((l) => l.allowance);
check(`the sample data has two allowance lines, on proposals with other lines (${sampleAllowances.map((l) => l.name).join(', ')})`, sampleAllowances.length === 2 && sampleAllowances.every((a) => db.budgetLines.some((l) => l.budgetId === a.budgetId && !l.allowance)));
const sampleProblems = allowanceProblems(db);
check(`allowances lists exactly each budget's allowance lines with the price its document prints, no cost, markup, vendor or cost code, and their total (${db.budgets.length} budgets)`, !sampleProblems.length, sampleProblems.join('; '));
const tile = source('allowances').build(db, dataAt(db, kinds, 'j12', documentRefs(db, kinds, { jobId: 'j12', kind: 'proposal' })[0]))!;
check(`Proposal 12-1's allowances are its tile material at its price (${JSON.stringify(tile)})`, JSON.stringify(tile) === JSON.stringify({ document: 'Proposal 12-1', items: [{ area: 'Tile', name: 'Tile material allowance', description: '', amount: '$7,728.00' }], total: '$7,728.00' }));
check('allowances has nothing for an invoice, or without a document', !source('allowances').build(db, dataAt(db, kinds, anInvoice.jobId, anInvoice)) && !source('allowances').build(db, dataAt(db, kinds, anInvoice.jobId)));
for (const file of readdirSync('scripts/fixtures').filter((f) => /^db-.*\.json$/.test(f) && !JSON.parse(readFileSync(`scripts/fixtures/${f}`, 'utf8')).budgetLines.some((l: BudgetLine) => 'allowance' in l))) {
  const old = readyDb(JSON.parse(readFileSync(`scripts/fixtures/${file}`, 'utf8'))) as unknown as Db;
  const listed = old.budgets.reduce((n, b) => n + (source('allowances').build(old, dataAt(old, kinds, b.jobId, documentRefs(old, kinds, { jobId: b.jobId }).find((r) => r.id === b.id)))?.items.length ?? 0), 0);
  check(`lines saved before allowances (${file}, ${old.budgetLines.length} lines) are not allowances: ${listed} listed, total $0.00 on every budget`, listed === 0 && !allowanceProblems(old).length);
}

// Payment schedule: each payment with the amount the schedule rule gives it, adding up to exactly
// the total the proposal prints, never a line's cost, markup, vendor or cost code; nothing otherwise.
/** What the payment_schedule source says on `d` that it shouldn't, and how many schedules it listed. */
function scheduleProblems(d: Db) {
  let listed = 0;
  const problems = d.budgets.flatMap((b) => {
    const ref = documentRefs(d, kinds, { jobId: b.jobId }).find((r) => r.id === b.id)!;
    const out = source('payment_schedule').build(d, dataAt(d, kinds, b.jobId, ref));
    const steps = b.paymentSchedule ?? [];
    if (b.kind !== 'Proposal' || !steps.length) return out ? [`${b.number}: lists a schedule it doesn't have`] : [];
    if (!out) return [`${b.number}: nothing for its ${steps.length} payments`];
    listed++;
    const printedTotal = money(grand(budgetDocument(d, b))!.amount, true);
    const text = JSON.stringify(out);
    const hidden = d.budgetLines.filter((l) => l.budgetId === b.id).flatMap((l) => {
      const code = d.costCodes.find((c) => c.id === l.costCodeId);
      return [money(moneyRule(b).lineCost(l), true), money(l.unitCost, true), d.accounts.find((a) => a.id === l.vendorId)?.name, l.costCodeId, code && `${code.number} ${code.name}`].filter((v): v is string => !!v && text.includes(v));
    });
    return [
      out.total !== printedTotal && `${b.number}: total ${out.total}, but the proposal prints ${printedTotal}`,
      cents(out.total) !== out.payments.reduce((n, p) => n + cents(p.amount), 0) && `${b.number}: payments ${out.payments.map((p) => p.amount).join(' + ')} are not ${out.total}`,
      out.payments.length !== steps.length && `${b.number}: ${out.payments.length} payments for ${steps.length} steps`,
      out.payments.some((p, i) => p.label !== steps[i].label || p.when !== steps[i].when) && `${b.number}: payments out of order`,
      hidden.length > 0 && `${b.number}: shows ${hidden.join(', ')}`,
    ].filter(Boolean);
  });
  return { problems, listed };
}
{
  const { problems, listed } = scheduleProblems(db);
  check(`payment_schedule's payments add up to exactly the total each sample proposal prints, in order, with no cost, vendor or cost code (${listed} schedules)`, !problems.length && listed === 3, problems.join('; '));
  const lincoln = source('payment_schedule').build(db, dataAt(db, kinds, 'j12', documentRefs(db, kinds, { jobId: 'j12', kind: 'proposal' })[0]))!;
  check(`Proposal 12-1's schedule is 10%, 40%, 40% and 10% of its total (${lincoln.payments.map((p) => `${p.percent} ${p.amount}`).join(', ')}; ${lincoln.total})`, lincoln.payments.map((p) => p.percent).join() === '10%,40%,40%,10%' && lincoln.payments[0].when === 'At signing');
  const oak = source('payment_schedule').build(db, dataAt(db, kinds, 'j6', documentRefs(db, kinds, { jobId: 'j6', kind: 'proposal' })[0]))!;
  check(`Proposal 6-1's fixed deposit has no percent and the balance takes the rest (${oak.payments.map((p) => `${p.label} ${p.percent || '-'} ${p.amount}`).join(', ')})`, oak.payments[0].amount === '$5,000.00' && oak.payments[0].percent === '' && oak.payments[2].percent === '');
  const co = documentRefs(db, kinds, { kind: 'change-order' })[0];
  check('payment_schedule has nothing for a change order, an invoice, or without a document', !source('payment_schedule').build(db, dataAt(db, kinds, co.jobId, co)) && !source('payment_schedule').build(db, dataAt(db, kinds, anInvoice.jobId, anInvoice)) && !source('payment_schedule').build(db, dataAt(db, kinds, 'j12')));
  const short = setPaymentSchedule(db, 'bud-j2', [{ id: 'x', label: 'Deposit', when: 'At signing', percent: 10 }]);
  check("payment_schedule has nothing while a draft's payments don't add up yet", !source('payment_schedule').build(short, dataAt(short, kinds, 'j2', documentRefs(short, kinds, { jobId: 'j2' }).find((r) => r.id === 'bud-j2'))));
}
for (const file of readdirSync('scripts/fixtures').filter((f) => /^db-.*\.json$/.test(f) && !JSON.parse(readFileSync(`scripts/fixtures/${f}`, 'utf8')).budgets.some((b: object) => 'paymentSchedule' in b))) {
  const old = readyDb(JSON.parse(readFileSync(`scripts/fixtures/${file}`, 'utf8')));
  const { problems, listed } = scheduleProblems(old);
  check(`budgets saved before payment schedules (${file}, ${old.budgets.length} budgets) have none: ${listed} listed`, listed === 0 && !problems.length, problems.join('; '));
}

const signatureProblems = places.filter((at) => at.document).filter((at) => {
  const out = source('signatures').build(db, at)!;
  const want = at.document!.model.agreementSignatures ?? at.document!.model.signatures ?? [];
  return out.lines.length !== want.length || out.lines.some((l, i) => l.caption !== want[i].caption);
});
check('signatures are the document\'s own signature lines, and need a document', !signatureProblems.length && !source('signatures').build(db, dataAt(db, kinds, db.jobs[0].id)));

const scheduleOff = dataSources(activeOf(PLUGIN_BASES, normalizeChoices({ off: ['buildtrack.schedule'], roles: {} })));
check('with Schedule off, schedule_milestones is not offered; the rest are', !scheduleOff.some((s) => s.id === 'schedule_milestones') && scheduleOff.length === sources.length - 1);
const milestones = source('schedule_milestones').build(db, dataAt(db, kinds, 'j12'))!;
check('schedule_milestones lists the job\'s entries earliest first, with dates and progress', milestones.entries.length === (db as unknown as { scheduleEntries: { jobId: string }[] }).scheduleEntries.filter((e) => e.jobId === 'j12').length && milestones.entries[0].start === 'October 12, 2026' && milestones.entries[0].progress === '100%');

const harper = mergeFields(db, dataAt(db, kinds, 'j12'));
check('job.about is the job\'s About', harper.job.about === db.abouts.find((a) => a.id === 'jobs:j12')?.body && harper.job.about.length > 0);
const noAbout = db.jobs.find((j) => !db.abouts.some((a) => a.id === `jobs:${j.id}`))!;
check('job.about is empty when the job has no About', mergeFields(db, dataAt(db, kinds, noAbout.id)).job.about === '');
check('the customer is the account linked as Customer, and with no document the party is too', harper.customer.name === 'Harper Household' && harper.party.name === 'Harper Household' && harper.document.name === '');
const aBill = documentRefs(db, kinds, { kind: 'bill' })[0];
const billFields = mergeFields(db, dataAt(db, kinds, aBill.jobId, aBill));
check('with a bill, the party is its vendor and the document fields are the bill\'s', billFields.party.name === db.accounts.find((a) => a.id === aBill.partyId)?.name && billFields.document.name === aBill.name && billFields.document.amount === money(aBill.amount!, true));
check('a party named for the copy wins', mergeFields(db, dataAt(db, kinds, aBill.jobId, aBill, 'c1')).party.name === 'Harper Household');
check('job_summary names the job and its customer', source('job_summary').build(db, dataAt(db, kinds, 'j12'))?.customer === 'Harper Household');

// Awkward cases through the real rules: a job with one budget, made, sent and (unless not) approved.
function jobWith(lines: Partial<BudgetLine>[], opts: { display?: BudgetDisplay; approve?: boolean } = {}) {
  const job = buildJob({ name: `Test job ${Math.random()}`, address: '1 Test St' });
  let d = createBudget(putJob(seed(), job), job.id, 'Proposal', 'c1', 'b-test');
  d = editBudget(d, 'b-test', () => ({
    budget: opts.display && { display: opts.display },
    lines: lines.map((l, i) => ({ id: `bl-test-${i}`, budgetId: 'b-test', group: 'Work', costCodeId: d.costCodes[0].id, name: 'Item', description: '', costType: 'Labor', quantity: 1, unit: 'ea', unitCost: 100, markup: 0, vendorId: '', ...l })),
  }));
  d = setBudgetStatus(d, 'b-test', 'Sent');
  if (opts.approve !== false) d = approveBudget(d, 'b-test', { signedBy: 'Pat', date: '2026-11-02' });
  const ref = documentRefs(d, kinds, { jobId: job.id })[0];
  return { d, job, at: dataAt(d, kinds, job.id, ref) };
}
{
  const { d, job } = jobWith([{ unitCost: 17.15, markup: 10 }]);
  const at = dataAt(d, kinds, job.id);
  const total = source('contract_summary').build(d, at)!.total, contract = source('billing_summary').build(d, at)!.contract;
  check(`a contract of $17.15 at 10% markup is one figure in contract_summary and billing_summary (${total}, ${contract})`, total === contract && total === money(jobBilling(d, job.id).contract, true));
}
{
  const { d, at } = jobWith([{ unitCost: 0.3 }, { unitCost: -0.1 }, { unitCost: -0.2 }]);
  const printed = JSON.stringify([mergeFields(d, at), ...sources.map((s) => s.build(d, at)), ...sources.map((s) => s.build(d, { jobId: at.jobId }))]);
  check('lines that sum to zero print $0.00, never -$0.00', !printed.includes('-$0.00') && printed.includes('$0.00'));
}
{
  // the document lists Cabinets then Fixtures, though the Fixtures allowance comes first among the lines
  const { d, at } = jobWith([{ group: 'Cabinets', name: 'Boxes' }, { group: 'Fixtures', name: 'Faucets', allowance: true, unitCost: 900, markup: 10 }, { group: 'Cabinets', name: 'Hardware', allowance: true, unitCost: 450.5, markup: 20 }, { group: 'Fixtures', name: 'Toilet', allowance: false }]);
  const out = source('allowances').build(d, at)!;
  check(`allowances follow the document's order and leave out unmarked lines (${out.items.map((i) => `${i.area}: ${i.name} ${i.amount}`).join(', ')}; total ${out.total})`, JSON.stringify(out.items.map((i) => [i.area, i.name, i.amount])) === JSON.stringify([['Cabinets', 'Hardware', '$540.60'], ['Fixtures', 'Faucets', '$990.00']]) && out.total === '$1,530.60' && !allowanceProblems(d).length);
}
for (const display of [{ detail: 'lines', quantities: true }, { detail: 'lines', quantities: false }, { detail: 'groups', quantities: true }, { detail: 'groups', quantities: false }, { detail: 'total', quantities: true }, { detail: 'total', quantities: false }] as BudgetDisplay[]) {
  const { d, at } = jobWith([{ name: 'Tile', quantity: 42, unit: 'sqft', unitCost: 12 }], { display, approve: false });
  const doc = budgetDocument(d, d.budgets.find((b) => b.id === 'b-test')!);
  const docShows = JSON.stringify(doc.body).includes('42 sqft');
  const quantity = source('scope_by_area').build(d, at)!.areas[0].items[0].quantity;
  check(`scope_by_area shows a quantity exactly when the document does (${display.detail}, quantities ${display.quantities ? 'on' : 'off'}: document ${docShows ? 'shows' : 'hides'} it, source "${quantity}")`, (quantity === '42 sqft') === docShows);
}
{
  const job = buildJob({ name: 'Dangling customer', address: '2 Test St' });
  let d = putJobLink(putJob(db, job), { jobId: job.id, partyId: 'gone', role: 'Customer' });
  d = putJobLink(d, { jobId: job.id, partyId: 'p1', role: 'Customer' });
  const person = d.people.find((p) => p.id === 'p1')!;
  const name = `${person.firstName} ${person.lastName}`.trim();
  const at = dataAt(d, kinds, job.id);
  check(`a Customer link to someone deleted is skipped: the customer is ${name}`, mergeFields(d, at).customer.name === name && source('job_summary').build(d, at)?.customer === name);
}
check('the merge fields say customer is the job\'s customer and party is who the document is addressed to', /job's customer/i.test(MERGE_FIELDS.customer.about) && /addressed to/i.test(MERGE_FIELDS.party.about));

// Perf: every source and the merge fields for one job, warm. Fails over 5 ms.
const timings = db.jobs.map((j) => {
  const ref = documentRefs(db, kinds, { jobId: j.id, kind: 'proposal' })[0];
  const run = () => {
    const at = dataAt(db, kinds, j.id, ref);
    mergeFields(db, at);
    for (const s of sources) s.build(db, at);
  };
  run();
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) run();
  return (performance.now() - t0) / 20;
}).sort((a, b) => a - b);
const slowest = timings[timings.length - 1];
check(`every source for one job takes at most 5 ms (median ${timings[timings.length >> 1].toFixed(3)} ms, slowest ${slowest.toFixed(3)} ms over ${timings.length} jobs)`, slowest <= 5);

if (failed) {
  console.log(`\n${failed} document check(s) failed`);
  process.exit(1);
}
