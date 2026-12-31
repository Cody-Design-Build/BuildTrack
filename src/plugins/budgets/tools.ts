import { contractProblem } from '../../core/money-in/contract';
// Agent tools for budgets (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkCostCode, checkParty, defineTool, find, findJob, jobCustomer, names, refuseIf, usd, type PluginTools } from '../../agent/sdk';
import { round2, uid } from '../../model';
import { BUDGET_KINDS, COST_TYPES, type BudgetLine, type PaymentStep } from '../../core/money-in/types';
import { scheduleOf, scheduleProblem, whyNotSchedule } from '../../core/money-in/schedule';
import base from './base';
import { notableOf } from '../../seed';
import { recordDraftContext } from './reason';
import {
  approveBudget, budgetLabel, budgetTotals, cloneBudget, createBudget, deleteBudget, editBudget, jobRollup, linesByBudget, openAlternates, setBudgetStatus,
  setPaymentSchedule, whyNotBudgetStatus, whyNotEditBudget,
} from '../../core/money-in/budgets';

const contextFields = {
  internalReason: z.string().trim().min(1).max(1200).optional().describe('Why the draft changed, in the shared team log only. Use the person’s explanation. Do not infer from the lines.'),
  reportedBy: z.string().trim().min(1).max(200).optional().describe('Who reported the reason or how it was communicated, if supplied.'),
};
const previousBudgetId = z.string().trim().min(1).optional().describe('Related earlier proposal or change order on this job, only when identified.');
const skipReason = z.literal(true).optional().describe('Only when the person explicitly chooses to skip the explanation.');

const LINE = z.object({
  group: z.string().describe('Section heading on the document, e.g. "Demolition"'),
  name: z.string(),
  description: z.string().optional(),
  costCodeId: z.string().describe('From costCodes'),
  costType: z.enum(COST_TYPES).optional().describe('Default Other'),
  quantity: z.number(),
  unit: z.string().describe('e.g. ea, hr, sqft, lump'),
  unitCost: z.number().describe('Our cost per unit (can be negative for a credit)'),
  markup: z.number().describe('Percent added to cost to get the customer price'),
  vendorId: z.string().optional().describe('Account doing or supplying the work'),
  allowance: z.boolean().optional().describe('An allowance: its price is a budget the customer may spend (e.g. tile or fixtures still to choose), not a fixed price. Default false'),
});

function toLines(db: Parameters<typeof checkCostCode>[0], budgetId: string, lines: z.infer<typeof LINE>[]): BudgetLine[] {
  return lines.map((l) => {
    checkCostCode(db, l.costCodeId);
    if (l.vendorId) checkParty(db, l.vendorId, 'vendor');
    return { id: uid('bl'), budgetId, group: l.group, costCodeId: l.costCodeId, name: l.name, description: l.description ?? '', costType: l.costType ?? 'Other', quantity: l.quantity, unit: l.unit, unitCost: l.unitCost, markup: l.markup, vendorId: l.vendorId ?? '', ...(l.allowance && { allowance: true }) };
  });
}

const STEP = z.object({
  label: z.string().describe('e.g. "Deposit", "Rough-in"'),
  when: z.string().optional().describe('When it is due, e.g. "At signing", "At rough-in inspection"'),
  percent: z.number().optional().describe("A percent of the proposal's whole total, e.g. 40"),
  amount: z.number().optional().describe('A fixed amount in dollars, e.g. 5000'),
  balance: z.boolean().optional().describe('This payment is whatever the others leave; at most one'),
}).describe('One payment: give exactly one of percent, amount or balance: true');

function toSteps(steps: z.infer<typeof STEP>[]): PaymentStep[] {
  return steps.map((s, i) => {
    const base = { id: `ps-${i + 1}`, label: s.label, when: s.when ?? '' };
    const kinds = [s.percent !== undefined, s.amount !== undefined, s.balance === true].filter(Boolean).length;
    refuseIf(kinds === 1 ? '' : `Payment ${i + 1} (${s.label || 'unnamed'}) needs exactly one of percent, amount or balance: true.`);
    return s.percent !== undefined ? { ...base, percent: s.percent } : s.amount !== undefined ? { ...base, amount: s.amount } : { ...base, balance: true as const };
  });
}

