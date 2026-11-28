// Every document says what core's rules say: for each sample record, the totals its document
// builder (src/core/documents/) puts on the page equal the rule's own figures.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { seed } from '../src/seed';
import { billAmount, billMoney, billPayments } from '../src/core/money-out/bills';
import { billDocument } from '../src/core/documents/bill';
import type { DocumentModel } from '../src/core/documents/model';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
const row = (doc: DocumentModel, label: string) => doc.totals.find((t) => t.label === label);
const grand = (doc: DocumentModel) => doc.totals.find((t) => t.grand);

const db = seed();

check('the sample data has bills', db.bills.length > 0);
for (const bill of db.bills) {
  const doc = billDocument(db, bill);
  const m = billMoney(db, bill);
  const paid = doc.totals.filter((t) => t.payment).reduce((s, t) => s + t.amount, 0);
  const owed = billPayments(db, bill.id).length || bill.status === 'Paid' ? Math.abs(m.balance) : billAmount(bill);
  const lines = doc.table.sections.flat().reduce((s, l) => s + Number(l.cells[2]), 0);
  const problems = [
    !near(row(doc, 'Bill total')?.amount ?? NaN, billAmount(bill)) && `total ${row(doc, 'Bill total')?.amount} ≠ billAmount ${billAmount(bill)}`,
    !near(lines, billAmount(bill)) && `lines add to ${lines}`,
    !near(paid, m.paid) && `payments ${paid} ≠ paid ${m.paid}`,
    !near(grand(doc)?.amount ?? NaN, owed) && `bottom line ${grand(doc)?.amount} ≠ ${owed}`,
  ].filter(Boolean);
  check(`${doc.name}: document totals match the bill's rules`, !problems.length, problems.join('; '));
}

if (failed) {
  console.log(`\n${failed} document check(s) failed`);
  process.exit(1);
}
