import { definePluginBase } from '../sdk';
import { bidCostEntries, dropUnawardedBills, packageLabel, PACKAGE_STATUS_COLOR, sendToVendorsOn, vendorsToSend, whyNotSendToVendors, whyNotUndoAward } from './bids';
import { bidPackageDocument } from './document';
import { sampleBids } from './sample';
import type { Bid, BidPackage, BidsDb } from './types';
import { jobRef, partyRef } from '../../core/notes/notes';
import { partyName } from '../../model';

/** A bid in words, naming its package so two bids from one vendor differ: "Bid from Summit Electric on Electrical rough-in". */
const bidLabel = (b: Bid, db: BidsDb) => `Bid from ${partyName(db, b.vendorId) || 'a vendor'} on ${db.bidPackages.find((p) => p.id === b.packageId)?.title ?? 'a bid package'}`;

export default definePluginBase<BidsDb>({
  id: 'buildtrack.bids',
  name: 'Bids',
  description: 'Bid packages sent to subcontractors, bid comparison, and awards that become bills.',
  sample: sampleBids,
  requires: ['buildtrack.bills'], // an award creates a draft bill
  collections: ['bidPackages', 'bids'],
  notable: [
    { collection: 'bidPackages', links: (p: BidPackage) => jobRef(p.jobId), label: (p: BidPackage) => p.title, href: (p) => `/bids/${p.id}` },
    {
      collection: 'bids',
      links: (b: Bid, db) => [{ collection: 'bidPackages', id: b.packageId }, ...jobRef(b.jobId), ...partyRef(db, b.vendorId)],
      label: (b: Bid, db) => bidLabel(b, db as BidsDb),
      href: (b: Bid) => `/bids/${b.packageId}`,
    },
  ],
  collectionNotes: [
    { key: 'bidPackages', label: 'bid packages', what: 'Scopes of work sent to subcontractors for pricing: scope text, items, files, cost code and due date', after: 'invoices' },
    { key: 'bids', label: 'bids', what: 'Each invited sub per bid package: when it was sent, their price (total and per item), inclusions, exclusions and status', after: 'bidPackages' },
  ],
  // a bid has no name of its own until it's priced: say who was asked to bid on what
  describe: (e, db) => {
    if (e.collection !== 'bids' || e.op !== 'insert') return undefined;
    const b = e.after as Bid;
    return `Invited ${partyName(db, b.vendorId) || 'a vendor'} to bid on ${db.bidPackages.find((p) => p.id === b.packageId)?.title ?? 'a bid package'}`;
  },
  whyNotUndo: whyNotUndoAward,
  afterUndo: dropUnawardedBills,
  costEntries: bidCostEntries,
  attachmentKinds: [{ collection: 'bidPackages', label: 'Bid packages' }, { collection: 'bids', label: 'Bids' }],
  fileUses: (db) => [
    ...db.bidPackages.flatMap((p) => p.attachments.map((file) => ({ file, record: { collection: 'bidPackages', id: p.id }, kind: 'Bid packages', jobId: p.jobId, label: p.title, href: `/bids/${p.id}` }))),
    ...db.bids.flatMap((b) => b.attachments.map((file) => ({ file, record: { collection: 'bids', id: b.id }, kind: 'Bids', jobId: b.jobId, partyId: b.vendorId, label: bidLabel(b, db), href: `/bids/${b.packageId}` }))),
  ],
  documentKinds: [{
    id: 'bid-package',
    label: 'Bid package',
    plural: 'Bid packages',
    collection: 'bidPackages',
    build: bidPackageDocument,
    // sent to several vendors, so with nobody in particular; it has no amount of its own
    refs: (_db, packages: BidPackage[]) =>
      packages.map((p) => ({
        name: packageLabel(p),
        title: p.title,
        partyId: '',
        status: p.status,
        color: PACKAGE_STATUS_COLOR[p.status],
        date: (p.statusDates?.['Out for bid'] ?? p.updated).slice(0, 10),
        href: `/bids/${p.id}`,
      })),
    // sent to the vendors chosen: they're invited and marked sent by Bids' own rules, and a draft goes Out for bid
    sent: { whyNot: whyNotSendToVendors, apply: sendToVendorsOn, recipients: vendorsToSend },
  }],
  filesInUse: (db) => [...db.bidPackages.flatMap((p) => p.attachments), ...db.bids.flatMap((b) => b.attachments)].map((f) => f.fileId),
  // drop their invites, but keep an awarded bid (it backs a commitment and bills)
  removeParty: (d, id) => ({
    ...d,
    bids: d.bids.filter((x) => x.vendorId !== id || x.status === 'Awarded').map((x) => (x.vendorId === id ? { ...x, vendorId: '' } : x)),
  }),
  skills: [
    {
      name: 'bid-leveling',
      description: 'How bid packages and subcontractor bids work, and how to compare ("level") bids against each other and the budget. Use when asked which bid is best, what is out for bid, or what was awarded.',
      body: `# Bid packages and leveling bids

A **bid package** (\`bidPackages\`) is a piece of a job sent to subcontractors for pricing, with a trade (cost code), a due date, a written scope and optional items to price. Each invited subcontractor has a **bid** (\`bids\`, linked by \`packageId\`).

## Statuses
- Package: **Draft**, **Out for bid**, **Awarded**, **Cancelled**.
- Bid: **Invited**, **Received** (price entered), **Declined**, **Awarded**, **Not selected**.
- Requests go out by email; there is no subcontractor portal. Bids are typed in by hand when they come back.
- Awarding a bid creates a draft vendor bill for it, and its amount becomes **committed** cost in job costing.

## Leveling bids
Use \`bid_comparison\` for a package. When comparing:
1. Compare totals, but also read each bid's inclusions and exclusions: a low price that excludes part of the scope isn't comparable.
2. Look at the item prices row by row; note the lowest in each row.
3. Compare against the **budgeted cost** for the package's cost code (not the customer price).
4. Note bids whose price has expired (\`validUntil\`).
Recommend, but leave the award to a person.`,
    },
  ],
});