/** Why `steps` can't be the budget's schedule ('' when they can): a draft proposal's, adding up to its total. */
function whyNotSteps(db: Parameters<typeof linesByBudget>[0], budgetId: string, steps: PaymentStep[]) {
  const b = find(db.budgets, budgetId, 'budget');
  if (b.kind !== 'Proposal') return `Only a proposal has a payment schedule; ${budgetLabel(b)} is due as it is billed.`;
  return whyNotEditBudget(db, budgetId) || whyNotSchedule(db, b, steps);
}

/** A budget's payment schedule as its document would list it. */
function payments(db: Parameters<typeof linesByBudget>[0], budgetId: string) {
  const b = db.budgets.find((x) => x.id === budgetId)!;
  const steps = b.paymentSchedule ?? [];
  const split = scheduleOf(db, b);
  return { total: split.total / 100, payments: steps.map((s, i) => ({ label: s.label, when: s.when, ...('percent' in s && { percent: s.percent }), ...('balance' in s && { balance: true }), amount: split.amounts[i] / 100 })) };
}

const summary = (db: Parameters<typeof linesByBudget>[0], id: string) => {
  const b = db.budgets.find((x) => x.id === id)!;
  const t = budgetTotals(linesByBudget(db), b);
  return { id, label: budgetLabel(b), status: b.status, cost: round2(t.cost), price: round2(t.price) };
};

