// Agent MCP tools for manual direct costs / expenses (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { defineTool, find, names, usd, type PluginTools } from '../../agent/sdk';
import type { Db } from '../../data';
import type { Expense } from '../../core/money-out/types';
import { round2, todayYmd } from '../../model';
import base from './base';
import { createExpense, deleteExpense, sortExpensesByDate, updateExpense } from './expenses';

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
  ],
} satisfies PluginTools;
