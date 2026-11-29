// Money in as data sources (sources/v1, src/core/documents/data.ts), each from core's own rules:
// Budgets offers a document's scope by area, allowances, payment schedule and agreement price and the job's contract, Invoices the job's billing.
import type { Db } from '../../data';
import { amount, defineSource, list, text, type DataAt } from '../documents/data';
import { budgetDocument, showsQuantities } from '../documents/budget';
import { longDate } from '../documents/model';
import { approvedBefore, budgetLabel, budgetTotals, linesByBudget } from './budgets';
import { billableBudgets, jobBilling } from './invoices';
import { moneyRule } from './rules';
import { scheduleOf } from './schedule';
import { DEFAULT_DISPLAY, type Budget } from './types';

/** The proposal or change order a page is drawn with, when it's drawn with one. */
function budgetAt(db: Db, at: DataAt) {
  const ref = at.document?.ref;
  return ref?.collection === 'budgets' ? db.budgets.find((b) => b.id === ref.id) : undefined;
}

export const scopeByArea = defineSource({
  id: 'scope_by_area',
  label: 'Scope by area',
  about: "A proposal's or change order's lines by area, without cost, markup or prices: what's included. Quantities show when the document shows them. Needs a proposal or change order.",
  fields: {
    document: text('e.g. Proposal 12-3'),
    areas: list('Each area (the groups on the document), in order', {
      name: text('e.g. Demolition'),
      items: list("What's included in it", { name: text('The line'), quantity: text('e.g. 18 hr; empty when the document hides quantities'), description: text('More about it, when there is more') }),
    }),
  },
  build(db, at) {
    const budget = budgetAt(db, at);
    if (!budget) return undefined;
    // the document's own scope of work: its body with one price for it all, which shows no prices
    const display = { detail: 'total' as const, quantities: showsQuantities(budget.display ?? DEFAULT_DISPLAY) };
    const body = budgetDocument(db, { ...budget, display }).body;
    const groups = body?.kind === 'scope' ? body.groups : [];
    return {
      document: budgetLabel(budget),
      areas: groups.map((g) => ({ name: g.name, items: g.items.map((i) => ({ name: i.name, quantity: i.quantity ?? '', description: i.description ?? '' })) })),
    };
  },
});

export const allowances = defineSource({
  id: 'allowances',
  label: 'Allowances',
  about: "A proposal's or change order's allowances: lines whose price is a budget the customer may spend (tile or fixtures still to choose), not a fixed price. Each with its price, never cost or markup, and their total. Needs a proposal or change order.",
  fields: {
    document: text('e.g. Proposal 12-1'),
    items: list('Each allowance, in the order the document lists it; none when it has no allowances', {
      area: text('The group it is in on the document, e.g. Tile'),
      name: text('e.g. Tile material allowance'),
      description: text('More about it, when there is more'),
      amount: text('Its price: what the customer may spend, e.g. $7,728.00'),
    }),
    total: text('The allowances together, e.g. $23,028.00; $0.00 when there are none'),
  },
  build(db, at) {
    const budget = budgetAt(db, at);
    if (!budget) return undefined;
    const own = db.budgetLines.filter((l) => l.budgetId === budget.id);
    // in the document's order: group by group, each group where its first line is
    const lines = [...new Set(own.map((l) => l.group))].flatMap((g) => own.filter((l) => l.group === g && l.allowance));
    const rule = moneyRule(budget);
    return {
      document: budgetLabel(budget),
      items: lines.map((l) => ({ area: l.group, name: l.name, description: l.description, amount: amount(rule.linePrice(l)) })),
      total: amount(rule.totals(lines).price),
    };
  },
});

export const paymentSchedule = defineSource({
  id: 'payment_schedule',
  label: 'Payment schedule',
  about: "A proposal's payment schedule: each payment, when it is due and its amount, which add up to exactly the proposal's total. Nothing when the proposal has no schedule or its payments don't add up yet, and nothing for a change order (due as it is billed). Needs a proposal.",
  fields: {
    document: text('e.g. Proposal 12-1'),
    payments: list('Each payment, in order', {
      label: text('e.g. Deposit'),
      when: text('When it is due, e.g. At signing; empty when not given'),
      percent: text('Its share of the total as set, e.g. 40%; empty for a fixed amount or the balance'),
      amount: text('e.g. $25,885.20'),
    }),
    total: text("The payments together: always the proposal's total, e.g. $64,713.00"),
  },
  build(db, at) {
    const budget = budgetAt(db, at);
    const steps = budget?.kind === 'Proposal' ? budget.paymentSchedule ?? [] : [];
    const split = budget && steps.length ? scheduleOf(db, budget) : undefined;
    if (!budget || !split || split.why) return undefined;
    return {
      document: budgetLabel(budget),
      payments: steps.map((s, i) => ({ label: s.label, when: s.when, percent: 'percent' in s ? `${s.percent}%` : '', amount: amount(split.amounts[i] / 100) })),
      total: amount(split.total / 100),
    };
  },
});

