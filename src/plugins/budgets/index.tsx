import { FilePlus2 } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Budgets, { JobBudgets, MoneyBudgets, NewChangeOrderDialog, NewProposalDialog } from './Budgets';
import BudgetDetail from './BudgetDetail';
import { VendorBudgetLines } from './VendorBudgetLines';

export default definePlugin({
  ...base,
  routes: [
    { path: '/proposals', component: Budgets },
    { path: '/budgets', component: Budgets },
    { path: '/budgets/:id', component: BudgetDetail },
  ],
  jobTabs: [
    { id: 'estimating', label: 'Proposals', order: 10, component: ({ job }) => <JobBudgets job={job} kind="Proposal" /> },
    { id: 'change-orders', label: 'Change orders', order: 11, component: ({ job }) => <JobBudgets job={job} kind="Change Order" /> },
  ],
  moneyTabs: [{ id: 'proposals', label: 'Proposals & COs', flow: 'in', order: 10, component: MoneyBudgets }],
  moneyActions: [
    { id: 'proposal', label: 'Proposal', description: 'Main scope of work, or an option to price', flow: 'in', icon: FilePlus2, order: 10, component: NewProposalDialog },
    { id: 'change-order', label: 'Change Order', description: 'Added or changed work on an agreed job', flow: 'in', icon: FilePlus2, order: 20, component: NewChangeOrderDialog },
  ],
  accountSections: [{ id: 'budget-lines', order: 30, component: VendorBudgetLines }],
});
