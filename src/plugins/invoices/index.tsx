import { ReceiptText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Invoices, { JobInvoices, MoneyInvoices, MoneyPayments, NewInvoiceDialog } from './Invoices';
import InvoiceDetail from './InvoiceDetail';

export default definePlugin({
  ...base,
  nav: [{ to: '/invoices', label: 'Invoices', icon: ReceiptText, group: 'financials', order: 30 }],
  routes: [
    { path: '/invoices', component: Invoices },
    { path: '/invoices/:id', component: InvoiceDetail },
  ],
  jobBilling: [{ id: 'invoices', order: 20, component: JobInvoices }],
  moneyTabs: [
    { id: 'invoices', label: 'Invoices', flow: 'in', order: 20, component: MoneyInvoices },
    { id: 'payments', label: 'Payments', flow: 'in', order: 30, component: MoneyPayments },
  ],
  moneyActions: [
    { id: 'invoice', label: 'Invoice', description: 'Progress bill against approved budgets', flow: 'in', icon: ReceiptText, order: 30, component: NewInvoiceDialog },
  ],
});
