import { ClipboardList } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Bids, { JobBids, MoneyBids, NewPackageDialog } from './Bids';
import BidPackageDetail from './BidPackageDetail';
import { VendorBids } from './VendorBids';

export default definePlugin({
  ...base,
  routes: [
    { path: '/bids', component: Bids },
    { path: '/bids/:id', component: BidPackageDetail },
  ],
  jobCosts: [{ id: 'bids', order: 20, component: JobBids }],
  moneyTabs: [{ id: 'bids', label: 'Bid packages', flow: 'out', order: 40, component: MoneyBids }],
  moneyActions: [
    { id: 'bid-package', label: 'Bid package', description: 'Send a scope to subcontractors for pricing', flow: 'out', icon: ClipboardList, order: 40, component: NewPackageDialog },
  ],
  accountSections: [{ id: 'bids', order: 20, component: VendorBids }],
});
