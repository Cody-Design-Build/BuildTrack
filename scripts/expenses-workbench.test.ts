// Pure domain tests for PR 2: Expenses Workbench, Bill-Payment Duplicate Guard,
// Uncoded Clearing Tank, and Unified Transactions Cash Ledger.
// Run with `node scripts/agent-test.mjs scripts/expenses-workbench.test.ts`.
import type { Db } from '../src/data';
import { seed } from '../src/seed';
import { addDays, round2 } from '../src/model';
import { billLabel } from '../src/core/money-out/bills';
import {
  buildTransactionsLedger,
  transactionsToCsv,
} from '../src/core/transactions';
import expensesBase from '../src/plugins/expenses/base';
import {
  createExpense,
  updateExpense,
  validateExpense,
} from '../src/plugins/expenses/expenses';
import {
  expensesToCsv,
  isUncodedExpense,
  splitExpense,
  suggestVendorCostCode,
  uncodedSummary,
} from '../src/plugins/expenses/workbench';
import {
  buildImportedExpenses,
  parseCsv,
  planExpenseCsvImport,
} from '../src/plugins/expenses/csv-import';

let failed = 0;
function check(what: string, ok: unknown, detail = '') {
  const pass = Boolean(ok);
  if (!pass) failed++;
  console.log(`${pass ? '✓' : '✗'} ${what}${pass || !detail ? '' : `: ${detail}`}`);
}

