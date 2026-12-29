import { jobRef, partyRef } from '../../core/notes/notes';
import { definePluginBase } from '../sdk';
import { removePartyFromProcurement } from './rules';
import { sampleProcurement } from './sample';
import type { Order, ProcurementDb, Selection } from './types';

export default definePluginBase<ProcurementDb>({
  id: 'buildtrack.procurement',
  name: 'Procurement',
  description: 'Track selections, fixture orders, supplier ETAs, at-risk items, and printable check-in sheets.',
  sample: sampleProcurement,
  explorerFields: [
    ['Purchasing', 'selections', 'title jobId projectId area trade product finish quantity unit supplierId orderStatus'],
    ['Purchasing', 'orders', 'title jobId status projectId supplierId contactId orderNumber'],
  ],
  explorerRows: db => ({ selections: db.selections, orders: db.orders }),
  collections: ['selections', 'orders'],
  collectionNotes: [
    {
      key: 'selections',
      label: 'selections',
      what: 'Fixtures, finishes, and materials to specify, order, and receive on site, with independent needed-on-site and ETA dates',
    },
    {
      key: 'orders',
      label: 'orders',
      what: 'Supplier quotes, POs, and consolidated shipments linked from selections via orderIds',
      after: 'selections',
    },
  ],
  notable: [
    {
      collection: 'selections',
      label: (s: Selection) => s.title,
      href: (s: Selection) => `/procurement?selection=${encodeURIComponent(s.id)}`,
      links: (s: Selection, db) => [
        ...jobRef(s.jobId ?? ''),
        ...(s.supplierId ? partyRef(db, s.supplierId) : []),
      ],
    },
    {
      collection: 'orders',
      label: (o: Order) => o.title,
      href: (o: Order) => `/procurement?tab=orders&order=${encodeURIComponent(o.id)}`,
      links: (o: Order, db) => [
        ...jobRef(o.jobId ?? ''),
        ...(o.supplierId ? partyRef(db, o.supplierId) : []),
        ...(o.contactId ? partyRef(db, o.contactId) : []),
      ],
    },
  ],
  describe: (e) => {
    if (e.collection === 'selections') {
      const [a, b] = [e.before as Selection | null, e.after as Selection | null];
      if (a && b && a.orderStatus !== b.orderStatus) {
        return `Marked selection ${b.title} as ${b.orderStatus}`;
      }
      return undefined;
    }
    if (e.collection === 'orders') {
      const [a, b] = [e.before as Order | null, e.after as Order | null];
      if (a && b && a.status !== b.status) {
        return `Marked order ${b.title} as ${b.status}`;
      }
      return undefined;
    }
    return undefined;
  },
  removeParty: (db, partyId) => removePartyFromProcurement(db, partyId),
});
