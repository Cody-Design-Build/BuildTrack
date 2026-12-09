import { DollarSign } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { JobExpenses, NewExpenseDialog } from './Expenses';

export default definePlugin({
  ...base,
  jobCosts: [{ id: 'expenses', order: 20, component: JobExpenses }],
  moneyActions: [
    {
      id: 'expense',
      label: 'Direct cost',
      description: 'Record a receipt, labor, or material cost on a job',
      flow: 'out',
      icon: DollarSign,
      order: 60,
      component: NewExpenseDialog,
    },
  ],
});
