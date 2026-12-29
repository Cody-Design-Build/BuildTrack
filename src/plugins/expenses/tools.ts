// Agent MCP tools for manual direct costs / expenses (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkCostCode, defineTool, find, findJob, names, usd, type PluginTools } from '../../agent/sdk';
import type { Db } from '../../data';
import type { Expense } from '../../core/money-out/types';
import { plural, round2, todayYmd } from '../../model';
import base from './base';
import { createExpense, deleteExpense, sortExpensesByDate, updateExpense } from './expenses';
import {
  buildImportedExpenses,
  planExpenseCsvImport,
  planStructuredExpensesImport,
  type ExpenseCsvImportPlan,
  type StructuredExpenseImportItem,
} from './csv-import';

const summarizeExpense = (db: Db, e: Expense) => {
  const n = names(db);
  return {
    id: e.id,
    jobId: e.jobId,
    job: n.job(e.jobId),
    costCodeId: e.costCodeId,
    costCode: n.code(e.costCodeId),
    date: e.date,
    amount: e.amount,
    vendorId: e.vendorId,
    vendor: e.vendorId ? n.party(e.vendorId) : '',
    description: e.description,
    ...(e.budgetLineId ? { budgetLineId: e.budgetLineId } : {}),
  };
};

const importExpenseItemSchema = z.object({
  jobId: z.string().optional().describe('Job id (overrides top-level jobId)'),
  job: z.string().optional().describe('Job id or name (for company-wide imports)'),
  costCodeId: z.string().optional().describe('Cost code id'),
  costCode: z.string().optional().describe('Cost code number, prefix (e.g. "09 - Plumbing"), or name'),
  date: z.string().describe('Date (yyyy-mm-dd, mm/dd/yyyy, m/d/yy, or yyyy/mm/dd)'),
  amount: z.union([z.number(), z.string()]).describe('Dollar amount (number or currency string)'),
  description: z.string().optional().describe('Expense description or memo'),
  vendorId: z.string().optional().describe('Optional vendor account id'),
  vendor: z.string().optional().describe('Optional vendor account name (matched case-insensitively)'),
});

