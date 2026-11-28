// A bid package as subs see it: the scope, the items to price (never our budget numbers), the
// files that come with it and when bids are due. Printed or saved as a PDF to attach to the email.
import { meOf } from '../../model';
import { companyOf, longDate, projectOf, type DocumentModel } from '../../core/documents/model';
import type { BidPackage, BidsDb } from './types';
import { packageLabel } from './bids';

export function bidPackageDocument(db: BidsDb, pkg: BidPackage): DocumentModel {
  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);
  const me = meOf(db);
  const issued = pkg.statusDates?.['Out for bid'] ?? pkg.updated;
  return {
    kind: 'bid-request',
    name: packageLabel(pkg),
    type: 'Bid request',
    stamp: pkg.status === 'Cancelled' ? 'Cancelled' : undefined,
    company: companyOf(db),
    meta: [
      { label: 'Package', text: pkg.number },
      { label: 'Issued', date: issued.slice(0, 10) },
      { label: 'Bids due', date: pkg.due },
    ],
    parties: [
      projectOf(db, pkg.jobId),
      { label: 'Trade', name: code ? code.name : '—', note: me && ['Questions: ', me.name, ', ', db.companyName] },
    ],
    title: pkg.title,
    notes: pkg.scope || { missing: 'No scope written yet.' },
    body: pkg.items.length
      ? {
          kind: 'table',
          columns: [
            { label: 'Item', type: 'text' },
            { label: 'Qty', type: 'quantity' },
            { label: 'Unit', type: 'note' },
            { label: 'Your price', type: 'blank' },
          ],
          sections: [[
            ...pkg.items.map((i) => ({ kind: 'line' as const, cells: [i.description, i.unit === 'lump' ? '' : String(i.quantity), i.unit === 'lump' ? 'Lump sum' : i.unit, null] })),
            { kind: 'total', label: 'Total bid', cells: [null] },
          ]],
        }
      : undefined,
    files: pkg.attachments.map((f) => f.name),
    totals: [],
    closing: [
      'Please send your bid by ',
      longDate(pkg.due) || 'the due date',
      ": a total, a price for each item if you can, what's included and excluded, how long the price is good for, and your earliest start date.",
    ],
  };
}
