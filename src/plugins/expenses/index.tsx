import { DollarSign, Upload } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { JobExpenses, NewExpenseDialog } from './Expenses';
import { MoneyImportExpensesDialog } from './ExpenseCsvImportDialog';
import { ExpensesPage, MoneyExpenses } from './ExpensesPage';

export default definePlugin({
  ...base,
  routes: [{ path: '/expenses', component: ExpensesPage }],
  jobTabs: [{ id: 'expenses', label: 'Expenses', order: 20, component: JobExpenses }],
  moneyTabs: [{ id: 'expenses', label: 'Expenses', flow: 'out', order: 60, component: MoneyExpenses }],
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
    {
      id: 'import-expenses-csv',
      label: 'Import costs (CSV)',
      description: 'Bulk import direct costs from a spreadsheet, bank, or card CSV',
      flow: 'out',
      icon: Upload,
      order: 65,
      component: MoneyImportExpensesDialog,
    },
  ],
});
