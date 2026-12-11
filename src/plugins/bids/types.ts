// The Bids plugin's records: scopes of work sent out for pricing, and the bids that come back,
// and the data as Bids sees it.
import type { Db, StoredFile } from '../../data';

export const BID_PACKAGE_STATUSES = ['Draft', 'Out for bid', 'Awarded', 'Cancelled'] as const;
export type BidPackageStatus = (typeof BID_PACKAGE_STATUSES)[number];

/** One item of a bid package's scope. Copied (not linked) when imported from a budget line. */
export interface BidItem {
  id: string;
  description: string;
  quantity: number;
  unit: string;
  budgetLineId?: string; // where it was imported from, for reference only
}

/** Optional column visibility for the Bid request document's items table. Missing means both shown. */
export interface BidPackageDisplay {
  quantities: boolean;
  unit: boolean;
}

export const DEFAULT_BID_DISPLAY: BidPackageDisplay = { quantities: true, unit: true };

/**
 * A scope of work on a job sent to subcontractors for pricing, e.g. "Electrical — whole house".
 * Its cost code is what bids are compared against (the job's budgeted cost for that code) and
 * what an awarded bid's bill is coded to.
 */
export interface BidPackage {
  id: string;
  jobId: string;
  number: string; // e.g. "12-2"
  title: string;
  costCodeId: string;
  status: BidPackageStatus;
  due: string; // yyyy-mm-dd, when bids are due back
  scope: string; // the written scope of work subs read
  items: BidItem[];
  attachments: StoredFile[]; // plans, specs, photos
  display?: BidPackageDisplay; // missing means DEFAULT_BID_DISPLAY
  created: string;
  updated: string;
  statusDates?: Partial<Record<BidPackageStatus, string>>;
}

export const BID_STATUSES = ['Invited', 'Received', 'Declined', 'Awarded', 'Not selected'] as const;
export type BidStatus = (typeof BID_STATUSES)[number];

/** One subcontractor's bid on a package: invited, then their price as it came back (usually by email). */
export interface Bid {
  id: string;
  packageId: string;
  jobId: string;
  vendorId: string;
  status: BidStatus;
  invited: string; // yyyy-mm-dd the package was sent to them; '' = not sent yet
  received: string; // yyyy-mm-dd their bid came back
  amount: number; // their total
  itemPrices: Record<string, number>; // optional price per scope item
  inclusions: string;
  exclusions: string;
  notes: string;
  validUntil: string; // yyyy-mm-dd, ''
  attachments: StoredFile[]; // their quote
  awarded?: string; // yyyy-mm-dd
}

/** Core's lists plus Bids' own, which only this plugin can name. */
export type BidsDb = Db & { bidPackages: BidPackage[]; bids: Bid[] };