function buildImportPlan(
  db: Db,
  args: {
    csv?: string;
    expenses?: StructuredExpenseImportItem[];
    jobId?: string;
    defaultCostCodeId?: string;
    flipSign?: boolean;
    skipDuplicates?: boolean;
  },
): ExpenseCsvImportPlan {
  const hasCsv = args.csv !== undefined;
  const hasExpenses = args.expenses !== undefined;
  if (!hasCsv && !hasExpenses) {
    throw new Error('Provide either csv text or an expenses array.');
  }
  if (hasCsv && hasExpenses) {
    throw new Error('Provide either csv or expenses, not both.');
  }
  if (args.jobId) findJob(db, args.jobId);
  if (args.defaultCostCodeId) checkCostCode(db, args.defaultCostCodeId);

  const opts = {
    jobId: args.jobId,
    defaultCostCodeId: args.defaultCostCodeId,
    flipSign: args.flipSign ?? false,
    skipDuplicates: args.skipDuplicates ?? true,
  };

  const plan = hasCsv
    ? planExpenseCsvImport(db, args.csv!, opts)
    : planStructuredExpensesImport(db, args.expenses!, opts);

  if (plan.rows.length === 0) {
    throw new Error('No direct cost rows found to import.');
  }
  return plan;
}

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'list_expenses',
      title: 'List direct costs',
      description: 'Lists recorded direct costs (expenses), newest date first, optionally filtered by jobId, costCodeId, and/or vendorId, with total amount.',
      input: z.object({
        jobId: z.string().optional().describe('Only direct costs on this job'),
        costCodeId: z.string().optional().describe('Only direct costs coded to this cost code'),
        vendorId: z.string().optional().describe('Only direct costs for this vendor'),
      }),
      run: ({ db }, { jobId, costCodeId, vendorId }) => {
        const filtered = sortExpensesByDate(
          db.expenses.filter(
            (e) =>
              (!jobId || e.jobId === jobId) &&
              (!costCodeId || e.costCodeId === costCodeId) &&
              (!vendorId || e.vendorId === vendorId),
          ),
        );
        const total = round2(filtered.reduce((s, e) => s + e.amount, 0));
        return {
          count: filtered.length,
          total,
          expenses: filtered.map((e) => summarizeExpense(db, e)),
        };
      },
    }),

    defineTool({
      name: 'add_expense',
      title: 'Record a direct cost',
      description: 'Records a direct cost (receipt, labor, or material purchase) on a job against a cost code. Counts immediately as paid actual cost in job costing.',
      input: z.object({
        jobId: z.string().describe('Job id'),
        costCodeId: z.string().describe('Cost code id from costCodes'),
        amount: z.number().finite().positive().describe('Positive dollar amount'),
        date: z.string().optional().describe('yyyy-mm-dd (defaults to today)'),
        vendorId: z.string().optional().describe('Optional vendor account id'),
        description: z.string().optional().describe('What the direct cost was for'),
        budgetLineId: z.string().optional().describe('Optional budget line id'),
      }),
      writes: true,
      run: async (ctx, a) => {
        const { db: next, expense } = createExpense(ctx.db, {
          jobId: a.jobId,
          costCodeId: a.costCodeId,
          amount: a.amount,
          date: a.date ?? todayYmd(),
          vendorId: a.vendorId ?? '',
          description: a.description ?? '',
          budgetLineId: a.budgetLineId,
        });
        await ctx.save(next);
        return summarizeExpense(next, expense);
      },
    }),

    defineTool({
      name: 'update_expense',
      title: 'Update a direct cost',
      description: 'Updates one or more fields (costCodeId, amount, date, vendorId, description, budgetLineId) on an existing direct cost.',
      input: z.object({
        expenseId: z.string().describe('Direct cost id'),
        costCodeId: z.string().optional().describe('New cost code id'),
        amount: z.number().finite().positive().optional().describe('New positive dollar amount'),
        date: z.string().optional().describe('New yyyy-mm-dd date'),
        vendorId: z.string().optional().describe('New vendor id (empty string clears vendor)'),
        description: z.string().optional().describe('New description'),
        budgetLineId: z.string().optional().describe('New budget line id (empty string clears link)'),
      }),
      writes: true,
      run: async (ctx, { expenseId, ...patch }) => {
        const { db: next, expense } = updateExpense(ctx.db, expenseId, patch);
        await ctx.save(next);
        return summarizeExpense(next, expense);
      },
    }),

    defineTool({
      name: 'delete_expense',
      title: 'Delete a direct cost',
      description: 'Deletes a recorded direct cost from a job and removes it from actual job costs.',
      input: z.object({
        expenseId: z.string().describe('Direct cost id to delete'),
      }),
      writes: true,
      confirm: ({ db }, { expenseId }) => {
        const e = find(db.expenses, expenseId, 'direct cost', 'Use list_expenses to find it.');
        const n = names(db);
        const detail = e.description ? `"${e.description}" (${usd(e.amount)})` : `${usd(e.amount)} on ${e.date}`;
        return `Delete direct cost ${detail} coded to ${n.code(e.costCodeId)} on ${n.job(e.jobId)}?`;
      },
      run: async (ctx, { expenseId }) => {
        const { db: next, removed } = deleteExpense(ctx.db, expenseId);
        await ctx.save(next);
        return { deleted: true, expense: summarizeExpense(ctx.db, removed) };
      },
    }),

    defineTool({
      name: 'import_expenses',
      title: 'Import direct costs (CSV or list)',
      description: 'Bulk imports direct costs (expenses) from either a CSV string or a structured expenses array. Matches cost codes by id, number, leading-number prefix (e.g. "09 - Plumbing"), or name, matches existing vendors by name, skips duplicates by default, and saves the batch atomically.',
      input: z.object({
        csv: z.string().optional().describe('CSV text with header row (Date, Amount, Description, Cost Code, optional Vendor/Job)'),
        expenses: z.array(importExpenseItemSchema).optional().describe('Structured direct costs to import (alternative to csv)'),
        jobId: z.string().optional().describe('Target or fallback job id when rows do not specify a job'),
        defaultCostCodeId: z.string().optional().describe('Fallback cost code id when a row has no matched cost code'),
        flipSign: z.boolean().default(false).describe('Flip amount signs (useful for credit card/bank CSVs where charges are negative)'),
        skipDuplicates: z.boolean().default(true).describe('Skip rows matching an existing direct cost by job, date, amount, and description'),
      }),
      writes: true,
      confirm: ({ db }, args) => {
        const plan = buildImportPlan(db, args);
        if (plan.validCount === 0) {
          if (plan.duplicateCount > 0 && plan.errorCount === 0 && plan.unmappedCount === 0) {
            return '';
          }
          const parts: string[] = [];
          if (plan.unmappedCount) parts.push(`${plural(plan.unmappedCount, 'unmapped cost code')}`);
          if (plan.errorCount) parts.push(`${plural(plan.errorCount, 'error')}`);
          if (plan.duplicateCount) parts.push(`${plural(plan.duplicateCount, 'duplicate')}`);
          throw new Error(`No importable direct costs found (${parts.join(', ')}).`);
        }
        const n = names(db);
        const readyJobIds = [...new Set(plan.rows.filter((r) => r.status === 'ready').map((r) => r.jobId))];
        const where = readyJobIds.length === 1 ? ` on ${n.job(readyJobIds[0])}` : ` across ${plural(readyJobIds.length, 'job')}`;
        const details = [
          `${plural(plan.duplicateCount, 'skipped duplicate')}`,
          `${plural(plan.unmappedCount, 'unmapped cost code')}`,
        ];
        if (plan.errorCount > 0) details.push(plural(plan.errorCount, 'error'));
        return `Import ${plural(plan.validCount, 'direct cost')} totaling ${usd(plan.totalAmount)}${where} (${details.join(', ')})?`;
      },
      run: async (ctx, args) => {
        const plan = buildImportPlan(ctx.db, args);
        if (plan.validCount === 0) {
          return {
            importedCount: 0,
            totalAmount: 0,
            duplicateCount: plan.duplicateCount,
            unmappedCount: plan.unmappedCount,
            errorCount: plan.errorCount,
            expenses: [],
          };
        }
        const { db: next, expenses } = buildImportedExpenses(ctx.db, plan);
        await ctx.save(next, {
          description: `Imported ${plural(expenses.length, 'direct cost')} (${usd(plan.totalAmount)})`,
        });
        return {
          importedCount: expenses.length,
          totalAmount: plan.totalAmount,
          duplicateCount: plan.duplicateCount,
          unmappedCount: plan.unmappedCount,
          errorCount: plan.errorCount,
          expenses: expenses.map((e) => summarizeExpense(next, e)),
          ...(plan.unmappedCount > 0
            ? {
                unmappedRows: plan.rows
                  .filter((r) => r.status === 'unmapped')
                  .map((r) => ({
                    rowIndex: r.rowIndex,
                    date: r.date,
                    amount: r.amount,
                    description: r.description,
                    rawCostCode: r.rawCostCode,
                  })),
              }
            : {}),
          ...(plan.errorCount > 0
            ? {
                errorRows: plan.rows
                  .filter((r) => r.status === 'error')
                  .map((r) => ({
                    rowIndex: r.rowIndex,
                    error: r.error,
                    rawDate: r.rawDate,
                    rawAmount: r.rawAmount,
                    rawDescription: r.rawDescription,
                  })),
              }
            : {}),
        };
      },
    }),
  ],
} satisfies PluginTools;
