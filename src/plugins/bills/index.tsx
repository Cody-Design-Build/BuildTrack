import { Receipt } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Bills, { JobBills, MoneyBills, NewBillDialog } from './Bills';
import BillDetail from './BillDetail';
import { VendorBills } from './VendorBills';

export default definePlugin({
  ...base,
  routes: [
    { path: '/bills', component: Bills },
    { path: '/bills/:id', component: BillDetail },
  ],
  jobCosts: [{ id: 'bills', order: 30, component: JobBills }],
  moneyTabs: [{ id: 'bills', label: 'Bills', flow: 'out', order: 50, component: MoneyBills }],
  moneyActions: [
    { id: 'bill', label: 'Bill', description: 'Enter a vendor or subcontractor invoice', flow: 'out', icon: Receipt, order: 50, component: NewBillDialog },
  ],
  accountSections: [{ id: 'bills', order: 10, component: VendorBills }],
});
