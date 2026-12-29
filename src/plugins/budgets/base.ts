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
  fileUses: (db) => db.budgets.flatMap((b) => [b.signedCopy, b.signatureRequest?.certificate].flatMap(file => file ? [{ file, record: { collection: 'budgets', id: b.id }, kind: 'Signed proposals and change orders', jobId: b.jobId, partyId: b.partyId, label: budgetLabel(b), href: `/budgets/${b.id}` }] : [])),
  documentKinds: [budgetKind('Proposal', 'proposal', 'Proposal', 'Proposals'), budgetKind('Change Order', 'change-order', 'Change order', 'Change orders')],
  dataSources: [scopeByArea, allowances, paymentSchedule, agreementPrice, contractSummary],
});
