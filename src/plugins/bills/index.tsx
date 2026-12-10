import { Receipt } from 'lucide-react';
import { definePlugin } from '../sdk';
import type { Job } from '../../data';
import base from './base';
import Bills, { JobBills, MoneyBills, NewBillDialog } from './Bills';
import BillDetail from './BillDetail';
import { VendorBills } from './VendorBills';

function JobBillsTab({ job }: { job: Job }) {
  return (
    <div className="b-wrap flex flex-col gap-6">
      <JobBills job={job} />
    </div>
  );
}

export default definePlugin({
  ...base,
  nav: [{ to: '/bills', label: 'Bills', icon: Receipt, group: 'financials', order: 50 }],
  routes: [
    { path: '/bills', component: Bills },
    { path: '/bills/:id', component: BillDetail },
  ],
  jobTabs: [{ id: 'bills', label: 'Bills', order: 45, component: JobBillsTab }],
  moneyTabs: [{ id: 'bills', label: 'Bills', flow: 'out', order: 50, component: MoneyBills }],
  moneyActions: [
    { id: 'bill', label: 'Bill', description: 'Enter a vendor or subcontractor invoice', flow: 'out', icon: Receipt, order: 50, component: NewBillDialog },
  ],
  accountSections: [{ id: 'bills', order: 10, component: VendorBills }],
});
