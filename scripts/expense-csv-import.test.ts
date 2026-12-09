// Pure CSV parser/matcher/planner + import_expenses MCP tool end-to-end tests.
// Run with `node scripts/agent-test.mjs scripts/expense-csv-import.test.ts`.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Db } from '../src/data';
import { seed } from '../src/seed';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { mcpHandlerFor } from '../src/agent/http';
import type { AgentContext } from '../src/agent/sdk';
import { jobCosts } from '../src/core/costing';
import {
  autoMapExpenseColumns,
  buildImportedExpenses,
  expenseDuplicateKey,
  matchCostCode,
  matchVendor,
  parseCsv,
  parseFlexibleCurrency,
  parseFlexibleDate,
  planExpenseCsvImport,
} from '../src/plugins/expenses/csv-import';

let failed = 0;
function check(what: string, ok: unknown, detail = '') {
  const pass = Boolean(ok);
  if (!pass) failed++;
  console.log(`${pass ? '✓' : '✗'} ${what}${pass || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as Db;

function entriesFor(db: Db, jobId: string) {
  return PLUGIN_BASES.flatMap((p) => p.costEntries?.(db, jobId) ?? []);
}

// ── 1. RFC-4180 CSV parser & column auto-mapper ──────────────────────────────────────────────
{
  const bomCrlf =
    '\uFEFFDate,Description,Cost Code,Vendor,Amount\r\n' +
    '\r\n' +
    '2026-12-09,"Copper fittings, valves, and solder",09 - Plumbing,Stoneworks Tile Co.,"$1,234.50"\r\n' +
    '12/08/2026,"3/4"" copper pipe\n20ft stick",09 Plumbing,,250.00\r\n' +
    '   ,  ,  ,  ,  \r\n';

  const parsed = parseCsv(bomCrlf);
  check('parseCsv strips UTF-8 BOM from first header', parsed.headers[0] === 'Date', JSON.stringify(parsed.headers));
  check('parseCsv skips blank lines and handles CRLF', parsed.rows.length === 2, `rows=${parsed.rows.length}`);
  check(
    'parseCsv preserves embedded commas inside quoted fields',
    parsed.rows[0][1] === 'Copper fittings, valves, and solder' && parsed.rows[0][4] === '$1,234.50',
    JSON.stringify(parsed.rows[0]),
  );
  check(
    'parseCsv unescapes doubled quotes and preserves embedded newlines',
    parsed.rows[1][1] === '3/4" copper pipe\n20ft stick',
    JSON.stringify(parsed.rows[1]),
  );

  const map1 = autoMapExpenseColumns(parsed.headers);
  check(
    'autoMapExpenseColumns maps standard headers cleanly',
    map1.date === 0 && map1.description === 1 && map1.costCode === 2 && map1.vendor === 3 && map1.amount === 4 && map1.job === null,
    JSON.stringify(map1),
  );

  const map2 = autoMapExpenseColumns(['Post Date', 'Merchant', 'Cost Code', 'Memo', 'Debit', 'Project']);
  check(
    'autoMapExpenseColumns maps bank/card headers without colliding Cost Code and Amount',
    map2.date === 0 && map2.vendor === 1 && map2.costCode === 2 && map2.description === 3 && map2.amount === 4 && map2.job === 5,
    JSON.stringify(map2),
  );
}

// ── 2. Flexible date & currency parsing + flipSign ───────────────────────────────────────────
{
  check('parseFlexibleDate handles YYYY-MM-DD', parseFlexibleDate('2026-12-09') === '2026-12-09');
  check('parseFlexibleDate handles MM/DD/YYYY', parseFlexibleDate('12/09/2026') === '2026-12-09');
  check('parseFlexibleDate handles M/D/YY', parseFlexibleDate('1/5/26') === '2026-01-05');
  check('parseFlexibleDate handles YYYY/MM/DD', parseFlexibleDate('2026/04/07') === '2026-04-07');
  check('parseFlexibleDate handles leap day and rejects impossible dates', parseFlexibleDate('02/29/2024') === '2024-02-29' && parseFlexibleDate('02/29/2026') === null && parseFlexibleDate('13/01/2026') === null);

  check('parseFlexibleCurrency parses $1,234.50', parseFlexibleCurrency('$1,234.50') === 1234.5);
  check('parseFlexibleCurrency parses accounting parentheses (250.00) as -250', parseFlexibleCurrency('(250.00)') === -250);
  check('parseFlexibleCurrency parses ($1,234.50) as -1234.5', parseFlexibleCurrency('($1,234.50)') === -1234.5);
  check('parseFlexibleCurrency parses -250.00 as -250', parseFlexibleCurrency('-250.00') === -250);
  check('parseFlexibleCurrency flips sign when flipSign=true', parseFlexibleCurrency('-250.00', true) === 250 && parseFlexibleCurrency('(125.75)', true) === 125.75 && parseFlexibleCurrency('$80.00', true) === -80);
  check('parseFlexibleCurrency rejects invalid strings', parseFlexibleCurrency('abc') === null && parseFlexibleCurrency('') === null && parseFlexibleCurrency('12.34.56') === null);
}

// ── 3. Cost code & vendor matching ───────────────────────────────────────────────────────────
{
  const db = seedDb();
  check('matchCostCode matches exact id', matchCostCode(db.costCodes, 'cc-plumbing').costCodeId === 'cc-plumbing');
  check('matchCostCode matches exact number', matchCostCode(db.costCodes, '09').costCodeId === 'cc-plumbing');
  check('matchCostCode matches "09 - Plumbing" prefix', matchCostCode(db.costCodes, '09 - Plumbing').costCodeId === 'cc-plumbing');
  check('matchCostCode matches "09 Plumbing" prefix', matchCostCode(db.costCodes, '09 Plumbing').costCodeId === 'cc-plumbing');
  check('matchCostCode matches normalized number stripping leading zeros/spaces', matchCostCode(db.costCodes, ' 9 ').costCodeId === 'cc-plumbing' && matchCostCode(db.costCodes, '009').costCodeId === 'cc-plumbing');
  check('matchCostCode matches case-insensitive name', matchCostCode(db.costCodes, 'electrical').costCodeId === 'cc-electrical');
  check('matchCostCode falls back to defaultCostCodeId when unmapped', matchCostCode(db.costCodes, 'Unknown Category', 'cc-general').costCodeId === 'cc-general');
  check('matchCostCode returns empty/none when unmapped and no default', matchCostCode(db.costCodes, 'Unknown Category').costCodeId === '' && matchCostCode(db.costCodes, 'Unknown Category').matchedBy === 'none');

  const accountCountBefore = db.accounts.length;
  check('matchVendor matches existing account case-insensitively', matchVendor(db, '  stoneworks tile co. ').vendorId === 'v1');
  check('matchVendor returns empty and never creates accounts for unknown vendors', matchVendor(db, 'Unlisted Hardware LLC').vendorId === '' && db.accounts.length === accountCountBefore);
}

// ── 4. Planning, duplicate detection, flipSign, overrides, and buildImportedExpenses ─────────
{
  const db = seedDb();
  const existingOnJ12 = db.expenses.find((e) => e.jobId === 'j12')!;
  check('seed data has an existing expense on j12 for duplicate testing', !!existingOnJ12);

  const csv = [
    'Date,Description,Cost Code,Vendor,Amount',
    `2026-12-09,"Pipe fittings, solder",09 - Plumbing,Stoneworks Tile Co.,"$145.50"`,
    `12/08/2026,Misc hardware run,Unknown Code,Random Store,89.25`,
    `${existingOnJ12.date},"${existingOnJ12.description.toUpperCase()}",03 - Demolition,,${existingOnJ12.amount}`,
    `bad-date,Broken row,09 - Plumbing,,50.00`,
  ].join('\n');

  const plan = planExpenseCsvImport(db, csv, { jobId: 'j12', lockJob: true });
  check('planExpenseCsvImport counts 1 ready, 1 unmapped, 1 duplicate, 1 error', plan.validCount === 1 && plan.unmappedCount === 1 && plan.duplicateCount === 1 && plan.errorCount === 1, JSON.stringify({ v: plan.validCount, u: plan.unmappedCount, d: plan.duplicateCount, e: plan.errorCount }));
  check('planExpenseCsvImport sums totalAmount of ready rows only', plan.totalAmount === 145.5, `total=${plan.totalAmount}`);
  check('planExpenseCsvImport flags unmapped row with unmappedCode=true', plan.rows[1].unmappedCode && plan.rows[1].status === 'unmapped');
  check('planExpenseCsvImport flags duplicate row case-insensitively', plan.rows[2].isDuplicate && plan.rows[2].status === 'duplicate');
  check('expenseDuplicateKey normalizes amount and description whitespace/case', expenseDuplicateKey('j12', '2026-11-20', 100, '  Foo   Bar ') === expenseDuplicateKey('j12', '2026-11-20', 100.004, 'foo bar'));

  // Per-row cost code override turns unmapped row into ready
  const withOverride = planExpenseCsvImport(db, csv, {
    jobId: 'j12',
    lockJob: true,
    rowCostCodeOverrides: { 2: 'cc-general' },
  });
  check('rowCostCodeOverrides resolves unmapped row to ready', withOverride.validCount === 2 && withOverride.unmappedCount === 0 && withOverride.totalAmount === 234.75);

  // skipDuplicates: false allows duplicate row to import
  const keepDups = planExpenseCsvImport(db, csv, {
    jobId: 'j12',
    lockJob: true,
    defaultCostCodeId: 'cc-general',
    skipDuplicates: false,
  });
  check('skipDuplicates: false includes duplicate row as ready', keepDups.validCount === 3 && keepDups.duplicateCount === 0 && keepDups.rows[2].isDuplicate && keepDups.rows[2].status === 'ready');

  // flipSign: true for negative bank statement charges
  const cardCsv = [
    'Date,Memo,Category,Amount',
    '12/09/2026,Copper pipe,09 Plumbing,-312.40',
    '12/08/2026,Return credit,09 Plumbing,50.00',
    '12/07/2026,Valve box,Plumbing,(87.60)',
  ].join('\n');
  const cardPlan = planExpenseCsvImport(db, cardCsv, { jobId: 'j12', lockJob: true, flipSign: true });
  check(
    'flipSign converts negative bank charges into positive costs and rejects positive credits',
    cardPlan.validCount === 2 && cardPlan.errorCount === 1 && cardPlan.totalAmount === 400,
    JSON.stringify({ v: cardPlan.validCount, e: cardPlan.errorCount, total: cardPlan.totalAmount }),
  );

  // Company-wide CSV with Job column
  const j8 = db.jobs.find((j) => j.id === 'j8')!;
  const multiJobCsv = [
    'Job,Date,Description,Cost Code,Amount',
    `j12,2026-12-09,Lincoln plumbing parts,09,210.00`,
    `"${j8.name}",2026-12-09,Market tile trim,14,190.00`,
  ].join('\n');
  const multiPlan = planExpenseCsvImport(db, multiJobCsv);
  check(
    'company-wide CSV maps Job column by id and job name',
    multiPlan.validCount === 2 && multiPlan.rows[0].jobId === 'j12' && multiPlan.rows[1].jobId === 'j8',
    JSON.stringify(multiPlan.rows.map((r) => ({ jobId: r.jobId, status: r.status, err: r.error }))),
  );

  // buildImportedExpenses produces validated expenses via createExpense & rolls up into jobCosts
  const beforeCosts = jobCosts(entriesFor(db, 'j12'), db.costCodes);
  const built = buildImportedExpenses(db, withOverride);
  check('buildImportedExpenses appends only ready rows immutably', built.expenses.length === 2 && built.db.expenses.length === db.expenses.length + 2 && db.expenses.length === seedDb().expenses.length);
  const afterCosts = jobCosts(entriesFor(built.db, 'j12'), built.db.costCodes);
  check('jobCosts() actual and paid increase by imported batch total', Math.abs((afterCosts.actual - beforeCosts.actual) - 234.75) < 0.001 && Math.abs((afterCosts.paid - beforeCosts.paid) - 234.75) < 0.001);
}

// ── 5. End-to-end import_expenses MCP tool ───────────────────────────────────────────────────
type Store = { db: Db };

async function connect(store: Store) {
  const ctx = (): AgentContext => ({
    db: store.db,
    plugins: activeOf(PLUGIN_BASES, normalizeChoices(store.db.plugins)),
    company: { id: 'c1', name: store.db.companyName },
    user: { email: 'dana@example.com', name: 'Dana Cole' },
    save: async (next) => void (store.db = next),
    rpc: async () => null as never,
    history: async () => [],
    pdf: async () => { throw new Error('no pdf'); },
    templates: async () => { throw new Error('no templates'); },
  });
  const fetch = async (url: string | URL, init?: RequestInit) => mcpHandlerFor(ctx()).fetch(new Request(url, init));
  const client = new Client({ name: 'expense-csv-import-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch });
  await client.connect(transport);
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as { type: string; text?: string }[])[0]?.text ?? '';
      return {
        isError: !!res.isError,
        text,
        data: res.isError ? null : (res.structuredContent as Record<string, unknown> | undefined) ?? JSON.parse(text),
      };
    },
    close: () => transport.close(),
  };
}

{
  const store: Store = { db: seedDb() };
  const mcp = await connect(store);
  try {
    const toolNames = (await mcp.client.listTools()).tools.map((t) => t.name);
    check('MCP exposes import_expenses tool', toolNames.includes('import_expenses'));

    const existingOnJ12 = store.db.expenses.find((e) => e.jobId === 'j12')!;
    const costsBefore = await mcp.call('job_costs', { jobId: 'j12' });
    const countBefore = store.db.expenses.length;

    const batchCsv = [
      'Date,Description,Cost Code,Vendor,Amount',
      '2026-12-09,"Copper valves, elbows & solder",09 - Plumbing,Stoneworks Tile Co.,"$320.50"',
      '12/08/2026,Jobsite dump run,03 Demolition,,179.50',
      `${existingOnJ12.date},"${existingOnJ12.description}",03 - Demolition,,${existingOnJ12.amount}`,
      '12/07/2026,Unclassified supply,Mystery Trade,,45.00',
    ].join('\n');

    // Step A: dry-run confirmation preview
    const preview = await mcp.call('import_expenses', { jobId: 'j12', csv: batchCsv });
    const confirmMsg = String(preview.data?.confirmation ?? preview.data?.message ?? preview.text);
    check(
      'import_expenses asks for confirmation before writing',
      !preview.isError && preview.data?.needsConfirmation === true && store.db.expenses.length === countBefore,
      JSON.stringify(preview.data),
    );
    check(
      'import_expenses confirm summarizes row count, total, skipped duplicates, and unmapped count',
      confirmMsg.includes('2 direct costs') &&
        confirmMsg.includes('$500.00') &&
        confirmMsg.includes('1 skipped duplicate') &&
        confirmMsg.includes('1 unmapped cost code'),
      confirmMsg,
    );

    // Step B: confirmed write
    const imported = await mcp.call('import_expenses', { jobId: 'j12', csv: batchCsv, confirmed: true });
    check(
      'import_expenses writes ready rows atomically after confirmation',
      !imported.isError &&
        imported.data?.importedCount === 2 &&
        imported.data?.totalAmount === 500 &&
        imported.data?.duplicateCount === 1 &&
        imported.data?.unmappedCount === 1 &&
        store.db.expenses.length === countBefore + 2,
      JSON.stringify(imported.data),
    );

    // Step C: job_costs rollup reflects exact increase
    const costsAfter = await mcp.call('job_costs', { jobId: 'j12' });
    const actualDelta =
      (costsAfter.data?.totals as { actual: number }).actual -
      (costsBefore.data?.totals as { actual: number }).actual;
    check('job_costs actual total increases by exact imported batch ($500.00)', Math.abs(actualDelta - 500) < 0.001, `delta=${actualDelta}`);

    // Step D: re-run skips all already-imported duplicates cleanly (idempotent)
    const rerunCsv = [
      'Date,Description,Cost Code,Vendor,Amount',
      '2026-12-09,"Copper valves, elbows & solder",09 - Plumbing,Stoneworks Tile Co.,"$320.50"',
      '12/08/2026,Jobsite dump run,03 Demolition,,179.50',
    ].join('\n');
    const rerun = await mcp.call('import_expenses', { jobId: 'j12', csv: rerunCsv });
    check(
      're-running import_expenses on already-imported rows skips all duplicates without writing',
      !rerun.isError &&
        rerun.data?.importedCount === 0 &&
        rerun.data?.duplicateCount === 2 &&
        store.db.expenses.length === countBefore + 2,
      JSON.stringify(rerun.data),
    );

    // Step E: structured expenses array mode with flipSign
    const structuredPreview = await mcp.call('import_expenses', {
      jobId: 'j12',
      flipSign: true,
      expenses: [
        { date: '12/10/2026', amount: '-125.25', description: 'Card charge: PEX manifold', costCode: '09 - Plumbing', vendor: 'Stoneworks Tile Co.' },
      ],
    });
    check(
      'import_expenses accepts structured expenses array with confirmation preview',
      !structuredPreview.isError && structuredPreview.data?.needsConfirmation === true,
      JSON.stringify(structuredPreview.data),
    );
    const structuredDone = await mcp.call('import_expenses', {
      jobId: 'j12',
      flipSign: true,
      confirmed: true,
      expenses: [
        { date: '12/10/2026', amount: '-125.25', description: 'Card charge: PEX manifold', costCode: '09 - Plumbing', vendor: 'Stoneworks Tile Co.' },
      ],
    });
    check(
      'import_expenses structured array writes flipped amount and matched costCode/vendor',
      !structuredDone.isError &&
        structuredDone.data?.importedCount === 1 &&
        structuredDone.data?.totalAmount === 125.25 &&
        (structuredDone.data?.expenses as { costCodeId: string; vendorId: string }[])[0]?.costCodeId === 'cc-plumbing' &&
        (structuredDone.data?.expenses as { costCodeId: string; vendorId: string }[])[0]?.vendorId === 'v1',
      JSON.stringify(structuredDone.data),
    );

    // Reject missing both csv and expenses
    const badCall = await mcp.call('import_expenses', { jobId: 'j12' });
    check('import_expenses rejects call missing both csv and expenses', badCall.isError);
  } finally {
    await mcp.close();
  }
}

console.log(failed ? `\n${failed} expense CSV import check(s) failed` : '\nAll expense CSV import checks passed');
if (failed) process.exit(1);