function draftForDeletion(db: Parameters<typeof deleteBudget>[0], jobId: string, budgetId: string) {
  const b = find(db.budgets, budgetId, 'budget');
  if (b.jobId !== jobId) throw new Error('This budget belongs to a different job.');
  refuseIf(whyNotEditBudget(db, budgetId));
  if (b.signedCopy) throw new Error('This draft has a signed copy.');
  const lines = new Set(db.budgetLines.filter((l) => l.budgetId === budgetId).map((l) => l.id));
  if (db.expenses.some((e) => e.budgetLineId && lines.has(e.budgetLineId))) {
    throw new Error('This draft has linked expenses. Review them before deleting it.');
  }
  return b;
}

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'job_budgets',
      title: "A job's proposals and change orders",
      description: "A job's contract (every approved proposal and change order, at cost and at price, with margin), what's awaiting approval, and each budget with its status and totals. Cost is the company's; price is the customer's.",
      input: z.object({ jobId: z.string().describe('The job id') }),
      run: ({ db }, { jobId }) => {
        const job = findJob(db, jobId);
        const n = names(db);
        const r = jobRollup(db, jobId);
        const byBudget = linesByBudget(db);
        return {
          job: job.name,
          contract: { cost: round2(r.contract.cost), price: round2(r.contract.price), marginPct: r.contract.price ? round2(((r.contract.price - r.contract.cost) / r.contract.price) * 100) : null, approvedBudgets: r.approvedCount },
          awaitingApproval: { cost: round2(r.pending.cost), price: round2(r.pending.price), budgets: r.pendingCount },
          budgets: db.budgets.filter((b) => b.jobId === jobId).map((b) => {
            const t = budgetTotals(byBudget, b);
            return { id: b.id, label: budgetLabel(b), title: b.title, status: b.status, customer: n.party(b.partyId), cost: round2(t.cost), price: round2(t.price), lines: (byBudget.get(b.id) ?? []).length };
          }),
        };
      },
    }),

    defineTool({
      name: 'create_budget',
      title: 'Write a proposal or change order',
      description: 'Creates a draft proposal or change order on a job, optionally with its lines. Addressed to the job\'s customer unless partyId is given. For every change order and additional proposal, ask what prompted it if unknown. Supply internalReason or explicit skipReason. The separate notes field prints on the document.',
      input: z.object({
        jobId: z.string(),
        kind: z.enum(BUDGET_KINDS),
        ...contextFields, previousBudgetId, skipReason,
        title: z.string().optional().describe('e.g. "Kitchen remodel — Option B"'),
        notes: z.string().optional().describe('Shown on the document: scope notes or terms'),
        partyId: z.string().optional().describe('Who it is addressed to (default: the job\'s customer)'),
        lines: z.array(LINE).optional(),
      }),
      writes: true,
      run: async (ctx, a) => {
        findJob(ctx.db, a.jobId);
        const partyId = a.partyId ?? jobCustomer(ctx.db, a.jobId);
        checkParty(ctx.db, partyId);
        const id = uid('bud');
        let next = createBudget(ctx.db, a.jobId, a.kind, partyId, id);
        next = editBudget(next, id, () => ({ budget: { title: a.title ?? '', notes: a.notes ?? '' }, lines: toLines(ctx.db, id, a.lines ?? []) }));
        await ctx.save(recordDraftContext(next, notableOf(ctx.plugins), id, a, true));
        return summary(next, id);
      },
    }),

    defineTool({
      name: 'get_budget',
      title: 'Read a proposal or change order',
      description: 'Read the budget, including top description (notes), updated timestamp, existing line IDs, descriptions and totals. Use the ID from /budgets/:id.',
      input: z.object({ budgetId: z.string() }),
      run: ({ db }, { budgetId }) => ({
        budget: find(db.budgets, budgetId, 'budget'),
        contractReview: db.budgets.find(b=>b.id===budgetId)?.contract ? contractProblem(db,find(db.budgets,budgetId,'budget')) : undefined,
        lines: db.budgetLines.filter((l) => l.budgetId === budgetId),
        totals: summary(db, budgetId),
      }),
    }),

    defineTool({
      name: 'update_budget',
      title: 'Edit a draft proposal or change order',
      description: 'Edit title, top description (notes) and existing line items together. Read get_budget first. Supply only changed fields. Use newlines and literal • bullets for lists. Omitted fields and line IDs are preserved. If a person explains a change in price or scope, put that explanation in internalReason, never in printable notes.',
      input: z.object({
        budgetId: z.string(),
        expectedUpdated: z.string().describe('budget.updated from get_budget'),
        ...contextFields, previousBudgetId,
        title: z.string().optional(),
        notes: z.string().optional(),
        lines: z.array(LINE.partial().extend({ id: z.string() }).strict()).min(1).optional(),
      }).strict(),
      writes: true,
      run: async (ctx, { budgetId, expectedUpdated, lines = [], internalReason, reportedBy, previousBudgetId, ...budget }) => {
        const current = find(ctx.db.budgets, budgetId, 'budget');
        refuseIf(whyNotEditBudget(ctx.db, budgetId));
        if (current.updated !== expectedUpdated) throw new Error('Budget changed. Read get_budget again before editing.');
        if (!lines.length && !Object.keys(budget).length) throw new Error('No changes supplied.');
        const patches = new Map(lines.map(({ id, ...patch }) => [id, patch]));
        if (patches.size !== lines.length) throw new Error('Duplicate budget line ID.');
        const next = editBudget(ctx.db, budgetId, (_, own) => {
          const edited = own.map((line) => {
            const patch = patches.get(line.id);
            if (!patch) return line;
            if (!Object.keys(patch).length) throw new Error('Empty line edit.');
            if (patch.costCodeId !== undefined) checkCostCode(ctx.db, patch.costCodeId);
            if (patch.vendorId) checkParty(ctx.db, patch.vendorId, 'vendor');
            patches.delete(line.id);
            return { ...line, ...patch };
          });
          if (patches.size) throw new Error('Line does not belong to this budget.');
          return { budget, lines: lines.length ? edited : undefined };
        });
        await ctx.save(recordDraftContext(next, notableOf(ctx.plugins), budgetId, { internalReason, reportedBy, previousBudgetId }, true, true));
        return summary(next, budgetId);
      },
    }),

    defineTool({
      name: 'add_budget_lines',
      title: 'Add lines to a draft budget',
      description: 'Adds lines to a draft proposal or change order. Sent budgets are locked: clone_budget makes an editable copy.',
      input: z.object({ budgetId: z.string(), lines: z.array(LINE).min(1) }),
      writes: true,
      run: async (ctx, { budgetId, lines }) => {
        find(ctx.db.budgets, budgetId, 'budget');
        refuseIf(whyNotEditBudget(ctx.db, budgetId));
        const next = editBudget(ctx.db, budgetId, (_, own) => ({ lines: [...own, ...toLines(ctx.db, budgetId, lines)] }));
        await ctx.save(next);
        return summary(next, budgetId);
      },
    }),

    defineTool({
      name: 'remove_budget_lines',
      title: 'Remove lines from a draft budget',
      description: 'Removes lines (by id, from budgetLines) from a draft proposal or change order.',
      input: z.object({ budgetId: z.string(), lineIds: z.array(z.string()).min(1) }),
      writes: true,
      run: async (ctx, { budgetId, lineIds }) => {
        find(ctx.db.budgets, budgetId, 'budget');
        refuseIf(whyNotEditBudget(ctx.db, budgetId));
        const next = editBudget(ctx.db, budgetId, (_, own) => ({ lines: own.filter((l) => !lineIds.includes(l.id)) }));
        await ctx.save(next);
        return summary(next, budgetId);
      },
    }),

    defineTool({
      name: 'clone_budget',
      title: 'Copy a budget as a new draft',
      description: 'Copies a budget and its lines as a new draft, e.g. to revise one that was sent or to make an alternate. Ask why if unknown. Supply internalReason or explicit skipReason. The log links both drafts.',
      input: z.object({ budgetId: z.string(), ...contextFields, skipReason }),
      writes: true,
      run: async (ctx, { budgetId, ...context }) => {
        find(ctx.db.budgets, budgetId, 'budget');
        const id = uid('bud');
        const next = cloneBudget(ctx.db, budgetId, id);
        await ctx.save(recordDraftContext(next, notableOf(ctx.plugins), id, context, true));
        return summary(next, id);
      },
    }),

    defineTool({
      name: 'set_payment_schedule',
      title: "Set a proposal's payment schedule",
      description: "Replaces a draft proposal's payment schedule: the payments the customer is asked for, in order, each a percent of the proposal's whole total, a fixed amount, or the balance (what the others leave). Percents alone must add up to exactly 100; fixed amounts alone to exactly the total; fixed amounts and percents together need a balance; and every payment must come to more than $0.00. Otherwise it is refused, saying what to fix. Without a balance, percents share the total so each is within a cent of its share. An empty list removes the schedule. Change orders have none.",
      input: z.object({ budgetId: z.string(), steps: z.array(STEP) }),
      writes: true,
      confirm: ({ db }, { budgetId, steps }) => {
        const own = toSteps(steps);
        refuseIf(whyNotSteps(db, budgetId, own));
        const b = db.budgets.find((x) => x.id === budgetId)!;
        const split = scheduleOf(db, b, own);
        const where = `${budgetLabel(b)} (${usd(split.total / 100)}) on ${names(db).job(b.jobId)}`;
        if (!own.length) return `Remove the payment schedule from ${where}?`;
        const list = own.map((s, i) => `${s.label}${s.when ? ` (${s.when})` : ''} ${usd(split.amounts[i] / 100)}`).join('; ');
        return `Set the payment schedule of ${where} to: ${list}? This is what the customer will be asked to pay.`;
      },
      run: async (ctx, { budgetId, steps }) => {
        const own = toSteps(steps);
        refuseIf(whyNotSteps(ctx.db, budgetId, own));
        const next = setPaymentSchedule(ctx.db, budgetId, own.map((s) => ({ ...s, id: uid('ps') })));
        await ctx.save(next);
        return { ...summary(next, budgetId), ...payments(next, budgetId) };
      },
    }),

    defineTool({
      name: 'delete_draft_budget',
      title: 'Delete a draft budget',
      description: 'Remove one explicitly unwanted draft proposal or change order and its lines. Verify the job and draft with job_budgets and get_budget first. Drafts cannot be voided.',
      input: z.object({ jobId: z.string(), budgetId: z.string() }),
      writes: true,
      confirm: ({ db }, { jobId, budgetId }) => {
        const b = draftForDeletion(db, jobId, budgetId);
        const s = summary(db, budgetId);
        return `Delete draft ${s.label} "${b.title}" (${usd(s.price)}) and all its lines on ${names(db).job(jobId)}?`;
      },
      run: async (ctx, { jobId, budgetId }) => {
        draftForDeletion(ctx.db, jobId, budgetId);
        await ctx.save(deleteBudget(ctx.db, budgetId));
        return { deleted: budgetId, jobId };
      },
    }),

    defineTool({
      name: 'set_budget_status',
      title: 'Send, decline or void a budget',
      description: 'Marks a budget Sent (locks it so it matches what the customer saw), Declined or Void. Recording that it was sent does not email anyone. For an unwanted draft use delete_draft_budget. For a signed budget use approve_budget.',
      input: z.object({ budgetId: z.string(), status: z.enum(['Sent', 'Declined', 'Void']) }),
      writes: true,
      confirm: ({ db }, { budgetId, status }) => {
        const b = find(db.budgets, budgetId, 'budget');
        refuseIf(whyNotBudgetStatus(db, budgetId, status));
        const s = summary(db, budgetId);
        return `Mark ${s.label} (${usd(s.price)}) on ${names(db).job(b.jobId)} as ${status}?${status === 'Sent' ? ' It will be locked.' : ''}`;
      },
      run: async (ctx, { budgetId, status }) => {
        const next = setBudgetStatus(ctx.db, budgetId, status);
        await ctx.save(next);
        return summary(next, budgetId);
      },
    }),

    defineTool({
      name: 'approve_budget',
      title: 'Record a signed budget',
      description: 'Records that the customer signed a sent proposal or change order: who signed and when. It then counts toward the job\'s contract. Optionally declines the other proposals still out on the job.',
      input: z.object({
        budgetId: z.string(),
        signedBy: z.string().describe('Name of the person who signed'),
        date: z.string().describe('yyyy-mm-dd'),
        declineOtherProposals: z.boolean().optional().describe('Decline the other proposals still waiting on this job'),
      }),
      writes: true,
      confirm: ({ db }, { budgetId, signedBy, date, declineOtherProposals }) => {
        const b = find(db.budgets, budgetId, 'budget');
        refuseIf(whyNotBudgetStatus(db, budgetId, 'Approved'));
        const s = summary(db, budgetId);
        const others = declineOtherProposals ? openAlternates(db, b) : [];
        const problem = scheduleProblem(db, b);
        return `Record ${s.label} (${usd(s.price)}) on ${names(db).job(b.jobId)} as signed by ${signedBy} on ${date}?${others.length ? ` This also declines ${others.map(budgetLabel).join(', ')}.` : ''}${problem ? ` Note that its payment schedule has a problem, so its document leaves the payments out: ${problem}` : ''}`;
      },
      run: async (ctx, { budgetId, signedBy, date, declineOtherProposals }) => {
        const b = find(ctx.db.budgets, budgetId, 'budget');
        const declineIds = declineOtherProposals ? openAlternates(ctx.db, b).map((x) => x.id) : [];
        const next = approveBudget(ctx.db, budgetId, { signedBy, date, declineIds });
        await ctx.save(next);
        return { ...summary(next, budgetId), declined: declineIds };
      },
    }),
  ],
} satisfies PluginTools;
