import { FileCheck2, FilePlus2 } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Budgets, { JobBudgets, MoneyBudgets, NewChangeOrderDialog, NewProposalDialog } from './Budgets';
import BudgetDetail from './BudgetDetail';
import { VendorBudgetLines } from './VendorBudgetLines';

export default definePlugin({
  ...base,
  nav: [{ to: '/proposals', label: 'Proposals', icon: FileCheck2, group: 'financials', order: 20 }],
  routes: [
    { path: '/proposals', component: Budgets },
    { path: '/budgets', component: Budgets },
    { path: '/budgets/:id', component: BudgetDetail },
  ],
  jobBilling: [{ id: 'budgets', order: 10, component: JobBudgets }],
  moneyTabs: [{ id: 'proposals', label: 'Proposals & COs', flow: 'in', order: 10, component: MoneyBudgets }],
  moneyActions: [
    { id: 'proposal', label: 'Proposal', description: 'Main scope of work, or an option to price', flow: 'in', icon: FilePlus2, order: 10, component: NewProposalDialog },
    { id: 'change-order', label: 'Change Order', description: 'Added or changed work on an agreed job', flow: 'in', icon: FilePlus2, order: 20, component: NewChangeOrderDialog },
  ],
  accountSections: [{ id: 'budget-lines', order: 30, component: VendorBudgetLines }],
});
