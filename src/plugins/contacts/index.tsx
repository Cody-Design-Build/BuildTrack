import { Navigate } from 'react-router-dom';
import { Users } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Contacts from './Contacts';
import LegacyPeopleRedirect, { PersonPage } from './People';
import LegacyAccountsRedirect, { CompanyPage } from './Accounts';

export default definePlugin({
  ...base,
  nav: [{ to: '/contacts', label: 'Contacts', icon: Users, group: 'operations', order: 20 }],
  routes: [
    { path: '/contacts', component: Contacts },
    { path: '/contacts/people/:id', component: PersonPage },
    { path: '/contacts/companies/:id', component: CompanyPage },
    // legacy addresses keep working
    { path: '/people', component: LegacyPeopleRedirect },
    { path: '/accounts', component: LegacyAccountsRedirect },
    { path: '/customers', component: () => <Navigate to="/contacts?tab=companies&type=Customer" replace /> },
    { path: '/vendors', component: () => <Navigate to="/contacts?tab=companies&type=Vendor" replace /> },
  ],
});