function throws(what: string, fn: () => unknown, pattern?: RegExp) {
  try {
    fn();
    failed++;
    console.log(`✗ ${what}: expected an Error to be thrown`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const ok = !pattern || pattern.test(msg);
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${what}${ok ? '' : `: unexpected error "${msg}"`}`);
  }
}

const seedDb = () => seed() as Db;

// ── 1. suggestVendorCostCode (expenses, bills, trade fallback) ───────────────────────────────
{
  const base = seedDb();

  // Vendor with no expenses/bills but matching trade -> falls back to tradeCostCode
  const tradeOnlyDb: Db = {
    ...base,
    accounts: [
      ...base.accounts,
      {
        id: 'v-trade-only',
        name: 'Summit HVAC Pros',
        types: ['Subcontractor'],
        phone: '',
        email: '',
        address: '',
        notes: '',
        color: '#2563eb',
        trade: 'HVAC',
      },
      {
        id: 'v-no-hints',
        name: 'Mystery Supply Co',
        types: ['Supplier'],
        phone: '',
        email: '',
        address: '',
        notes: '',
        color: '#6b7280',
      },
    ],
  };
  check(
    'suggestVendorCostCode falls back to vendor trade when no history exists',
    suggestVendorCostCode(tradeOnlyDb, 'v-trade-only') === 'cc-hvac',
    suggestVendorCostCode(tradeOnlyDb, 'v-trade-only'),
  );
  check(
    'suggestVendorCostCode returns empty string when vendor has no history and no trade',
    suggestVendorCostCode(tradeOnlyDb, 'v-no-hints') === '' && suggestVendorCostCode(tradeOnlyDb, '') === '',
  );

  // History across expenses + bills: frequency wins over trade
  const historyDb: Db = {
    ...tradeOnlyDb,
    expenses: [
      ...tradeOnlyDb.expenses,
      { id: 'ex-s1', jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-11-01', amount: 100, vendorId: 'v-trade-only', description: 'Pipe' },
      { id: 'ex-s2', jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-11-05', amount: 200, vendorId: 'v-trade-only', description: 'Valves' },
      { id: 'ex-s3', jobId: 'j12', costCodeId: 'cc-electrical', date: '2026-11-10', amount: 150, vendorId: 'v-trade-only', description: 'Wire' },
    ],
  };
  check(
    'suggestVendorCostCode chooses most frequent cost code from prior expenses',
    suggestVendorCostCode(historyDb, 'v-trade-only') === 'cc-plumbing',
    suggestVendorCostCode(historyDb, 'v-trade-only'),
  );

  // Adding 2 bill lines coded to cc-electrical makes cc-electrical (3) beat cc-plumbing (2)
  const billHistoryDb: Db = {
    ...historyDb,
    bills: [
      ...historyDb.bills,
      {
        id: 'b-sug-1',
        jobId: 'j12',
        vendorId: 'v-trade-only',
        number: '12-99',
        vendorRef: 'INV-99',
        title: 'Electrical rough-in',
        status: 'Open',
        date: '2026-11-12',
        due: '2026-12-12',
        lines: [
          { id: 'bl-1', description: 'Panel', costCodeId: 'cc-electrical', amount: 800 },
          { id: 'bl-2', description: 'Breakers', costCodeId: 'cc-electrical', amount: 200 },
        ],
        notes: '',
        attachments: [],
        created: '2026-11-12T10:00:00',
        updated: '2026-11-12T10:00:00',
      },
    ],
  };
  check(
    'suggestVendorCostCode combines bill lines and expenses by frequency',
    suggestVendorCostCode(billHistoryDb, 'v-trade-only') === 'cc-electrical',
    suggestVendorCostCode(billHistoryDb, 'v-trade-only'),
  );
}

// ── 2. splitExpense (exact-penny match, mismatch rejection, <2 rows rejection) ───────────────
{
  const original = {
    id: 'exp-orig',
    jobId: 'j12',
    costCodeId: 'cc-framing',
    date: '2026-12-08',
    amount: 100.01,
    vendorId: 'v1',
    description: 'Lumber yard run',
  };

  const split = splitExpense(
    original,
    [
      { jobId: 'j12', costCodeId: 'cc-framing', amount: 50.0, description: 'Framing studs' },
      { jobId: 'j8', costCodeId: 'cc-tile', amount: '50.01', description: 'Backer board' },
    ],
    'exp',
    new Set(['exp-orig']),
  );

  check(
    'splitExpense splits odd-penny amount accurately across two jobs/codes',
    split.length === 2 &&
      split[0].amount === 50 &&
      split[1].amount === 50.01 &&
      round2(split[0].amount + split[1].amount) === 100.01,
    JSON.stringify(split),
  );
  check(
    'splitExpense preserves date and vendorId and generates unique IDs distinct from original',
    split.every((e) => e.date === '2026-12-08' && e.vendorId === 'v1' && e.id !== original.id) &&
      split[0].id !== split[1].id,
  );

  throws(
    'splitExpense rejects penny mismatch',
    () =>
      splitExpense(original, [
        { jobId: 'j12', costCodeId: 'cc-framing', amount: 50 },
        { jobId: 'j8', costCodeId: 'cc-tile', amount: 50 },
      ]),
    /must equal/i,
  );

  throws(
    'splitExpense rejects fewer than 2 rows',
    () => splitExpense(original, [{ jobId: 'j12', costCodeId: 'cc-framing', amount: 100.01 }]),
    /at least 2/i,
  );

  throws(
    'splitExpense rejects non-positive split part amounts',
    () =>
      splitExpense(original, [
        { jobId: 'j12', costCodeId: 'cc-framing', amount: 100.01 },
        { jobId: 'j8', costCodeId: 'cc-tile', amount: 0 },
      ]),
    /greater than \$0/i,
  );
}

// ── 3. Uncoded validation, uncodedSummary, costEntries guard, and RFC-4180 CSV export ────────
{
  const db = seedDb();

  check(
    'strict validateExpense still rejects missing jobId or costCodeId by default',
    validateExpense(db, { jobId: '', costCodeId: 'cc-plumbing', date: '2026-12-09', amount: 50 }) !== '' &&
      validateExpense(db, { jobId: 'j12', costCodeId: '', date: '2026-12-09', amount: 50 }) !== '',
  );

  check(
    'validateExpense with allowUncoded accepts blank jobId and costCodeId while rejecting bad IDs',
    validateExpense(db, { jobId: '', costCodeId: '', date: '2026-12-09', amount: 175 }, { allowUncoded: true }) === '' &&
      validateExpense(db, { jobId: 'no-such-job', costCodeId: '', date: '2026-12-09', amount: 175 }, { allowUncoded: true }).includes('No job'),
  );

  const created = createExpense(
    db,
    { jobId: '', costCodeId: '', date: '2026-12-09', amount: 175, description: 'Quick lumber pickup' },
    'exp-uncoded-1',
    { allowUncoded: true },
  );
  const createdPartial = createExpense(
    created.db,
    { jobId: 'j12', costCodeId: '', date: '2026-12-09', amount: 42.5, description: 'Fasteners, "box"' },
    'exp-uncoded-2',
    { allowUncoded: true },
  );

  check('isUncodedExpense flags missing job or cost code', isUncodedExpense(created.expense) && isUncodedExpense(createdPartial.expense));
  const summary = uncodedSummary(createdPartial.db.expenses);
  check(
    'uncodedSummary totals uncoded expenses accurately',
    summary.count === 2 && summary.total === 217.5,
    JSON.stringify(summary),
  );

  // costEntries must ignore uncoded jobId === '' rows even when jobId param is omitted
  const allEntriesBefore = expensesBase.costEntries!(db);
  const allEntriesAfterUncoded = expensesBase.costEntries!(created.db);
  const jobEntriesAfterUncoded = expensesBase.costEntries!(created.db, 'j12');
  check(
    'costEntries skips jobId === "" expenses when jobId is omitted and when jobId is given',
    allEntriesAfterUncoded.length === allEntriesBefore.length &&
      allEntriesAfterUncoded.every((c) => c.jobId !== '') &&
      jobEntriesAfterUncoded.every((c) => c.source.id !== 'exp-uncoded-1'),
  );

  // Inline coding via updateExpense({ allowUncoded: true }) assigns job & cost code
  const coded = updateExpense(
    created.db,
    'exp-uncoded-1',
    { jobId: 'j12', costCodeId: 'cc-framing' },
    { allowUncoded: true },
  );
  check(
    'updateExpense codes an uncoded expense and removes it from Needs coding',
    !isUncodedExpense(coded.expense) && uncodedSummary(coded.db.expenses).count === 0,
  );

  // RFC-4180 CSV export
  const csv = expensesToCsv([created.expense, createdPartial.expense, coded.expense], coded.db);
  const parsedCsv = parseCsv(csv);
  check(
    'expensesToCsv writes exact RFC-4180 headers and rows with Needs coding / Coded status',
    parsedCsv.headers.join(',') === 'Date,Job,Cost Code,Vendor,Description,Amount,Status' &&
      parsedCsv.rows.length === 3 &&
      parsedCsv.rows[0][6] === 'Needs coding' &&
      parsedCsv.rows[1][4] === 'Fasteners, "box"' &&
      parsedCsv.rows[2][6] === 'Coded',
    JSON.stringify(parsedCsv),
  );
}

// ── 4. Bill-payment duplicate guard (±5 days), allowUncoded CSV, and vendor auto-suggest ─────
{
  const db = seedDb();
  const billPayment = db.payments.find((p) => Boolean(p.billId));
  check('seed data includes at least one bill payment for duplicate guard testing', Boolean(billPayment));

  if (billPayment) {
    const matchedBill = db.bills.find((b) => b.id === billPayment.billId)!;
    const matchedVendor = db.accounts.find((a) => a.id === matchedBill.vendorId);
    const otherVendor = db.accounts.find((a) => a.id !== matchedBill.vendorId && a.types.includes('Subcontractor'));

    const within3Days = addDays(billPayment.date, 3);
    const outside6Days = addDays(billPayment.date, 6);

    const csv = [
      'Date,Description,Cost Code,Vendor,Amount',
      // Row 1: matches bill payment within ±5 days & same vendor -> bill_payment_match
      `${within3Days},ACH debit,${''},${matchedVendor?.name ?? ''},${billPayment.amount.toFixed(2)}`,
      // Row 2: 6 days after bill payment -> NOT a bill_payment_match, goes to ready (uncoded allowed)
      `${outside6Days},Separate supply charge,,${matchedVendor?.name ?? ''},${billPayment.amount.toFixed(2)}`,
      // Row 3: within 3 days, same amount, but conflicting vendor -> NOT a bill_payment_match
      `${within3Days},Other vendor same amount,,${otherVendor?.name ?? ''},${billPayment.amount.toFixed(2)}`,
      // Row 4: completely uncoded row (no Job, no Cost Code, no Vendor) -> allowed in Needs coding
      `2026-12-09,Hardware store coffee & tape,,,38.75`,
    ].join('\n');

    const plan = planExpenseCsvImport(db, csv);
    check(
      'company-wide CSV defaults allowUncoded=true and flags ±5-day bill payment match',
      plan.allowUncoded === true &&
        plan.billPaymentMatchCount === 1 &&
        plan.rows[0].status === 'bill_payment_match' &&
        plan.rows[0].isBillPaymentMatch === true &&
        Boolean(plan.rows[0].error?.includes(billLabel(matchedBill))),
      JSON.stringify(plan.rows.map((r) => ({ i: r.rowIndex, s: r.status, err: r.error, cc: r.costCodeId, by: r.costCodeMatchedBy }))),
    );

    check(
      'rows outside ±5 days or with conflicting vendor are not flagged as bill_payment_match',
      plan.rows[1].status === 'ready' &&
        !plan.rows[1].isBillPaymentMatch &&
        plan.rows[2].status === 'ready' &&
        !plan.rows[2].isBillPaymentMatch,
    );

    check(
      'CSV row with matched vendor and blank cost code auto-suggests costCodeId via suggestVendorCostCode',
      plan.rows[1].vendorId === matchedBill.vendorId &&
        plan.rows[1].costCodeMatchedBy === 'vendor-suggest' &&
        plan.rows[1].costCodeId === suggestVendorCostCode(db, matchedBill.vendorId),
      JSON.stringify({ vid: plan.rows[1].vendorId, cc: plan.rows[1].costCodeId, by: plan.rows[1].costCodeMatchedBy }),
    );

    check(
      'CSV row missing Job and Cost code imports as ready into Needs coding when allowUncoded=true',
      plan.rows[3].status === 'ready' && plan.rows[3].jobId === '' && plan.rows[3].costCodeId === '',
    );

    const imported = buildImportedExpenses(db, plan);
    check(
      'buildImportedExpenses skips bill_payment_match row and saves uncoded rows cleanly',
      imported.expenses.length === 3 &&
        imported.db.expenses.length === db.expenses.length + 3 &&
        imported.expenses.some((e) => e.description === 'Hardware store coffee & tape' && e.jobId === '' && e.costCodeId === ''),
    );

    // Turning skipDuplicates off allows the bill_payment_match row through while preserving isBillPaymentMatch flag
    const noSkipPlan = planExpenseCsvImport(db, csv, { skipDuplicates: false });
    check(
      'skipDuplicates: false allows bill_payment_match row through as ready',
      noSkipPlan.billPaymentMatchCount === 0 && noSkipPlan.rows[0].isBillPaymentMatch && noSkipPlan.rows[0].status === 'ready',
    );
  }
}

// ── 5. buildTransactionsLedger & transactionsToCsv ───────────────────────────────────────────
{
  const base = seedDb();
  const withUncoded = createExpense(
    base,
    { jobId: '', costCodeId: '', date: '2026-12-10', amount: 175, description: 'Quick lumber pickup' },
    'exp-tx-uncoded',
    { allowUncoded: true },
  ).db;

  const ledger = buildTransactionsLedger(withUncoded);
  const inRows = ledger.rows.filter((r) => r.kind === 'in');
  const billPayRows = ledger.rows.filter((r) => r.kind === 'bill_payment');
  const expRows = ledger.rows.filter((r) => r.kind === 'expense');

  const expectedIn = round2(
    withUncoded.payments.filter((p) => Boolean(p.invoiceId)).reduce((s, p) => s + p.amount, 0),
  );
  const expectedBillOut = round2(
    withUncoded.payments.filter((p) => Boolean(p.billId)).reduce((s, p) => s + p.amount, 0),
  );
  const expectedExpOut = round2(withUncoded.expenses.reduce((s, e) => s + e.amount, 0));
  const expectedOut = round2(expectedBillOut + expectedExpOut);
  const expectedNet = round2(expectedIn - expectedOut);

  check(
    'buildTransactionsLedger includes all invoice payments, bill payments, and expenses',
    inRows.length === withUncoded.payments.filter((p) => Boolean(p.invoiceId)).length &&
      billPayRows.length === withUncoded.payments.filter((p) => Boolean(p.billId)).length &&
      expRows.length === withUncoded.expenses.length &&
      ledger.rows.length === inRows.length + billPayRows.length + expRows.length,
  );

  check(
    'buildTransactionsLedger computes exact totalIn, totalOut, and net',
    ledger.totalIn === expectedIn && ledger.totalOut === expectedOut && ledger.net === expectedNet,
    JSON.stringify({ totalIn: ledger.totalIn, expectedIn, totalOut: ledger.totalOut, expectedOut, net: ledger.net, expectedNet }),
  );

  // Chronological newest-first ordering
  const isDescending = ledger.rows.every((row, i) => i === 0 || ledger.rows[i - 1].date >= row.date);
  check('buildTransactionsLedger sorts rows chronologically newest first', isDescending);

  // Links & uncoded flag
  const uncodedTx = ledger.rows.find((r) => r.id === 'exp-exp-tx-uncoded');
  check(
    'buildTransactionsLedger flags uncoded expense and links to /expenses?filter=uncoded',
    Boolean(uncodedTx) && uncodedTx!.uncoded && uncodedTx!.href === '/expenses?filter=uncoded' && uncodedTx!.signedAmount === -175,
  );
  check(
    'invoice and bill payment rows link to their detail pages',
    inRows.every((r) => r.href.startsWith('/invoices/')) &&
      billPayRows.every((r) => r.href.startsWith('/bills/')),
  );

  // CSV export
  const txCsv = transactionsToCsv(ledger.rows);
  const parsedTx = parseCsv(txCsv);
  check(
    'transactionsToCsv exports valid RFC-4180 CSV with matching row count and signed amounts',
    parsedTx.headers.join(',') === 'Date,Type,Direction,Job,Party,Label,Detail,Method,Reference,Amount' &&
      parsedTx.rows.length === ledger.rows.length &&
      parsedTx.rows.some((r) => r[5] === 'Quick lumber pickup' && r[9] === '-175.00'),
  );
}

console.log(failed ? `\n${failed} expenses workbench check(s) failed` : '\nAll expenses workbench checks passed');
if (failed) process.exit(1);
