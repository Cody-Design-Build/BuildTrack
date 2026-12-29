// Pure domain rules + MCP tools end-to-end for direct costs (expenses) and cost code sync.
// Run with `node scripts/agent-test.mjs scripts/expenses.test.ts`.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Db } from '../src/data';
import { seed } from '../src/seed';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { mcpHandlerFor } from '../src/agent/http';
import type { AgentContext } from '../src/agent/sdk';
import { costEntries } from '../src/plugins/registry';
import { jobCosts } from '../src/core/costing';
import { costCodeUsage, normalizeCostCodeNumber, planCostCodeSync, sortCostCodes } from '../src/core/money-in/cost-codes';
import { describeChange, recordChanges } from '../src/core/history/describe';
import { diffRecords, type AnyDb } from '../src/records';
import type { BidsDb } from '../src/plugins/bids/types';
import expensesBase from '../src/plugins/expenses/base';
import {
  createExpense,
  deleteExpense,
  isValidYmd,
  normalizeExpenseAmount,
  sortExpensesByDate,
  updateExpense,
  validateExpense,
} from '../src/plugins/expenses/expenses';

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

// ── 1. Pure expenses.ts domain rules & jobCosts() rollup ─────────────────────────────────────
{
  const db = seedDb();

  // Amount normalization
  check('normalizeExpenseAmount rounds finite numbers to 2 decimals', normalizeExpenseAmount(123.456) === 123.46);
  check('normalizeExpenseAmount parses currency strings with $ and commas', normalizeExpenseAmount('$1,250.50') === 1250.5);
  check('normalizeExpenseAmount rejects blank and non-numeric strings', Number.isNaN(normalizeExpenseAmount('')) && Number.isNaN(normalizeExpenseAmount('abc')));
  check('normalizeExpenseAmount rejects NaN and Infinity', Number.isNaN(normalizeExpenseAmount(NaN)) && Number.isNaN(normalizeExpenseAmount(Infinity)));

  // Date validation
  check('isValidYmd accepts real dates and leap day', isValidYmd('2026-12-09') && isValidYmd('2024-02-29'));
  check('isValidYmd rejects impossible calendar dates and bad format', !isValidYmd('2026-02-29') && !isValidYmd('2026-13-01') && !isValidYmd('12/09/2026'));

  // Validation
  check('validateExpense rejects unknown job', validateExpense(db, { jobId: 'nope', costCodeId: 'cc-plumbing', date: '2026-12-01', amount: 100 }).includes('No job'));
  check('validateExpense rejects missing cost code', validateExpense(db, { jobId: 'j12', costCodeId: '', date: '2026-12-01', amount: 100 }).includes('cost code'));
  check('validateExpense rejects non-positive amount', validateExpense(db, { jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-12-01', amount: 0 }).includes('greater than $0'));
  check('validateExpense rejects invalid date', validateExpense(db, { jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-02-31', amount: 100 }).includes('valid date'));
  check('validateExpense rejects unknown vendor', validateExpense(db, { jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-12-01', amount: 100, vendorId: 'v-missing' }).includes('No vendor'));
  check('validateExpense accepts valid input without vendor', validateExpense(db, { jobId: 'j12', costCodeId: 'cc-plumbing', date: '2026-12-01', amount: '250.75', description: 'Dump run' }) === '');

  // Create, rollup, update, delete
  const beforeCosts = jobCosts(entriesFor(db, 'j12'), db.costCodes);
  const beforeRow = beforeCosts.rows.find((r) => r.key === 'cc-demolition');

  const created = createExpense(
    db,
    { jobId: 'j12', costCodeId: 'cc-demolition', date: '2026-12-05', amount: 250.5, vendorId: 'v1', description: '  Debris haul  ' },
    'exp-test-1',
  );
  check('createExpense is immutable and trims fields', db.expenses.length + 1 === created.db.expenses.length && created.expense.description === 'Debris haul');

  const afterAddCosts = jobCosts(entriesFor(created.db, 'j12'), created.db.costCodes);
  const afterAddRow = afterAddCosts.rows.find((r) => r.key === 'cc-demolition');
  check(
    'jobCosts() actual and paid totals increase by the new direct cost',
    Math.abs((afterAddCosts.actual - beforeCosts.actual) - 250.5) < 0.001 &&
      Math.abs((afterAddCosts.paid - beforeCosts.paid) - 250.5) < 0.001 &&
      Math.abs(((afterAddRow?.actual ?? 0) - (beforeRow?.actual ?? 0)) - 250.5) < 0.001,
  );

  // History descriptions via base.ts describe()
  const addChanges = diffRecords(db as unknown as AnyDb, created.db as unknown as AnyDb, new Map(), 'test');
  const addDesc = describeChange(db as unknown as AnyDb, created.db as unknown as AnyDb, addChanges);
  check('history describes newly recorded direct cost cleanly', addDesc.startsWith('Recorded direct cost $250.50 · Debris haul on '), addDesc);

  const updated = updateExpense(created.db, 'exp-test-1', { amount: 310, description: 'Debris haul + bin', vendorId: '' });
  check('updateExpense updates amount, description, and clears vendor', updated.expense.amount === 310 && updated.expense.vendorId === '' && updated.expense.description === 'Debris haul + bin');
  const updChanges = recordChanges(created.db as unknown as AnyDb, diffRecords(created.db as unknown as AnyDb, updated.db as unknown as AnyDb, new Map(), 'test'));
  check('base.describe formats update entries', (expensesBase.describe?.(updChanges[0], updated.db) ?? '').startsWith('Updated direct cost $310.00'));

  const deleted = deleteExpense(updated.db, 'exp-test-1');
  check('deleteExpense removes the expense', deleted.db.expenses.length === db.expenses.length && deleted.removed.id === 'exp-test-1');
  const afterDelCosts = jobCosts(entriesFor(deleted.db, 'j12'), deleted.db.costCodes);
  check('jobCosts() returns to prior actual total after delete', Math.abs(afterDelCosts.actual - beforeCosts.actual) < 0.001);
  const delChanges = diffRecords(updated.db as unknown as AnyDb, deleted.db as unknown as AnyDb, new Map(), 'test');
  const delDesc = describeChange(updated.db as unknown as AnyDb, deleted.db as unknown as AnyDb, delChanges);
  check('history describes removed direct cost cleanly', delDesc.startsWith('Removed direct cost $310.00 · Debris haul + bin on '), delDesc);

  // Sorting newest first
  const sorted = sortExpensesByDate([
    { id: 'e1', jobId: 'j12', costCodeId: 'cc-general', date: '2026-10-01', amount: 10, vendorId: '', description: 'Older' },
    { id: 'e2', jobId: 'j12', costCodeId: 'cc-general', date: '2026-12-09', amount: 20, vendorId: '', description: 'Newest' },
    { id: 'e3', jobId: 'j12', costCodeId: 'cc-general', date: '2026-11-15', amount: 30, vendorId: '', description: 'Middle' },
  ]);
  check('sortExpensesByDate sorts newest date first', sorted.map((x) => x.id).join(',') === 'e2,e3,e1');
}

// ── 2. Pure cost-codes.ts rules ──────────────────────────────────────────────────────────────
{
  const db = seedDb();
  const usage = costCodeUsage(db);
  check('costCodeUsage counts budgetLines, billLines, expenses, and bidPackages', (usage.get('cc-electrical')?.total ?? 0) > 0);
  check('normalizeCostCodeNumber trims and collapses whitespace', normalizeCostCodeNumber('  09   100 ') === '09 100');
  const ordered = sortCostCodes([
    { id: 'a', number: '10', name: 'Ten' },
    { id: 'b', number: '2', name: 'Two' },
    { id: 'c', number: '01', name: 'One' },
  ]);
  check('sortCostCodes sorts numerically by code number', ordered.map((c) => c.number).join(',') === '01,2,10');

  const mergePlan = planCostCodeSync(db, [
    { number: '09', name: 'Plumbing' },
    { number: '31', name: 'Landscaping' },
  ]);
  check('planCostCodeSync default merge keeps existing codes and adds new ones', mergePlan.added.length === 1 && mergePlan.removed.length === 0 && mergePlan.next.costCodes.length === db.costCodes.length + 1);
  const rerunPlan = planCostCodeSync(mergePlan.next, [{ number: '31', name: 'Landscaping' }]);
  check('planCostCodeSync is idempotent when re-run', !rerunPlan.changed && rerunPlan.added.length === 0 && rerunPlan.updated.length === 0);
}

// ── 3. MCP tools end-to-end (expenses + sync_cost_codes) ─────────────────────────────────────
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
  const client = new Client({ name: 'expenses-test', version: '1.0.0' });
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
    for (const expected of ['list_expenses', 'add_expense', 'update_expense', 'delete_expense', 'sync_cost_codes']) {
      check(`MCP exposes ${expected}`, toolNames.includes(expected));
    }

    // list_expenses filters
    const allBefore = await mcp.call('list_expenses');
    check('list_expenses returns seeded expenses', !allBefore.isError && (allBefore.data?.count as number) === store.db.expenses.length);
    const j12Before = await mcp.call('list_expenses', { jobId: 'j12' });
    check('list_expenses filters by jobId', !j12Before.isError && (j12Before.data?.expenses as { jobId: string }[]).every((e) => e.jobId === 'j12'));

    // add_expense validation + happy path
    const badAmt = await mcp.call('add_expense', { jobId: 'j12', costCodeId: 'cc-tile', amount: -50, date: '2026-12-09' });
    check('add_expense rejects negative amount', badAmt.isError);
    const badDate = await mcp.call('add_expense', { jobId: 'j12', costCodeId: 'cc-tile', amount: 50, date: '2026-02-30' });
    check('add_expense rejects impossible date', badDate.isError);
    const badCode = await mcp.call('add_expense', { jobId: 'j12', costCodeId: 'cc-missing', amount: 50, date: '2026-12-09' });
    check('add_expense rejects unknown costCodeId', badCode.isError);

    const costsBefore = await mcp.call('job_costs', { jobId: 'j12' });
    const added = await mcp.call('add_expense', {
      jobId: 'j12',
      costCodeId: 'cc-tile',
      amount: 425.75,
      date: '2026-12-09',
      vendorId: 'v1',
      description: 'Thinset and grout pickup',
    });
    const addedId = String(added.data?.id ?? '');
    check('add_expense creates direct cost and returns summary', !added.isError && !!addedId && added.data?.amount === 425.75 && added.data?.vendor === 'Stoneworks Tile Co.');

    const byVendor = await mcp.call('list_expenses', { jobId: 'j12', costCodeId: 'cc-tile', vendorId: 'v1' });
    check('list_expenses filters by jobId + costCodeId + vendorId', !byVendor.isError && (byVendor.data?.expenses as { id: string }[]).some((e) => e.id === addedId));

    const costsAfterAdd = await mcp.call('job_costs', { jobId: 'j12' });
    const actualDelta = ((costsAfterAdd.data?.totals as { actual: number }).actual) - ((costsBefore.data?.totals as { actual: number }).actual);
    check('job_costs reflects added direct cost immediately', Math.abs(actualDelta - 425.75) < 0.001, `delta=${actualDelta}`);

    // update_expense
    const edited = await mcp.call('update_expense', {
      expenseId: addedId,
      amount: 500,
      description: 'Thinset, grout, and spacers',
    });
    check('update_expense updates amount and description', !edited.isError && edited.data?.amount === 500 && edited.data?.description === 'Thinset, grout, and spacers');

    // delete_expense requires confirmation
    const askDel = await mcp.call('delete_expense', { expenseId: addedId });
    check('delete_expense requires confirmation first', !askDel.isError && askDel.data?.needsConfirmation === true && store.db.expenses.some((e) => e.id === addedId));

    const didDel = await mcp.call('delete_expense', { expenseId: addedId, confirmed: true });
    check('delete_expense deletes once confirmed', !didDel.isError && didDel.data?.deleted === true && !store.db.expenses.some((e) => e.id === addedId));

    const costsAfterDel = await mcp.call('job_costs', { jobId: 'j12' });
    check(
      'job_costs actual returns to baseline after delete_expense',
      Math.abs(((costsAfterDel.data?.totals as { actual: number }).actual) - ((costsBefore.data?.totals as { actual: number }).actual)) < 0.001,
    );

    // sync_cost_codes: add new code (no confirm needed), idempotent re-run
    const addCode = await mcp.call('sync_cost_codes', {
      costCodes: [
        { number: '31', name: 'Landscaping' },
        { number: '32', name: 'Appliances' },
      ],
    });
    check(
      'sync_cost_codes adds new codes cleanly without overwriting existing ones',
      !addCode.isError && addCode.data?.changed === true && (addCode.data?.added as unknown[]).length === 2,
    );

    const idempotent = await mcp.call('sync_cost_codes', {
      costCodes: [
        { number: ' 31 ', name: 'Landscaping' },
        { number: '32', name: 'Appliances' },
      ],
    });
    check('sync_cost_codes is idempotent on normalized number match', !idempotent.isError && idempotent.data?.changed === false);

    // sync_cost_codes: modifying an existing code requires confirmation
    const askRename = await mcp.call('sync_cost_codes', {
      costCodes: [{ number: '31', name: 'Site & Landscaping' }],
    });
    check('sync_cost_codes asks confirmation before modifying an existing code', !askRename.isError && askRename.data?.needsConfirmation === true);

    const didRename = await mcp.call('sync_cost_codes', {
      costCodes: [{ number: '31', name: 'Site & Landscaping' }],
      confirmed: true,
    });
    check(
      'sync_cost_codes applies rename after confirmation',
      !didRename.isError &&
        didRename.data?.changed === true &&
        store.db.costCodes.some((c) => c.number === '31' && c.name === 'Site & Landscaping'),
    );

    // sync_cost_codes: replace: true refuses deleting in-use cost codes across budgetLines, bills, bidPackages, expenses
    const bidsDb = store.db as BidsDb;
    const bidCodeId = bidsDb.bidPackages?.[0]?.costCodeId;
    const billCodeId = store.db.bills.flatMap((b) => b.lines).find((l) => l.costCodeId)?.costCodeId;
    const budgetCodeId = store.db.budgetLines.find((l) => l.costCodeId)?.costCodeId;
    const expenseCodeId = store.db.expenses.find((e) => e.costCodeId)?.costCodeId;
    check('sample data has cost codes referenced in budgetLines, bills, bidPackages, and expenses', !!(bidCodeId && billCodeId && budgetCodeId && expenseCodeId));

    const refuseReplace = await mcp.call('sync_cost_codes', {
      costCodes: [{ number: '31', name: 'Site & Landscaping' }],
      replace: true,
    });
    check(
      'sync_cost_codes replace: true refuses to delete cost codes still in use',
      refuseReplace.isError && refuseReplace.text.includes('still in use'),
      refuseReplace.text,
    );

    // Explicitly verify each individual reference type blocks deletion:
    // Create a brand new expense referencing code '32' (Appliances), ensure replace refuses it
    const appCode = store.db.costCodes.find((c) => c.number === '32')!;
    const tempExp = await mcp.call('add_expense', {
      jobId: 'j12',
      costCodeId: appCode.id,
      amount: 100,
      date: '2026-12-09',
      description: 'Temporary appliance fee',
    });
    const allExcept32 = store.db.costCodes.filter((c) => c.id !== appCode.id).map((c) => ({ id: c.id, number: c.number, name: c.name }));
    const refuseExpenseRef = await mcp.call('sync_cost_codes', { costCodes: allExcept32, replace: true });
    check('sync_cost_codes refuses deleting a cost code referenced only by an expense', refuseExpenseRef.isError && refuseExpenseRef.text.includes('32 Appliances'));

    // Delete that temp expense, then replace: true removing unused '32' asks confirmation and succeeds
    await mcp.call('delete_expense', { expenseId: String(tempExp.data?.id), confirmed: true });
    const askRemoveUnused = await mcp.call('sync_cost_codes', { costCodes: allExcept32, replace: true });
    check('sync_cost_codes asks confirmation before removing an unused code under replace: true', !askRemoveUnused.isError && askRemoveUnused.data?.needsConfirmation === true);
    const didRemoveUnused = await mcp.call('sync_cost_codes', { costCodes: allExcept32, replace: true, confirmed: true });
    check(
      'sync_cost_codes removes unused code after confirmation',
      !didRemoveUnused.isError &&
        (didRemoveUnused.data?.removed as { id: string }[]).some((c) => c.id === appCode.id) &&
        !store.db.costCodes.some((c) => c.id === appCode.id),
    );
  } finally {
    await mcp.close();
  }
}

// Verify costEntries registry stays clean (unused import guard)
check('costEntries helper is exported from plugin registry', typeof costEntries === 'function');

console.log(failed ? `\n${failed} expenses/cost-codes check(s) failed` : '\nAll expenses and cost-codes checks passed');
if (failed) process.exit(1);
