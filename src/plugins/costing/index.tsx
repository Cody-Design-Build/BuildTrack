import { definePlugin } from '../sdk';
import base from './base';
import { JobCosts } from './Costs';

export default definePlugin({
  ...base,
  jobCosts: [{ id: 'costing', order: 10, component: JobCosts }],
});
