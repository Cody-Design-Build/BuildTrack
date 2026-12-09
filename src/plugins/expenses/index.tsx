import { DollarSign, Upload } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { JobExpenses, NewExpenseDialog } from './Expenses';
import { MoneyImportExpensesDialog } from './ExpenseCsvImportDialog';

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
