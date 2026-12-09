import { ChartPie, CircleDollarSign } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { Money } from './Money';
import { Reports } from './Reports';

export default definePlugin({
  ...base,
  nav: [
    { to: '/money', label: 'Money', icon: CircleDollarSign, group: 'work', order: 40 },
    { to: '/reports', label: 'Reports', icon: ChartPie, group: 'insights', order: 10 },
  ],
  routes: [
    { path: '/money', component: Money },
    { path: '/reports', component: Reports },
  ],
});
