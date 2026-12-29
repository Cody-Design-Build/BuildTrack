import { Wrench } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Jobs from './Jobs';
import { JobPage } from './JobDetail';

export default definePlugin({
  ...base,
  nav: [{ to: '/jobs', label: 'Jobs', icon: Wrench, group: 'operations', order: 10 }],
  routes: [
    { path: '/jobs', component: Jobs },
    { path: '/jobs/:id', component: JobPage },
    { path: '/jobs/:id/:tab', component: JobPage },
  ],
});
