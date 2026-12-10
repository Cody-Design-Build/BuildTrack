import { ClipboardList } from 'lucide-react';
import { definePlugin } from '../sdk';
import type { Job } from '../../data';
import base from './base';
import Bids, { JobBids, MoneyBids, NewPackageDialog } from './Bids';
import BidPackageDetail from './BidPackageDetail';
import { VendorBids } from './VendorBids';

function JobBidsTab({ job }: { job: Job }) {
  return (
    <div className="b-wrap flex flex-col gap-6">
      <JobBids job={job} />
    </div>
  );
}

export default definePlugin({
  ...base,
  nav: [{ to: '/bids', label: 'Bids', icon: ClipboardList, group: 'financials', order: 40 }],
  routes: [
    { path: '/bids', component: Bids },
    { path: '/bids/:id', component: BidPackageDetail },
  ],
  jobTabs: [{ id: 'bids', label: 'Bids', order: 40, component: JobBidsTab }],
  moneyTabs: [{ id: 'bids', label: 'Bid packages', flow: 'out', order: 40, component: MoneyBids }],
  moneyActions: [
    { id: 'bid-package', label: 'Bid package', description: 'Send a scope to subcontractors for pricing', flow: 'out', icon: ClipboardList, order: 40, component: NewPackageDialog },
  ],
  accountSections: [{ id: 'bids', order: 20, component: VendorBids }],
});
