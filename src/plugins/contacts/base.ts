import type { Account } from '../../data';
import { partyName } from '../../model';
import { contactHref } from '../../urls';
import { definePluginBase } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.contacts',
  name: 'Contacts',
  description: 'People and companies: customers, vendors, subcontractors and anyone else on a job.',
  core: true,
  collections: ['people', 'accounts', 'memberships'],
  notable: [
    { collection: 'people', about: true, label: (p, db) => partyName(db, p.id), href: (p) => contactHref('person', p.id) },
    { collection: 'accounts', about: true, label: (a, db) => partyName(db, a.id), href: (a) => contactHref('account', a.id) },
  ],
  describe: (e) => {
    if (e.collection !== 'accounts' || e.op !== 'update') return undefined;
    const before = e.before as Account | null;
    const after = e.after as Account | null;
    if (!before || !after || before.vendorStanding === after.vendorStanding) return undefined;
    return after.vendorStanding
      ? `Marked ${after.name} as ${after.vendorStanding}`
      : `Cleared vendor standing on ${after.name}`;
  },
});
