import { definePluginBase } from '../sdk';
import { BUDGET_STATUS_COLOR, budgetCostEntries, budgetLabel, budgetScopeGroups, budgetTotals, linesByBudget, setBudgetStatus, unsignedBudgets, whyNotBudgetStatus } from '../../core/money-in/budgets';
import { jobRef, partyRef } from '../../core/notes/notes';
import { budgetDocument } from '../../core/documents/budget';
import { localYmd } from '../../core/documents/model';
import type { DocumentKind } from '../../core/documents/kinds';
import { agreementPrice, allowances, contractSummary, paymentSchedule, scopeByArea } from '../../core/money-in/sources';
import type { Db } from '../../data';
import type { Budget, BudgetKind } from '../../core/money-in/types';

/** Proposals and change orders are both budgets: each is a kind of document of its own. */
const budgetKind = (kind: BudgetKind, id: string, label: string, plural: string): DocumentKind<Db, Budget> => ({
  id,
  label,
  plural,
  collection: 'budgets',
  is: (b) => b.kind === kind,
  build: budgetDocument,
  refs: (db, budgets) => {
    const byBudget = linesByBudget(db);
    return budgets.map((b) => ({
      name: budgetLabel(b),
      title: b.title,
      partyId: b.partyId,
      status: b.status,
      color: BUDGET_STATUS_COLOR[b.status],
      date: localYmd(b.statusDates?.Sent ?? b.updated),
      amount: budgetTotals(byBudget, b).price,
      href: `/budgets/${b.id}`,
    }));
  },
  // a draft goes Draft → Sent by the budget's own rule (its payment schedule must add up); a budget sent already, or further along, stays as it is
  sent: {
    whyNot: (db, id) => (db.budgets.find((b) => b.id === id)?.status === 'Draft' ? whyNotBudgetStatus(db, id, 'Sent') : ''),
    apply: (db, id) => (db.budgets.find((b) => b.id === id)?.status === 'Draft' ? setBudgetStatus(db, id, 'Sent') : db),
  },
});

export default definePluginBase({
  id: 'buildtrack.budgets',
  name: 'Budgets',
  description: 'Proposals and change orders: lines with cost and markup, a customer document, signing and approval.',
  collections: ['budgets', 'budgetLines'],
  notable: [{ collection: 'budgets', links: (b: Budget, db) => [...jobRef(b.jobId), ...partyRef(db, b.partyId)], label: (b: Budget) => budgetLabel(b), href: (b) => `/budgets/${b.id}` }],
  costEntries: budgetCostEntries,
  scopeGroups: budgetScopeGroups,
  waiting: { unsignedOrders: unsignedBudgets },
  fileUses: (db) => db.budgets.flatMap((b) => (b.signedCopy ? [{ file: b.signedCopy, record: { collection: 'budgets', id: b.id }, kind: 'Signed proposals and change orders', jobId: b.jobId, partyId: b.partyId, label: budgetLabel(b), href: `/budgets/${b.id}` }] : [])),
  documentKinds: [budgetKind('Proposal', 'proposal', 'Proposal', 'Proposals'), budgetKind('Change Order', 'change-order', 'Change order', 'Change orders')],
  dataSources: [scopeByArea, allowances, paymentSchedule, agreementPrice, contractSummary],
  skills: [
    {
      name: 'proposals-and-change-orders',
      description: 'How proposals and change orders (budgets) work: statuses, locking, cost versus price, and what makes up a job\'s contract. Use before answering questions about what a customer signed or what a job is worth.',
      body: `# Proposals and change orders

In BuildTrack each proposal or change order is a **budget**: its own record (\`budgets\`) with its own lines (\`budgetLines\`, linked by \`budgetId\`) and its own customer document.

## Statuses
- **Draft**: being written; the only status that can be edited.
- **Sent**: locked so it always matches what the customer saw. To change a sent budget, clone it and send the copy.
- **Approved**: the customer signed. Records who signed and when, and may have a signed copy attached.
- **Declined** and **Void**: no longer count.

## Money
- Each line has a quantity, unit cost and markup (percent). Cost = quantity × unit cost. Price = quantity × unit cost × (1 + markup / 100).
- A budget made since exact money (\`moneyRule: 2\`) works each out exactly from the figures as typed and rounds it to the cent once (half a cent rounds away from zero); its totals are the sums of its lines' rounded amounts, so the lines always add up. Older budgets (no \`moneyRule\`) keep the arithmetic they were made with, so nothing a customer signed changes: they add the lines unrounded, and their totals can be a few cents off the sum of their printed lines. Nothing changes a budget's rule; a clone is always exact. Use the tools' figures rather than working them out.
- The customer only ever sees **price**, never cost or markup. Never put cost or markup in anything meant for a customer.
- Lines can be negative (credits).
- A line marked \`allowance\` is a budget the customer may spend (tile or fixtures still to choose), not a fixed price. It counts in the total like any other line. The \`allowances\` data source lists a proposal's allowances with their prices.
- A proposal can have a **payment schedule** (\`paymentSchedule\`): each payment a percent of the proposal's whole total, a fixed amount, or the balance (what the others leave). The payments must add up to exactly the total and each be more than $0.00, or the proposal can't be sent. Percents are of the whole total, not of what's left after fixed amounts: percents alone must add up to exactly 100%, and with a fixed amount the schedule must end on a balance. For equal payments that don't divide evenly (e.g. 12), make all but the last the same percent (8.33%) and the last the balance. Set it with \`set_payment_schedule\` while the proposal is a draft. The \`payment_schedule\` data source lists the payments with their amounts. A change order has no schedule: it is due as it is billed.
- A job's **contract** is the total price of all its **Approved** budgets (proposals and change orders together). Sent ones are "awaiting approval".
- Every line has a cost code (\`costCodeId\`, see \`costCodes\`); that is what job costing totals by.

## Answering questions
- Use \`job_budgets\` for a job's contract, margin and the list of budgets with their totals.
- Use \`list_records\` with \`budgets\` or \`budgetLines\` for detail. Always say whether an amount is cost or price.`,
    },
  ],
});
