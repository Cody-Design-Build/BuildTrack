// Money in as data sources (sources/v1, src/core/documents/data.ts), each from core's own rules:
// Budgets offers a document's scope by area and the job's contract, Invoices the job's billing.
import { amount, defineSource, list, text } from '../documents/data';
import { budgetDocument, showsQuantities } from '../documents/budget';
import { longDate } from '../documents/model';
import { budgetLabel, linesByBudget, totals } from './budgets';
import { billableBudgets, jobBilling } from './invoices';
import { DEFAULT_DISPLAY, type Budget } from './types';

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
    const ref = at.document?.ref;
    const budget = ref?.collection === 'budgets' ? db.budgets.find((b) => b.id === ref.id) : undefined;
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

const signed = { name: text('e.g. Proposal 12-1'), title: text('What it is about'), signed_by: text('Who signed it'), date: text('When it was approved, e.g. March 3, 2027'), amount: text('Its price, e.g. $64,713.00') };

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
    const row = (b: Budget) => ({
      name: budgetLabel(b),
      title: b.title,
      signed_by: b.approval?.signedBy ?? '',
      date: longDate(b.approval?.date ?? b.statusDates?.Approved ?? b.updated),
      amount: amount(totals(byBudget.get(b.id) ?? []).price),
    });
    const approved = billableBudgets(db, at.jobId);
    return {
      proposals: approved.filter((b) => b.kind === 'Proposal').map(row),
      change_orders: approved.filter((b) => b.kind === 'Change Order').map(row),
      total: amount(jobBilling(db, at.jobId).contract),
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
