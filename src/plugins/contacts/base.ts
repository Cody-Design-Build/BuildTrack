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
});
