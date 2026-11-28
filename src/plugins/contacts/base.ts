import { partyName } from '../../model';
import { definePluginBase } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.contacts',
  name: 'Contacts',
  description: 'People and companies: customers, vendors, subcontractors and anyone else on a job.',
  core: true,
  collections: ['people', 'accounts', 'memberships'],
  notable: [
    { collection: 'people', about: true, label: (p, db) => partyName(db, p.id), href: (p) => `/people?id=${p.id}` },
    { collection: 'accounts', about: true, label: (a, db) => partyName(db, a.id), href: (a) => `/accounts?id=${a.id}` },
  ],
});
