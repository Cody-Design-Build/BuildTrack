// Money in as data sources (sources/v1, src/core/documents/data.ts), each from core's own rules:
// Budgets offers a document's scope by area and the job's contract, Invoices the job's billing.
import { money } from '../../model';
import { defineSource, list, text } from '../documents/data';
import { budgetDocument } from '../documents/budget';
import { longDate } from '../documents/model';
import { budgetLabel, jobRollup, linesByBudget, totals } from './budgets';
import { billableBudgets, jobBilling } from './invoices';
import { DEFAULT_DISPLAY, type Budget } from './types';

const cents = (n: number) => money(n, true);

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
    const display = { detail: 'total' as const, quantities: (budget.display ?? DEFAULT_DISPLAY).quantities };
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
  about: "The job's contract: each approved proposal and change order with its price, and the contract total (all of them together).",
  fields: {
    proposals: list('Each approved proposal, oldest first', signed),
    change_orders: list('Each approved change order, oldest first', signed),
    total: text('The contract total, e.g. $72,413.00'),
  },
  build(db, at) {
    const byBudget = linesByBudget(db);
    const row = (b: Budget) => ({
      name: budgetLabel(b),
      title: b.title,
      signed_by: b.approval?.signedBy ?? '',
      date: longDate(b.approval?.date ?? b.statusDates?.Approved ?? b.updated),
      amount: cents(totals(byBudget.get(b.id) ?? []).price),
    });
    const approved = billableBudgets(db, at.jobId);
    return {
      proposals: approved.filter((b) => b.kind === 'Proposal').map(row),
      change_orders: approved.filter((b) => b.kind === 'Change Order').map(row),
      total: cents(jobRollup(db, at.jobId).contract.price),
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
    return { contract: cents(b.contract), billed: cents(b.billed), paid: cents(b.received), owed: cents(b.outstanding), overdue: cents(b.overdue), left_to_bill: cents(b.left) };
  },
});
