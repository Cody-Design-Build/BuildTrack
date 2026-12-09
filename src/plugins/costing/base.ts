import { definePluginBase } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.costing',
  name: 'Job costing',
  description: 'Budget, committed, actual and projected cost for each cost code, with variance and profit.',
  role: { id: 'costing', label: 'Job costing' },
});