const signed = { name: text('e.g. Proposal 12-1'), title: text('What it is about'), signed_by: text('Who signed it'), date: text('When it was approved, e.g. March 3, 2027'), amount: text('Its price, e.g. $64,713.00') };

/** An approved proposal or change order as a row of a summary. */
const signedRow = (byBudget: ReturnType<typeof linesByBudget>, b: Budget) => ({
  name: budgetLabel(b),
  title: b.title,
  signed_by: b.approval?.signedBy ?? '',
  date: longDate(b.approval?.date ?? b.statusDates?.Approved ?? b.updated),
  amount: amount(budgetTotals(byBudget, b).price),
});

export const contractSummary = defineSource({
  id: 'contract_summary',
  label: 'Contract summary',
  about: "The job's contract: each approved proposal and change order with its price as its own document prints it, and the contract total, the same figure as billing_summary's contract.",
  fields: {
    proposals: list('Each approved proposal, oldest first', signed),
    change_orders: list('Each approved change order, oldest first', signed),
    total: text("The contract total, the same figure as billing_summary's contract, e.g. $72,413.00"),
  },
  build(db, at) {
    const byBudget = linesByBudget(db);
    const row = (b: Budget) => signedRow(byBudget, b);
    const approved = billableBudgets(db, at.jobId);
    return {
      proposals: approved.filter((b) => b.kind === 'Proposal').map(row),
      change_orders: approved.filter((b) => b.kind === 'Change Order').map(row),
      total: amount(jobBilling(db, at.jobId).contract),
    };
  },
});

export const agreementPrice = defineSource({
  id: 'agreement_price',
  label: 'Agreement price',
  about: "What signing a proposal or change order agrees to, whether or not it is approved yet: its own price as it prints it and, for a change order, what was approved on the job before it and the new contract total, the figures the change order itself prints. For a proposal the total is its price. Needs a proposal or change order.",
  fields: {
    document: text('e.g. Proposal 12-1'),
    title: text('What it is about'),
    amount: text('Its own price, e.g. $64,713.00'),
    earlier: list('For a change order, each proposal and change order approved on the job before it, oldest first; none for a proposal', signed),
    previously_approved: text("For a change order, what was approved before it, e.g. $64,713.00; empty for a proposal"),
    total: text("The contract price once this is signed: a proposal's price, or a change order's new approved total"),
  },
  build(db, at) {
    const budget = budgetAt(db, at);
    if (!budget) return undefined;
    const byBudget = linesByBudget(db);
    const own = budgetTotals(byBudget, budget).price;
    const isCO = budget.kind === 'Change Order';
    // as the change order's own document adds them up (src/core/documents/budget.ts)
    const before = isCO ? approvedBefore(db, budget) : 0;
    const earlier = isCO ? billableBudgets(db, at.jobId).filter((b) => b.id !== budget.id && b.created < budget.created) : [];
    return {
      document: budgetLabel(budget),
      title: budget.title,
      amount: amount(own),
      earlier: earlier.map((b) => signedRow(byBudget, b)),
      previously_approved: isCO ? amount(before) : '',
      total: amount(before + own),
    };
  },
});

export const billingSummary = defineSource({
  id: 'billing_summary',
  label: 'Billing summary',
  about: "The job's billing: the contract, what's been billed (sent and paid invoices), paid and still owed, what's overdue and what's left to bill.",
  fields: {
    contract: text('The contract total'),
    billed: text('Billed on sent and paid invoices'),
    paid: text('Received against them'),
    owed: text('Billed and not yet paid'),
    overdue: text('Owed on invoices past their due date'),
    left_to_bill: text('The contract not yet billed'),
  },
  build(db, at) {
    const b = jobBilling(db, at.jobId);
    return { contract: amount(b.contract), billed: amount(b.billed), paid: amount(b.received), owed: amount(b.outstanding), overdue: amount(b.overdue), left_to_bill: amount(b.left) };
  },
});
