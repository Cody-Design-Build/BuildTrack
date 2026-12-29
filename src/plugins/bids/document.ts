// A bid package as subs see it: the scope, the items to price (never our budget numbers), the
// files that come with it and when bids are due. Printed or saved as a PDF to attach to the email.
import { meOf } from '../../model';
import { companyOf, longDate, projectOf, type DocCell, type DocColumn, type DocumentModel } from '../../core/documents/model';
import { DEFAULT_BID_DISPLAY, type BidPackage, type BidsDb } from './types';
import { packageLabel } from './bids';

export function bidPackageDocument(db: BidsDb, pkg: BidPackage): DocumentModel {
  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);
  const me = meOf(db);
  const issued = pkg.statusDates?.['Out for bid'] ?? pkg.updated;
  const showQty = pkg.display?.quantities ?? DEFAULT_BID_DISPLAY.quantities;
  const showUnit = pkg.display?.unit ?? DEFAULT_BID_DISPLAY.unit;
  const columns: DocColumn[] = [
    { label: 'Item', type: 'text' },
    ...(showQty ? [{ label: 'Qty', type: 'quantity' as const }] : []),
    ...(showUnit ? [{ label: 'Unit', type: 'note' as const }] : []),
    { label: 'Your price', type: 'blank' },
  ];
  return {
    kind: 'bid-package',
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
          columns,
          sections: [[
            ...pkg.items.map((i) => {
              const cells: DocCell[] = [
                i.description,
                ...(showQty ? [i.unit === 'lump' ? '' : String(i.quantity)] : []),
                ...(showUnit ? [i.unit === 'lump' ? 'Lump sum' : i.unit] : []),
                null,
              ];
              return { kind: 'line' as const, cells };
            }),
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
