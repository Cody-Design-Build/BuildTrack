import { Book, ChartPie, CircleDollarSign } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { Placeholder } from '../../components/Placeholder';
import { LegacyDocumentsRedirect, Money } from './Money';
import { Reports } from './Reports';

export default definePlugin({
  ...base,
  nav: [
    { to: '/money', label: 'Money', icon: CircleDollarSign, group: 'work', order: 40 },
    { to: '/catalog', label: 'Catalog', icon: Book, group: 'records', order: 40 },
    { to: '/reports', label: 'Reports', icon: ChartPie, group: 'insights', order: 10 },
  ],
  routes: [
    { path: '/money', component: Money },
    { path: '/documents', component: LegacyDocumentsRedirect },
    { path: '/reports', component: Reports },
    { path: '/catalog', component: () => <Placeholder title="Catalog" text="Your saved cost items and assemblies will live here." /> },
  ],
});
