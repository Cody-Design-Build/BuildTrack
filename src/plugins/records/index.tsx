import { ChartPie, CircleDollarSign } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { Money } from './Money';
import { Reports } from './Reports';

export default definePlugin({
  ...base,
  nav: [
    { to: '/money', label: 'Financials', icon: CircleDollarSign, group: 'financials', order: 10 },
    { to: '/reports', label: 'Reports', icon: ChartPie, group: 'insights', order: 10 },
  ],
  routes: [
    { path: '/money', component: Money },
    { path: '/reports', component: Reports },
  ],
});
