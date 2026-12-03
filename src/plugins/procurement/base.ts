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
  skills: [
    {
      name: 'tracking-procurement',
      description: 'How Selections and Orders work in BuildTrack Procurement: Partially received vs Received, neededOnSite vs expectedDelivery, no automatic ETA rollup, single-source orderIds links, and at-risk rules. Read before creating or updating selections or orders.',
      body: `# Tracking procurement (Selections & Orders)

BuildTrack's Procurement plugin tracks two collections:

- **\`selections\`**: specific fixtures, finishes, and materials that must be chosen, ordered, and arrive on site.
- **\`orders\`**: supplier quotes, POs, shipments, or consolidated orders covering one or more selections.

## Non-negotiable rules

1. **\`Partially received\` ≠ \`Received\`:** Use \`Partially received\` whenever some ordered quantities or components have physically arrived but the selection or order is still incomplete (missing trim, backordered pieces, damaged replacement pending). Only mark \`Received\` once every ordered unit/component is verified against a packing slip or receiving email.
2. **\`neededOnSite\` and \`expectedDelivery\` are strictly independent:**
   - \`neededOnSite\` (\`yyyy-mm-dd\`) is the jobsite schedule requirement.
   - \`expectedDelivery\` (\`yyyy-mm-dd\`) is the supplier's current ETA for the remaining/outstanding portion.
   - Never copy one into the other. Leave unknown dates blank (\`undefined\`), and put fuzzy delivery windows or ranges (e.g. *"Dec 10–18"*) in \`notes\` instead of inventing a firm date.
3. **No automatic ETA rollup between Orders and Selections:** \`Order.expectedDelivery\` describes a consolidated order delivery; \`Selection.expectedDelivery\` tracks split shipments or item-level backorders. Updating an Order's ETA never automatically changes linked Selections, and vice versa.
4. **Single source of truth for Selection ↔ Order links:** Links live only in \`Selection.orderIds: string[]\`. Use \`link_selection_order\` to attach or detach an order cleanly. Read an order's linked selections via \`list_orders\` with \`includeLinkedSelections: true\`.
5. **At-risk rule:** A selection is flagged At Risk when \`orderStatus\` is not \`Received\` or \`Cancelled\` and any of:
   - \`orderStatus === "Blocked"\`
   - both \`neededOnSite\` and \`expectedDelivery\` are set and \`expectedDelivery > neededOnSite\`
   - \`neededOnSite\` is within 14 days (or past) and \`orderStatus\` is still \`"Not ordered"\` or \`"Order started"\`

## Reconciling receiving & email updates

- Before marking a Selection or Order \`Received\`, verify quantity and completeness against the packing slip, delivery photo, or confirmation email.
- Record tracking numbers, carrier names, shortage counts, and staged storage locations in \`notes\`.
`,
    },
  ],
});
