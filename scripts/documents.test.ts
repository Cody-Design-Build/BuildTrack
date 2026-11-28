// Every document says what core's rules say: for each sample record, the totals its document
// builder (src/core/documents/) puts on the page equal the rule's own figures.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { seed } from '../src/seed';
import { billAmount, billMoney, billPayments } from '../src/core/money-out/bills';
import { invoiceMoney, invoicePayments, invoiceTotals } from '../src/core/money-in/invoices';
import { approvedBefore, totals } from '../src/core/money-in/budgets';
import { billDocument } from '../src/core/documents/bill';
import { invoiceDocument } from '../src/core/documents/invoice';
import { budgetDocument } from '../src/core/documents/budget';
import { bidPackageDocument } from '../src/plugins/bids/document';
import type { BidsDb } from '../src/plugins/bids/types';
import type { DocumentModel } from '../src/core/documents/model';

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

const db = seed();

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
  const price = totals(lines).price;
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

if (failed) {
  console.log(`\n${failed} document check(s) failed`);
  process.exit(1);
}
